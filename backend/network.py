"""Joint hourly dispatch for a simulated neighborhood and interruptible batch GPU jobs.

An occupied GPU contributes one GPU-hour per time slot. Power limits in kW are
numerically equal to energy limits in kWh over these one-hour intervals.
"""

import math
from collections import deque

from .energy import EPS, HOURS, HOUSEHOLD, WEATHER, export_allocation, hour_index, number, series, spread


def _integer(value, key, minimum, maximum):
    value = number(value, key, minimum, maximum)
    if value != int(value):
        raise ValueError(f"{key} must be a whole number")
    return int(value)


def _settings(inputs):
    if not isinstance(inputs, dict):
        raise ValueError("Network inputs must be an object")
    defaults = {
        "solar_scale": (1, 0, 5), "household_scale": (1, 0, 5),
        "gpu_power_kw": (0.72, 0.01, 10), "gpu_workload_scale": (1, 0, 10),
        "import_limit_kw": (32, 0, 10000), "export_limit_kw": (20, 0, 10000),
        "battery_capacity_kwh": (12, 0, 1000), "retail_price": (0.22, 0, 1000),
        "export_price": (0.075, 0, 1000), "site_capacity_kw": (5.2, 0, 100000),
        "specific_yield_kwh_kw": (4.0, 0, 24)
    }
    s = {key: number(inputs.get(key, default), key, low, high)
         for key, (default, low, high) in defaults.items()}
    s["city"] = inputs.get("city", "Manila")
    if s["city"] not in ("Manila", "Tokyo"):
        raise ValueError("city must be Manila or Tokyo")
    s["weather"] = inputs.get("weather", "clear")
    if s["weather"] not in WEATHER:
        raise ValueError("weather must be clear, cloudy or overcast")
    s["gpu_slots"] = _integer(inputs.get("gpu_slots", 16), "gpu_slots", 0, 256)
    s["deadline_hour"] = _integer(inputs.get("deadline_hour", 24), "deadline_hour", 1, 24)
    outages = inputs.get("outage_hours", [])
    if not isinstance(outages, (list, tuple)):
        raise ValueError("outage_hours must be a list of hours")
    s["outage_hours"] = sorted({hour_index(h, "outage_hours") for h in outages})
    if inputs.get("solar_profile") is not None:
        s["solar_profile"] = series(inputs["solar_profile"], "solar_profile")
    if inputs.get("selected_roof_profile") is not None:
        s["selected_roof_profile"] = series(inputs["selected_roof_profile"], "selected_roof_profile")
    return s


def _assets(s):
    # Convert measured or synthetic reference shape to per-roof scenario output.
    ref = s.get("solar_profile", [max(0, math.sin(math.pi * (h - 6) / 12))
                                  if 6 <= h <= 18 else 0 for h in HOURS])
    roofs = []
    solar_factor = s["solar_scale"] * WEATHER[s["weather"]]
    for i in range(20):
        capacity = s["site_capacity_kw"] * (1 if i == 0 else .68 + ((i * 7) % 17) * .043)
        offset = 0 if i == 0 else ((i * 5) % 15 - 7) / 15
        daily = capacity * s["specific_yield_kwh_kw"] * solar_factor
        weights = [ref[h] * (1 + offset * (h-12)/12) for h in HOURS]
        profile = spread(daily, weights) if sum(weights) > 0 else [0.] * 24
        if i == 0 and "selected_roof_profile" in s:
            profile = [value * solar_factor for value in s["selected_roof_profile"]]
        roofs.append({"id": f"PV-{i+1:02}", "capacity_kw": capacity,
                      "solar_profile": profile, "estimated_generation_kwh": sum(profile)})
    batteries = [{"id": f"BESS-{i+1:02}", "capacity_kwh": s["battery_capacity_kwh"],
                  "power_kw": min(s["battery_capacity_kwh"] * .5, power),
                  "charge_efficiency": .95, "discharge_efficiency": .95,
                  "initial_soc_kwh": 0, "wear_per_discharge_kwh": .012}
                 for i, power in enumerate((4, 5, 6))]
    center = {"id": "DC-01", "name": s["city"] + " compute hub",
              "gpu_slots": s["gpu_slots"], "gpu_power_kw": s["gpu_power_kw"]}
    return roofs, batteries, [center]


