"""Isolated infrastructure rehearsal powered by Helios's simulation and QA engines."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
import logging
from pathlib import Path
from threading import Lock, Thread
from time import monotonic, perf_counter
from uuid import uuid4

from . import factory, rooftop_map, satellite
from .energy import export_allocation, simulate
from .finance import calculate_finance, regional_scaling
from .network import simulate_network
from .workspace import roof_conditions


FEEDER = {
    "id": "N02", "previous_export_limit_kw": 20, "export_limit_kw": 7,
    "requirement": "Limit feeder export to 7 kW. Deduct household load and battery charging before computing export.",
}
TESTS = ("test_demo_policy.py",)
LOGGER = logging.getLogger(__name__)


def site_model(site):
    return {
        "city": site["city"], "site_capacity_kw": site["capacity_kw"], "solar_profile": site["solar_profile"],
        "specific_yield_kwh_kw": sum(site["irradiation"]) * .8,
    }


def meter(policy):
    exported = export_allocation(20, 8, 6, FEEDER["export_limit_kw"], policy)
    return {"solar": 20, "household": 8, "charging": 6, "export": exported,
            "allocated": 14 + exported, "balanced": exported <= 6}


def candidate_sites():
    focus = rooftop_map.FOCUS_SITE
    _, _, roofs = rooftop_map.footprints(focus["city"])
    center = roofs[focus["footprint_id"]].center
    nearest = sorted(
        (roof for roof in roofs.values() if 45 <= roof.area <= 160 and roof.index != focus["footprint_id"]),
        key=lambda roof: sum((a-b)**2 for a, b in zip(center, roof.center)),
    )[:3]
    return [roofs[focus["footprint_id"]], *nearest]


class Mission:
    def __init__(self, root, mission_id):
        self.root = Path(root) / mission_id
        self.lock = Lock()
        self.started = perf_counter()
        self.data = {"id": mission_id, "status": "discovering", "events": [], "artifacts": {}, "created_at": satellite.now()}

    def snapshot(self):
        with self.lock:
            return deepcopy(self.data)

    def update(self, **items):
        with self.lock:
            self.data.update(items)

    def artifact(self, name, value):
        satellite.write_json(self.root / (name + ".json"), value)
        with self.lock:
            self.data["artifacts"][name] = value

    def event(self, node, agent, task, *, status="completed", requires=(), produces=None, evidence=None):
        with self.lock:
            self.data["events"].append({
                "id": len(self.data["events"]) + 1, "node": node, "agent": agent, "task": task,
                "status": status, "requires": list(requires), "produces": produces, "evidence": evidence,
                "elapsed_ms": round((perf_counter() - self.started) * 1000),
            })

    def worker(self, fn):
        try:
            fn()
        except (OSError, ValueError, RuntimeError) as error:
            self.update(status="failed", error=str(error))
        except Exception:
            LOGGER.exception("Unexpected infrastructure rehearsal failure")
            self.update(status="failed", error="The local mission stopped unexpectedly. No further deployment was attempted.")

    def discover(self):
        self.event("discover", "Satellite Discovery", "Rank nearby mapped footprints", status="running")
        focus = rooftop_map.FOCUS_SITE
        candidates = []
        for roof in candidate_sites():
            mapped = roof.index == focus["footprint_id"]
            usable = round(roof.area * .75, 1)
            # Favor a roof with an independently matched building envelope for this demonstration.
            candidates.append({"footprint_id": roof.index, "area_m2": round(roof.area, 1),
                               "usable_m2": usable, "coordinates": roof.outline, "matched_envelope": mapped,
                               "score": round(min(usable, 80) / 80 * 65 + (35 if mapped else 0), 1)})
        candidates.sort(key=lambda row: row["score"], reverse=True)
        winner = candidates[0]
        geometry = rooftop_map.detect(focus["city"], footprint_id=winner["footprint_id"])
        fields = {"city": focus["city"], "date": focus["date"], "area_m2": geometry["footprint_area_m2"],
                  "name": focus["name"] if winner["matched_envelope"] else "Setagaya rooftop"}
        assessed = satellite.assess(fields, self.root / "observations", fetch=False)
        site = {**assessed, **geometry}
        self.artifact("discovery", {"candidates": candidates, "selected": winner["footprint_id"]})
        self.update(property=site, status="evaluating")
        self.event("discover", "Satellite Discovery", "Select a rooftop using roof area and geometry confidence",
                   produces="discovery")

        inputs = {**roof_conditions(site), "export_price": .16, "retail_price": .30, "annual_rent": 150}
        finance_inputs = {**inputs, "cost_per_kw": 690, "annual_rent": 150}

        def solar():
            return {"daily_kwh": site["daily_generation_kwh"], "capacity_kw": site["capacity_kw"],
                    "resource": site["source"], "observation": site["measurement_date"]}

        def grid():
            schedule = simulate_network(site_model(site), factory.SAFE)
            return {"import_limit_kw": schedule["inputs"]["import_limit_kw"],
                    "export_limit_kw": schedule["inputs"]["export_limit_kw"],
                    "peak_import_kw": schedule["optimized"]["summary"]["peak_import_kw"],
                    "feasible": schedule["optimized"]["summary"]["feasible"]}

        def investment():
            dispatch = simulate(inputs)
            finance = calculate_finance(finance_inputs, dispatch, site)
            procurement = regional_scaling(inputs, dispatch, site["capacity_kw"])
            return {**{key: finance[key] for key in ("installation_cost", "payback_years", "investor_gross_revenue",
                                                    "homeowner_rent", "homeowner_savings", "npv", "feasible")},
                    "procurement": procurement["rows"]}

        def risk():
            stressed = {**site, "annual_generation_kwh": site["annual_generation_kwh"] * .75}
            result = calculate_finance(finance_inputs, simulate(inputs), stressed)
            return {"stress": "25% less annual solar yield", "npv": result["npv"], "feasible": result["feasible"],
                    "assumptions": ["Indicative tariffs and capital costs", "Roof structure and interconnection require review"]}

        self.parallel((
            ("solar", "Solar Agent", "Estimate roof yield", solar),
            ("grid-review", "Grid Agent", "Check simulated interconnection", grid),
            ("investment", "Investment Agent", "Calculate contract cash flows", investment),
            ("risk", "Risk Agent", "Stress-test the yield assumption", risk),
        ), ("discovery",))
        self.artifact("proposal", {
            "eligible": self.data["artifacts"]["grid-review"]["feasible"] and self.data["artifacts"]["investment"]["feasible"],
            "condition": "Simulated contract. Survey and interconnection approval required.",
        })
        self.event("proposal", "Orchestrator", "Merge the four independent reviews",
                   requires=("solar", "grid-review", "investment", "risk"), produces="proposal")
        self.update(status="awaiting_activation")

    def parallel(self, tasks, requires):
        def execute(node, agent, task, fn):
            self.event(node, agent, task, status="running", requires=requires)
            return fn()

        with ThreadPoolExecutor(max_workers=4, thread_name_prefix="helios-demo") as executor:
            pending = {executor.submit(execute, *item): item[:3] for item in tasks}
            for future in as_completed(pending):
                node, agent, task = pending[future]
                self.artifact(node, future.result())
                self.event(node, agent, task, requires=requires, produces=node)

    def activate(self):
        with self.lock:
            status = self.data["status"]
            if status in {"operating", "complete"}:
                return
            if status != "awaiting_activation":
                raise ValueError("Wait for the site review to finish.")
            if not self.data["artifacts"]["proposal"]["eligible"]:
                raise ValueError("The simulated proposal did not pass its investment and interconnection gates.")
            self.data["status"] = "operating"
        Thread(target=self.worker, args=(self.operate,), daemon=True).start()

    def operate(self):
        site = self.data["property"]
        active = site_model(site)
        clear = simulate_network(active, factory.SAFE)
        self.artifact("activation", {"mode": "simulation", "homeowner_rent": self.data["artifacts"]["investment"]["homeowner_rent"]})
        self.event("activation", "Orchestrator", "Activate the approved simulation", requires=("proposal",), produces="activation")
        self.update(clear=clear)
        cloudy = {**active, "weather": "cloudy"}
        schedule = simulate_network(cloudy, factory.SAFE)
        base, optimized = schedule["baseline"]["summary"], schedule["optimized"]["summary"]
        self.parallel((
            ("forecast", "Forecast Agent", "Reforecast solar under cloud cover",
             lambda: {"clear_kwh": clear["optimized"]["summary"]["generation"], "cloudy_kwh": optimized["generation"]}),
            ("battery", "Battery Agent", "Calculate available discharge",
             lambda: {"discharge_kwh": optimized["discharge"], "reserve_kwh": optimized["terminal_soc"]}),
            ("grid", "Grid Agent", "Calculate required grid purchases",
             lambda: {"import_kwh": optimized["grid_import"], "peak_kw": optimized["peak_import_kw"]}),
            ("compute", "Compute Agent", "Reschedule flexible jobs within their deadlines",
             lambda: {"gpu_hours": optimized["gpu_hours"], "required_gpu_hours": optimized["required_gpu_hours"],
                      "jobs": schedule["optimized"]["jobs"]}),
        ), ("activation",))
        self.artifact("optimization", {"baseline": base, "optimized": optimized, "scheduler": schedule["decision"]})
        self.event("optimize", "Optimization Agent", "Select the feasible dispatch with the best modeled operating result",
                   requires=("forecast", "battery", "grid", "compute"), produces="optimization")
        self.update(cloudy=schedule)
        self.harness(cloudy)

    def harness(self, base):
        self.event("orchestrator", "Orchestrator", "Open a change request for the amended feeder",
                   requires=("optimization",), produces="change-request")
        self.artifact("change-request", {"affected": "feeder export allocation", "unaffected": ["GPU deadlines", "Tariffs", "Solar profile"]})
        self.artifact("specification", FEEDER)
        self.event("specification", "Specification Agent", "Write an executable energy-conservation requirement",
                   requires=("change-request",), produces="specification")
        self.artifact("architecture", {
            "affected": "subtract_battery_charge", "dependency": "energy.export_allocation → roof and neighborhood dispatch",
            "unchanged": self.data["artifacts"]["change-request"]["unaffected"],
        })
        self.event("architecture", "Architecture Agent", "Isolate the affected export allocation policy",
                   requires=("specification",), produces="architecture")
        state = factory.initial(self.root)
        state = factory.stage(self.root, state, {"subtract_battery_charge": False}, "legacy-candidate")
        before = meter(factory.read_policy(self.root, state["candidate_version"]))
        self.artifact("candidate", {"version": state["candidate_version"], "meter": before})
        self.event("engineering", "Engineering Agent", "Stage the scripted legacy policy for regression",
                   requires=("architecture",), produces="candidate")
        self.event("testing", "Testing Agent", "Execute independent pytest regression", status="running", requires=("candidate",))
        state, failed = factory.run_tests(self.root, state, suites=TESTS)
        self.artifact("failed-test", failed)
        self.event("testing", "Testing Agent", "Block the candidate that violates the amended feeder rule",
                   status="failed", requires=("candidate",), produces="failed-test", evidence=failed["exit_code"])
        if failed["exit_code"] != 1 or not any(failure["test"] == "test_amended_feeder_deducts_storage_before_export"
                                               for failure in failed["failures"]):
            raise RuntimeError("The expected feeder regression did not run. Deployment blocked.")
        state = factory.stage(self.root, state, factory.SAFE, "retesting")
        self.artifact("correction", {"version": state["candidate_version"], "diff": state["diff"], "changed": ["subtract_battery_charge"]})
        self.event("repair", "Repair Agent", "Regenerate the single affected policy field",
                   requires=("failed-test", "architecture"), produces="correction")
        self.event("validation", "Validation Agent", "Repeat the feeder test and check the operating model",
                   status="running", requires=("correction",))
        candidate = factory.read_policy(self.root, state["candidate_version"])
        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="helios-validation") as executor:
            retest = executor.submit(factory.run_tests, self.root, state, suites=(*TESTS, "test_policy.py"))
            simulation = executor.submit(simulate_network, {**base, "export_limit_kw": FEEDER["export_limit_kw"]}, candidate)
            _, passed = retest.result()
            deployed = simulation.result()
        corrected = meter(candidate)
        valid = passed["passed"] and corrected["balanced"] and deployed["optimized"]["summary"]["feasible"]
        self.artifact("validation", {"passed": valid, "pytest": passed, "meter": corrected})
        self.event("validation", "Validation Agent", "Check the retest, AC balance, feeder limit, and workload completion",
                   status="completed" if valid else "failed", requires=("correction",), produces="validation")
        if not valid:
            raise RuntimeError("The candidate failed the release gate. No demo policy was deployed.")
        deployment = {"version": state["candidate_version"], "meter": corrected, "export_limit_kw": FEEDER["export_limit_kw"]}
        self.artifact("deployment", deployment)
        self.event("deployment", "Deployment Agent", "Activate the verified version in the mission’s digital twin",
                   requires=("validation",), produces="deployment")
        self.update(deployed=deployed, status="complete")


class MissionRegistry:
    def __init__(self, root):
        self.root = root
        self.lock = Lock()
        self.runs = {}

    def start(self):
        with self.lock:
            if sum(mission.data["status"] in {"discovering", "evaluating", "operating"} for mission in self.runs.values()) >= 3:
                raise ValueError("The mission runner is busy. Try again shortly.")
            if len(self.runs) >= 32:
                oldest = next((key for key, mission in self.runs.items()
                               if mission.data["status"] in {"complete", "failed", "awaiting_activation"}), None)
                if oldest is not None:
                    del self.runs[oldest]
            mission_id = uuid4().hex
            mission = self.runs[mission_id] = Mission(self.root, mission_id)
        Thread(target=mission.worker, args=(mission.discover,), daemon=True).start()
        return mission.snapshot()

    def get(self, mission_id):
        with self.lock:
            return self.runs.get(mission_id)
