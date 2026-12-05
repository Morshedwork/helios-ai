"""Deterministic, hourly AC-bus dispatch. All energy flows use kWh per one-hour step."""

import math

HOURS = range(24)
EPS = 1e-7
WEATHER = {"clear": 1.0, "cloudy": 0.55, "overcast": 0.25}
DAYLIGHT = [max(0.0, math.sin(math.pi * (hour - 7) / 10)) if 7 < hour < 17 else 0.0 for hour in HOURS]
HOUSEHOLD = [0.65] * 6 + [1.15, 1.3, 1.05] + [0.8] * 8 + [1.2, 1.6, 1.8, 1.6, 1.3, 1.0, 0.75]


def number(value, label, low=0.0, high=1e9):
    if isinstance(value, bool):
        raise ValueError(f"{label} must be a number")
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{label} must be a number") from None
    if not math.isfinite(result) or not low <= result <= high:
        raise ValueError(f"{label} must be between {low:g} and {high:g}")
    return result


def hour_index(value, label):
    index = number(value, label, 0, 23)
    if index != int(index):
        raise ValueError(f"{label} must be a whole hour")
    return int(index)


def series(values, name):
    if not isinstance(values, (tuple, list)) or len(values) != 24:
        raise ValueError(f"{name} must contain exactly 24 hourly values")
    return [number(v, name) for v in values]


def spread(total, weights):
    denominator = sum(weights)
    if total and denominator == 0:
        raise ValueError("A positive energy total requires a nonzero hourly profile")
    return [total * w / denominator if denominator else 0.0 for w in weights]


def in_window(hour, start, end):
    return start <= hour <= end if start <= end else hour >= start or hour <= end


def prepare(inputs):
    if not isinstance(inputs, dict):
        raise ValueError("Simulation inputs must be an object")
    scenario = inputs.get("scenario", "fixture")
    if scenario not in ("fixture", "rooftop"):
        raise ValueError("scenario must be fixture or rooftop")
    fixture = scenario == "fixture"
    settings = {"scenario": scenario}
    defaults = {"solar_kwh": 20, "household_kwh": 8, "flexible_kwh": 4, "battery_kwh": 2,
                "retail_price": 0.2, "export_price": 0.09, "export_limit_kw": 6,
                "regional_demand_kwh": 240, "max_charge_kw": 2, "max_discharge_kw": 2,
                "battery_wear_per_kwh": 0.01, "initial_soc_kwh": 0, "operating_cost_daily": 0}
    for key, default in defaults.items():
        settings[key] = number(inputs.get(key, default), key)
    for key, default in (("charge_efficiency", 1.0), ("discharge_efficiency", 0.9)):
        settings[key] = number(inputs.get(key, default), key, 0.001, 1)
    if settings["initial_soc_kwh"] > settings["battery_kwh"]:
        raise ValueError("Initial state of charge exceeds battery capacity")
    weather = inputs.get("weather", "clear")
    if weather not in WEATHER:
        raise ValueError("weather must be clear, cloudy or overcast")
    settings["weather"] = weather
    raw_solar = inputs.get("solar_profile")
    if raw_solar is None:
        solar = spread(settings["solar_kwh"], DAYLIGHT)
    else:
        solar = series(raw_solar, "solar_profile")
        if "solar_kwh" in inputs:
            solar = spread(settings["solar_kwh"], solar)
        settings["solar_kwh"] = sum(solar)
    solar = [value * WEATHER[weather] for value in solar]
    fixed = (series(inputs["fixed_profile"], "fixed_profile") if "fixed_profile" in inputs else
             spread(settings["household_kwh"], DAYLIGHT if fixture else HOUSEHOLD))
    settings["household_kwh"] = sum(fixed)
    hourly = {}
    for key, scalar in (("retail_prices", "retail_price"), ("export_prices", "export_price")):
        hourly[key] = series(inputs[key], key) if key in inputs else [settings[scalar]] * 24
    base_limit = settings["export_limit_kw"]
    if "export_limits" in inputs:
        limits = [min(base_limit, value) for value in series(inputs["export_limits"], "export_limits")]
    elif fixture:
        # The synthetic agreement allocates six kWh across daylight and two at 20:00.
        limits = [min(base_limit, cap) for cap in spread(6.0, DAYLIGHT)]
        limits[20] = min(base_limit, 2.0)
    else:
        limits = [base_limit] * 24
    if "regional_profile" in inputs:
        regional = series(inputs["regional_profile"], "regional_profile")
        settings["regional_demand_kwh"] = sum(regional)
    else:
        regional = spread(settings["regional_demand_kwh"], [1.0] * 24)
    outages = inputs.get("outage_hours", [])
    if not isinstance(outages, (list, tuple)):
        raise ValueError("outage_hours must be a list of local hours")
    offline = sorted({hour_index(hour, "outage_hours") for hour in outages})
    settings["outage_hours"] = offline
    for key, default in (("flex_start_hour", 8), ("flex_end_hour", 21), ("flex_preferred_hour", 19)):
        settings[key] = hour_index(inputs.get(key, default), key)
    settings["flex_max_kw"] = number(inputs.get("flex_max_kw", max(1, settings["flexible_kwh"])), "flex_max_kw")
    return settings, dict(solar=solar, fixed=fixed, limits=limits, regional=regional, **hourly)