def _jobs(s):
    definitions = [
        ("Model evaluation", 0, 18, 44),
        ("Embedding index update", 4, 21, 36),
        ("Batch inference", 7, 24, 32),
    ]
    return [{"id": f"GPU-{i+1:02}", "name": name, "release_hour": release,
             "deadline_hour": min(deadline, s["deadline_hour"]),
             "required_gpu_hours": math.floor(work * s["gpu_workload_scale"] + .5)}
            for i, (name, release, deadline, work) in enumerate(definitions)]


def _forecast(s, roofs):
    sun = [sum(r["solar_profile"][h] for r in roofs) for h in HOURS]
    house = spread(20 * 10.5 * s["household_scale"], HOUSEHOLD)
    dc = [3.0 + .55 * (8 <= h <= 19) for h in HOURS]
    price = [s["retail_price"] * (1.35 if 17 <= h <= 21 else .77 if h < 6 else 1)
             for h in HOURS]
    return {"generation": sun, "household": house, "dc_fixed": dc, "price": price}


def _allocate(s, f, jobs, caps, mode):
    # A small min-cost flow graph enforces overlapping deadline windows and GPU slots.
    # Residual edges allow a flexible job to release a slot needed by an earlier deadline.
    source = 0
    first_hour = 1 + len(jobs)
    sink = first_hour + 24
    graph = [[] for _ in range(sink+1)]

    def edge(u, v, cap, cost):
        forward = [v, len(graph[v]), cap, cost]
        backward = [u, len(graph[u]), 0, -cost]
        graph[u].append(forward)
        graph[v].append(backward)
        return forward

    allocations = []
    for j, job in enumerate(jobs):
        edge(source, j+1, job["required_gpu_hours"], 0.)
        links = {}
        for h in range(job["release_hour"], job["deadline_hour"]):
            if caps[h]:
                links[h] = edge(j+1, first_hour+h, caps[h], 0.)
        allocations.append(links)
    for h in HOURS:
        if mode == "first-available":
            edge(first_hour+h, sink, caps[h], h)
            continue
        fixed = f["household"][h] + f["dc_fixed"][h]
        surplus = max(0., f["generation"][h] - fixed)
        # Price each marginal occupied GPU. Value solar that would otherwise be
        # exported at its feed-in tariff, and curtailed solar at zero.
        for slot in range(caps[h]):
            kw = s["gpu_power_kw"]
            before = max(0., surplus - slot * kw)
            free = min(kw, max(0., before - s["export_limit_kw"]))
            solar = min(kw, before)
            cost = ((solar - free) * s["export_price"] + (kw - solar) * f["price"][h])
            if mode == "solar-priority":
                cost += (kw - solar) * (1 + max(f["price"]) + s["export_price"])
            unit_cost = cost + h * .0000001
            edges = graph[first_hour+h]
            if edges and edges[-1][0] == sink and abs(edges[-1][3] - unit_cost) < 1e-10:
                edges[-1][2] += 1
            else:
                edge(first_hour+h, sink, 1, unit_cost)

    while True:
        dist = [math.inf] * len(graph)
        parent = [None] * len(graph)
        dist[source] = 0.
        queue, queued = deque([source]), {source}
        while queue:
            u = queue.popleft()
            queued.remove(u)
            for i, (v, rev, cap, cost) in enumerate(graph[u]):
                if cap and dist[u] + cost < dist[v] - 1e-11:
                    dist[v] = dist[u] + cost
                    parent[v] = (u, i)
                    if v not in queued:
                        queued.add(v)
                        queue.append(v)
        if parent[sink] is None:
            break
        volume = sum(j["required_gpu_hours"] for j in jobs)
        v = sink
        while v != source:
            u, i = parent[v]
            volume = min(volume, graph[u][i][2])
            v = u
        v = sink
        while v != source:
            u, i = parent[v]
            forward = graph[u][i]
            forward[2] -= volume
            graph[v][forward[1]][2] += volume
            v = u
    return [[caps[h] - links[h][2] if h in links else 0 for h in HOURS]
            for links in allocations]


def _meter(s, f, batteries, jobs, proposal, battery_mode, policy=None):
    soc = [0.] * len(batteries)
    actual = [[0] * 24 for _ in jobs]
    hours = []
    deadline_order = sorted(range(len(jobs)), key=lambda i: jobs[i]["deadline_hour"])
    planned_deficit = [
        max(0., f["household"][h] + f["dc_fixed"][h]
            + sum(row[h] for row in proposal) * s["gpu_power_kw"] - f["generation"][h])
        if h not in s["outage_hours"] else 0. for h in HOURS
    ]
    for h in HOURS:
        online = h not in s["outage_hours"]
        pv = f["generation"][h]
        fixed = f["household"][h] + f["dc_fixed"][h]
        available = pv if online else 0.
        grid_in = s["import_limit_kw"] if online else 0.
        grid_out = s["export_limit_kw"] if online else 0.
        max_in = [min(b["power_kw"], (b["capacity_kwh"] - soc[i]) / b["charge_efficiency"])
                  if online else 0. for i, b in enumerate(batteries)]
        max_out = [min(b["power_kw"], soc[i] * b["discharge_efficiency"])
                   if online else 0. for i, b in enumerate(batteries)]
        headroom = max(0., available + grid_in + sum(max_out) - fixed)
        slots_left = min(s["gpu_slots"], math.floor((headroom + EPS) / s["gpu_power_kw"]))
        for j in deadline_order:
            actual[j][h] = min(slots_left, proposal[j][h])
            slots_left -= actual[j][h]
        slots = sum(row[h] for row in actual)
        gpu = slots * s["gpu_power_kw"]
        demand = fixed + gpu
        direct = min(demand, available)
        deficit = demand - direct
        surplus = available - direct
        charge_request = max(0., surplus - grid_out) if battery_mode == "spill-first" else surplus
        discharge_request = min(deficit, sum(max_out))
        if battery_mode == "reserve-grid" and deficit > EPS:
            # Give later peak-price and feeder-constrained hours first claim on stored solar.
            reserve = sum(min(sum(b["power_kw"] for b in batteries),
                              (d if f["price"][k] > f["price"][h] + EPS
                               else max(0., d - s["import_limit_kw"])))
                          for k, d in enumerate(planned_deficit) if k > h)
            free_storage = max(0., sum(soc[i] * b["discharge_efficiency"]
                                       for i, b in enumerate(batteries)) - reserve)
            discharge_request = min(discharge_request, max(deficit - grid_in, free_storage))
        charge_ratio = min(1., charge_request / sum(max_in)) if sum(max_in) > EPS else 0.
        discharge_ratio = discharge_request / sum(max_out) if sum(max_out) > EPS else 0.
        cells = []
        for i, b in enumerate(batteries):
            charge = max_in[i] * charge_ratio
            discharge = max_out[i] * discharge_ratio
            soc[i] += charge * b["charge_efficiency"] - discharge / b["discharge_efficiency"]
            soc[i] = min(b["capacity_kwh"], max(0., soc[i]))
            cells.append({"id": b["id"], "charge": charge, "discharge": discharge, "soc": soc[i]})
        discharge = sum(c["discharge"] for c in cells)
        imported = min(grid_in, max(0., deficit - discharge))
        unmet = max(0., deficit - discharge - imported)
        hours.append({
            "hour": h, "generation": pv, "household": f["household"][h], "dc_fixed": f["dc_fixed"][h],
            "gpu_kwh": gpu, "gpu_slots_used": slots, "demand": demand, "direct": direct,
            "grid_import": imported, "unmet": unmet, "grid_available": online,
            "import_limit_kw": grid_in, "export_limit_kw": grid_out, "price": f["price"][h],
            "export_price": s["export_price"], "battery_states": cells,
            "job_ids": [jobs[j]["id"] for j in range(len(jobs)) if actual[j][h]]
        })
    # Perfect-forecast terminal constraint. Withdraw only input that no later load used.
    # Moving that surplus back to export or curtailment preserves every discharge.
    for i, b in enumerate(batteries):
        unused_input = soc[i] / b["charge_efficiency"]
        for row in reversed(hours):
            cell = row["battery_states"][i]
            remove = min(unused_input, cell["charge"])
            cell["charge"] -= remove
            unused_input -= remove
        inventory = 0.
        for row in hours:
            cell = row["battery_states"][i]
            inventory += cell["charge"] * b["charge_efficiency"] - cell["discharge"] / b["discharge_efficiency"]
            cell["soc"] = max(0., inventory)
    for row in hours:
        cells = row["battery_states"]
        for key in ("charge", "discharge", "soc"):
            row[key] = sum(c[key] for c in cells)
        surplus = max(0., row["generation"] - row["direct"] - row["charge"])
        row["grid_export"] = export_allocation(
            row["generation"], row["direct"], row["charge"], row["export_limit_kw"], policy
        ) if row["grid_available"] else 0.
        row["curtailed"] = max(0., surplus - row["grid_export"])
        row["battery_loss"] = sum(c["charge"] * (1 - b["charge_efficiency"])
                                  + c["discharge"] * (1 / b["discharge_efficiency"] - 1)
                                  for c, b in zip(cells, batteries))
        # Allocate a common-bus renewable share proportionally across served loads.
        served = row["demand"] - row["unmet"]
        renewable_fraction = (row["direct"] + row["discharge"]) / served if served > EPS else 0.
        row["renewable_to_compute"] = row["gpu_kwh"] * renewable_fraction
        row["battery_wear"] = sum(c["discharge"] * b["wear_per_discharge_kwh"] for c, b in zip(cells, batteries))
        row["cost"] = row["price"] * row["grid_import"] - row["export_price"] * row["grid_export"] + row["battery_wear"]
    jobs_out = []
    for job, schedule in zip(jobs, actual):
        work = sum(schedule)
        jobs_out.append({**job, "schedule": schedule, "scheduled_gpu_hours": work,
                         "completed": work == job["required_gpu_hours"]})
    return hours, jobs_out