def export_allocation(generation, household, battery_charge, export_limit, policy=None):
    """Execute one of two fixed, inspectable policy templates."""
    if policy is not None:
        if not isinstance(policy, dict) or type(policy.get("subtract_battery_charge", True)) is not bool:
            raise ValueError("subtract_battery_charge must be boolean")
        if not policy.get("subtract_battery_charge", True):
            return max(0, generation - household)  # Deliberate fault-injection template.
    return min(max(0, generation - household - battery_charge), export_limit)


def flexible_schedule(s, p, mode):
    flex = [0.0] * 24
    amount, power = s["flexible_kwh"], s["flex_max_kw"]
    window = [h for h in HOURS if in_window(h, s["flex_start_hour"], s["flex_end_hour"])]
    preferred = s["flex_preferred_hour"]
    ordinary = sorted(window, key=lambda h: (h - preferred) % 24)
    solar = [0 if h in s["outage_hours"] else max(0, p["solar"][h] - p["fixed"][h]) for h in HOURS]
    if mode == "solar-shaped":
        # Distribute appliances over surplus hours, preserving constrained export headroom.
        eligible = [h for h in window if solar[h] > EPS]
        remaining = amount
        while eligible and remaining > EPS:
            shares = spread(remaining, [solar[h] for h in eligible])
            for h, proposed in zip(eligible, shares):
                take = min(proposed, power - flex[h], solar[h] - flex[h])
                flex[h] += take
                remaining -= take
            eligible = [h for h in eligible if flex[h] < min(power, solar[h]) - EPS]
    else:
        remaining = amount
    order = ordinary
    if mode != "ordinary":
        order = sorted(ordinary, key=lambda h: (h in s["outage_hours"],
                       -(solar[h] - flex[h] > EPS), p["export_prices"][h] if solar[h] > EPS else p["retail_prices"][h],
                       -solar[h], (h - preferred) % 24))
    for h in order:
        take = min(remaining, power - flex[h])
        flex[h] += take
        remaining -= take
        if remaining < EPS:
            break
    return flex