def _result(s, hours, jobs, schedule, battery_mode):
    totals = {key: sum(h[key] for h in hours) for key in (
        "generation", "household", "dc_fixed", "gpu_kwh", "demand", "direct",
        "charge", "discharge", "grid_import", "grid_export", "curtailed", "unmet",
        "renewable_to_compute", "battery_loss", "battery_wear", "cost")}
    served = totals["demand"] - totals["unmet"]
    work = sum(j["scheduled_gpu_hours"] for j in jobs)
    required = sum(j["required_gpu_hours"] for j in jobs)
    violations = []
    for row in hours:
        allocated = row["direct"] + row["charge"] + row["grid_export"] + row["curtailed"]
        if abs(allocated - row["generation"]) > EPS:
            violations.append(f"Hour {row['hour']:02d}: policy violates solar energy conservation.")
        if row["grid_export"] > row["export_limit_kw"] + EPS:
            violations.append(f"Hour {row['hour']:02d}: policy exceeds feeder export capacity.")
    if totals["unmet"] > EPS:
        violations.append(f"{totals['unmet']:.2f} kWh of fixed load cannot be served within the available feeder capacity.")
    if required != work:
        violations.append(f"{required-work} GPU-hours could not be scheduled inside job windows and grid limits.")
    peak_in = max(h["grid_import"] for h in hours)
    peak_out = max(h["grid_export"] for h in hours)
    loading = max(peak_in / s["import_limit_kw"] if s["import_limit_kw"] else 0,
                  peak_out / s["export_limit_kw"] if s["export_limit_kw"] else 0)
    totals.update({
        "gpu_hours": work, "required_gpu_hours": required, "unserved_gpu_hours": required-work,
        "completed_jobs": sum(j["completed"] for j in jobs), "terminal_soc": hours[-1]["soc"],
        "gpu_renewable_pct": 100 * totals["renewable_to_compute"] / totals["gpu_kwh"] if totals["gpu_kwh"] else 0.,
        "solar_coverage_pct": 100 * (totals["direct"] + totals["discharge"]) / served if served > EPS else 0.,
        "peak_import_kw": peak_in, "peak_export_kw": peak_out, "peak_utilization_pct": 100 * loading,
        "feasible": not violations, "violations": violations
    })
    return {"strategy": schedule, "battery_strategy": battery_mode, "hours": hours, "jobs": jobs, "summary": totals}


def simulate_network(inputs=None, policy=None):
    """Compare energy-aware GPU schedules against first-available processing.

    Holding the same jobs, assets and tariffs across alternatives makes each result
    reproducible. The scheduler prioritizes serving fixed loads and completing jobs,
    then minimizes net expenditure across the evaluated dispatch policies.
    """
    s = _settings({} if inputs is None else inputs)
    roofs, cells, centers = _assets(s)
    jobs = _jobs(s)
    f = _forecast(s, roofs)
    zero = [[0] * 24 for _ in jobs]
    no_jobs, _ = _meter(s, f, cells, jobs, zero, "load-follow")
    firm, flexible = [], []
    for h in HOURS:
        fixed = f["household"][h] + f["dc_fixed"][h]
        room = f["generation"][h] + s["import_limit_kw"] - fixed
        stored = no_jobs[h-1]["battery_states"] if h else []
        extra = sum(min(c["soc"] * b["discharge_efficiency"], b["power_kw"])
                    for c, b in zip(stored, cells))
        def available(kwh):
            if h in s["outage_hours"]:
                return 0
            return min(s["gpu_slots"], max(0, math.floor((kwh + EPS) / s["gpu_power_kw"])))
        firm.append(available(room))
        flexible.append(available(room+extra))
    candidates = []
    proposals = set()
    for cap in (firm, flexible):
        for schedule in ("first-available", "energy-price", "solar-priority"):
            allocation = _allocate(s, f, jobs, cap, schedule)
            signature = tuple(tuple(row) for row in allocation)
            if signature in proposals:
                continue
            proposals.add(signature)
            for battery in ("load-follow", "spill-first", "reserve-grid"):
                hours, assigned = _meter(s, f, cells, jobs, allocation, battery, policy)
                candidates.append(_result(s, hours, assigned, schedule, battery))
    baseline = candidates[0]
    def rank(candidate):
        v = candidate["summary"]
        return (not v["feasible"], round(v["unmet"], 7), v["unserved_gpu_hours"], round(v["cost"], 7),
                -round(v["renewable_to_compute"], 7), round(v["curtailed"], 7))
    optimal = min(candidates, key=rank)
    summary = optimal["summary"]
    return {
        "inputs": s, "rooftops": roofs, "batteries": cells, "data_centers": centers,
        "capacity_kw": sum(r["capacity_kw"] for r in roofs), "baseline": baseline, "optimized": optimal,
        "evaluated_policies": len(candidates),
        "decision": (f"Selected {optimal['strategy']} GPU scheduling with {optimal['battery_strategy']} storage "
                     f"after comparing {len(candidates)} dispatches. "
                     f"Delivered {summary['gpu_hours']} of {summary['required_gpu_hours']} GPU-hours."),
        "model_basis": "Simulated regional feeder with fixed household and data-center loads, divisible batch jobs, and three solar-charged batteries. No islanded service during grid outages.",
        "renewable_accounting": "Served loads share the common bus's instantaneous solar and solar-charged battery fraction."
    }