def dispatch(s, p, flex, schedule, battery_mode, policy):
    soc = initial = s["initial_soc_kwh"]
    eta_in, eta_out = s["charge_efficiency"], s["discharge_efficiency"]
    rows = []
    violations = []
    if abs(sum(flex) - s["flexible_kwh"]) > EPS:
        violations.append("Flexible demand exceeds appliance power within its allowed window.")
    deficits = [max(0, p["fixed"][h] + flex[h] - p["solar"][h]) for h in HOURS]
    headroom = [min(p["limits"][h], p["regional"][h]) for h in HOURS]
    future_sink = [0.0] * 25
    for h in reversed(HOURS):
        available = 0.0
        if h not in s["outage_hours"]:
            surplus = max(0, p["solar"][h] - p["fixed"][h] - flex[h])
            grid_room = max(0, headroom[h] - surplus)
            available = deficits[h] + (grid_room if p["export_prices"][h] > s["battery_wear_per_kwh"] else 0)
        future_sink[h] = future_sink[h + 1] + min(s["max_discharge_kw"], available)
    for h in HOURS:
        generation, fixed = p["solar"][h], p["fixed"][h]
        demand = fixed + flex[h]
        online = h not in s["outage_hours"]
        usable = generation if online else 0
        direct = min(usable, demand)
        surplus, deficit = usable - direct, demand - direct
        limit = headroom[h] if online else 0
        charge = battery_to_house = battery_to_grid = 0.0
        if online and battery_mode != "idle":
            candidate = surplus if battery_mode == "store-first" else max(0, surplus - limit)
            space = (s["battery_kwh"] - soc) / eta_in
            future_space = max(0, future_sink[h + 1] / eta_out - (soc - initial)) / eta_in
            charge = max(0.0, min(candidate, space, future_space, s["max_charge_kw"]))
        solar_to_grid = export_allocation(usable, direct, charge, limit, policy) if online else 0
        if online and charge <= EPS and battery_mode != "idle":
            power = min(s["max_discharge_kw"], max(0, soc - initial) * eta_out)
            battery_to_house = min(deficit, power)
            if deficit <= battery_to_house + EPS and p["export_prices"][h] > s["battery_wear_per_kwh"]:
                # Reserve energy for later household purchases that exceed this hour's export price.
                reserve = sum(min(s["max_discharge_kw"], deficits[k]) for k in range(h + 1, 24)
                              if k not in s["outage_hours"] and p["retail_prices"][k] > p["export_prices"][h])
                available = max(0, (soc - initial) * eta_out - battery_to_house - reserve)
                battery_to_grid = min(max(0, limit - solar_to_grid), power - battery_to_house, available)
        discharge = battery_to_house + battery_to_grid
        previous_soc = soc
        soc += charge * eta_in - discharge / eta_out
        grid_import = max(0.0, deficit - battery_to_house) if online else 0.0
        grid_export = solar_to_grid + battery_to_grid
        curtailed = max(0, generation - direct - charge - solar_to_grid)
        unmet = max(0, deficit - battery_to_house - grid_import)
        solar_error = generation - (direct + charge + solar_to_grid + curtailed)
        if abs(solar_error) > EPS:
            violations.append(f"Hour {h:02d}: solar allocation violates conservation by {abs(solar_error):.3f} kWh.")
        if grid_export > limit + EPS:
            violations.append(f"Hour {h:02d}: grid export exceeds its limit.")
        if unmet > EPS:
            violations.append(f"Hour {h:02d}: non-islanding outage leaves {unmet:.3f} kWh unserved.")
        loss = charge * (1 - eta_in) + discharge * (1 / eta_out - 1)
        rows.append(dict(hour=h, generation=generation, fixed=fixed, flexible=flex[h], demand=demand, direct=direct,
                         charge=charge, discharge=discharge, soc=soc, initial_soc=previous_soc,
                         battery_to_house=battery_to_house, battery_to_grid=battery_to_grid, solar_to_grid=solar_to_grid,
                         grid_import=grid_import, grid_export=grid_export, curtailed=curtailed, unmet=unmet,
                         battery_loss=loss, export_limit=limit, grid_available=online, regional_demand=p["regional"][h],
                         eligible_regional=min(p["regional"][h], grid_export), price=p["retail_prices"][h],
                         export_price=p["export_prices"][h]))
    if abs(soc - initial) > EPS:
        violations.append("End-of-day battery state differs from its starting reserve.")
    totals = {key: sum(row[key] for row in rows) for key in (
        "generation", "fixed", "flexible", "demand", "direct", "charge", "discharge", "battery_to_house",
        "battery_to_grid", "solar_to_grid", "grid_import", "grid_export", "curtailed", "unmet", "battery_loss",
        "eligible_regional")}
    benefit = sum((r["direct"] + r["battery_to_house"]) * r["price"] for r in rows)
    export_revenue = sum(r["grid_export"] * r["export_price"] for r in rows)
    imports = sum(r["grid_import"] * r["price"] for r in rows)
    wear = totals["discharge"] * s["battery_wear_per_kwh"]
    gross = benefit + export_revenue
    useful = totals["direct"] + totals["battery_to_house"] + totals["grid_export"]
    totals.update(utilization_pct=100 * useful / totals["generation"] if totals["generation"] else 0,
                  gross_value=gross, net_value=gross - wear - s["operating_cost_daily"], avoided_purchases=benefit,
                  export_revenue=export_revenue, import_cost=imports, battery_wear=wear,
                  cost=imports - export_revenue + wear + s["operating_cost_daily"], terminal_soc=soc,
                  initial_soc=initial, feasible=not violations, violations=violations)
    return {"strategy": f"{schedule} / {battery_mode}", "hours": rows, "summary": totals}


def simulate(inputs, policy=None):
    """Enumerate feasible policies and pick the lowest net bill with equal terminal storage."""
    settings, profiles = prepare(inputs)
    policies = []
    for mode in ("ordinary", "solar-shaped", "solar-priority"):
        flex = flexible_schedule(settings, profiles, mode)
        for battery in ("idle", "capture-surplus", "store-first"):
            policies.append(dispatch(settings, profiles, flex, mode, battery, policy))
    feasible = [p for p in policies if p["summary"]["feasible"]]
    winner = min(feasible or policies, key=lambda p: (round(p["summary"]["unmet"], 7),
                 round(p["summary"]["cost"], 7), round(p["summary"]["curtailed"], 7)))
    return {"inputs": settings, "baseline": policies[0], "optimized": winner,
            "candidates": [{"strategy": p["strategy"], "cost": p["summary"]["cost"],
                            "curtailed": p["summary"]["curtailed"], "feasible": p["summary"]["feasible"]}
                           for p in policies],
            "decision": (f"Selected {winner['strategy']} from {len(feasible)} feasible candidates by net electricity cost."
                         if feasible else "No candidate satisfies all operating requirements. Deployment is blocked.")}
