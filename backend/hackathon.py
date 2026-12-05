"""Isolated infrastructure rehearsal powered by Helios's simulation and QA engines."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
import logging
from pathlib import Path
from threading import Lock
from time import perf_counter
from uuid import uuid4

from . import factory, rooftop_map, satellite
from .blender_analysis import fitted_estimate
from .energy import export_allocation, simulate
from .finance import calculate_finance, regional_scaling
from .network import simulate_network
from .workspace import roof_conditions


FEEDER = {
    "id": "N02", "previous_export_limit_kw": 20, "export_limit_kw": 7,
    "requirement": "Limit feeder export to 7 kW. Deduct household load and battery charging before computing export.",
}
TESTS = ("test_demo_policy.py",)
BUSY = {"discovering", "evaluating", "operating", "forecasting", "amending"}
IDLE = {"awaiting_activation", "awaiting_weather", "awaiting_feeder", "complete", "failed"}
LOGGER = logging.getLogger(__name__)


def site_model(site):
    model = {
        "city": site["city"], "site_capacity_kw": site["capacity_kw"],
        "solar_profile": site.get("regional_solar_profile", site["solar_profile"]),
        "specific_yield_kwh_kw": sum(site["irradiation"]) * .8,
    }
    if site.get("survey_profile_version"):
        model["selected_roof_profile"] = site["solar_profile"]
    return model


def meter(policy):
    exported = export_allocation(20, 8, 6, FEEDER["export_limit_kw"], policy)
    return {"solar": 20, "household": 8, "charging": 6, "export": exported,
            "allocated": 14 + exported, "balanced": abs(14 + exported - 20) < 1e-6}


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
    def __init__(self, root, mission_id, executor=None, surveyed=False):
        self.root = Path(root) / mission_id
        self.lock = Lock()
        self.executor = executor if executor is not None else ThreadPoolExecutor(max_workers=1)
        self.surveyed = surveyed
        self.started = perf_counter()
        self.data = {"id": mission_id, "status": "discovering", "events": [], "artifacts": {}, "created_at": satellite.now()}

    def snapshot(self):
        with self.lock:
            return deepcopy(self.data)

    def snapshot_if_changed(self, last_event, last_status):
        with self.lock:
            if len(self.data["events"]) == last_event and self.data["status"] == last_status:
                return None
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
            artifacts = self.data["artifacts"]
            if any(key not in artifacts for key in requires) or (produces and produces not in artifacts):
                raise RuntimeError(f"Missing shared artifact for {node}.")
            self.data["events"].append({
                "id": len(self.data["events"]) + 1, "node": node, "agent": agent, "task": task,
                "status": status, "requires": list(requires), "produces": produces, "evidence": evidence,
                "elapsed_ms": round((perf_counter() - self.started) * 1000),
            })

    def worker(self, fn, *args):
        try:
            fn(*args)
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
        site = {**assessed, "resource_coordinates": assessed["coordinates"], **geometry}
        if self.surveyed and site.get("roof_model"):
            site = fitted_estimate(site)
        site["estimate_basis"] = "mapped-panel-layout" if site.get("survey_profile_version") else "area-screening"
        self.artifact("discovery", {"candidates": candidates, "selected": winner["footprint_id"]})
        self.update(property=site, status="evaluating")
        self.event("discover", "Satellite Discovery", "Select a rooftop using roof area and geometry confidence",
                   produces="discovery")

        inputs = {**roof_conditions(site), "export_price": .16, "retail_price": .30, "annual_rent": 150}
        finance_inputs = {**inputs, "cost_per_kw": 690, "annual_rent": 150}

        def solar():
            return {"daily_kwh": site["daily_generation_kwh"], "capacity_kw": site["capacity_kw"],
                    "resource": site["source"], "observation": site["measurement_date"], "basis": site["estimate_basis"]}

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

    def activate(self, *, hold_feeder=False):
        with self.lock:
            status = self.data["status"]
            if status in {"operating", "awaiting_weather", "forecasting", "awaiting_feeder", "amending", "complete"}:
                return
            if status != "awaiting_activation":
                raise ValueError("Wait for the site review to finish.")
            if not self.data["artifacts"]["proposal"]["eligible"]:
                raise ValueError("The simulated proposal did not pass its investment and interconnection gates.")
            self.data["status"] = "operating"
        self.executor.submit(self.worker, self.operate, hold_feeder)

    def operate(self, manual=False):
        site = self.data["property"]
        active = site_model(site)
        self.event("activation", "Orchestrator", "Build the clear-weather operating schedule", status="running", requires=("proposal",))
        clear = simulate_network(active, factory.SAFE)
        self.artifact("activation", {"mode": "simulation", "homeowner_rent": self.data["artifacts"]["investment"]["homeowner_rent"]})
        self.event("activation", "Orchestrator", "Activate the approved simulation", requires=("proposal",), produces="activation")
        self.update(clear=clear, status="awaiting_weather" if manual else "forecasting")
        if not manual:
            self.forecast(manual=False)

    def apply_cloud_front(self):
        with self.lock:
            if self.data["status"] in {"forecasting", "awaiting_feeder", "amending", "complete"}:
                return
            if self.data["status"] != "awaiting_weather":
                raise ValueError("Activate the clear-weather schedule before applying a cloud front.")
            self.data["status"] = "forecasting"
        self.executor.submit(self.worker, self.forecast, True)

    def forecast(self, manual):
        cloudy = {**site_model(self.data["property"]), "weather": "cloudy"}
        clear = self.data["clear"]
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
        self.update(cloudy=schedule, status="awaiting_feeder" if manual else "amending")
        if not manual:
            self.harness()

    def amend_feeder(self):
        with self.lock:
            if self.data["status"] in {"amending", "complete"}:
                return
            if self.data["status"] != "awaiting_feeder":
                raise ValueError("Finish the cloudy dispatch before applying the feeder amendment.")
            self.data["status"] = "amending"
        self.executor.submit(self.worker, self.harness)

    def harness(self):
        base = {**site_model(self.data["property"]), "weather": "cloudy", "export_limit_kw": FEEDER["export_limit_kw"]}
        self.artifact("change-request", {"affected": "feeder export allocation", "unaffected": ["GPU deadlines", "Tariffs", "Solar profile"]})
        self.event("orchestrator", "Orchestrator", "Open a change request for the amended feeder",
                   requires=("optimization",), produces="change-request")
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
        def retest():
            self.event("retest", "Testing Agent", "Run feeder and allocation regression suites", status="running", requires=("correction",))
            _, report = factory.run_tests(self.root, state, suites=(*TESTS, "test_policy.py"))
            self.artifact("retest", report)
            self.event("retest", "Testing Agent", "Read the independent pytest exit status",
                       status="completed" if report["passed"] else "failed", requires=("correction",), produces="retest")
            return report

        def replay():
            self.event("twin-check", "Energy Fabric", "Replay all dispatch hours with the candidate", status="running", requires=("correction",))
            result = simulate_network(base, candidate)
            summary = result["optimized"]["summary"]
            check = {key: summary[key] for key in ("peak_export_kw", "feasible", "violations", "gpu_hours", "required_gpu_hours")}
            check.update(hours=len(result["optimized"]["hours"]), export_limit_kw=base["export_limit_kw"])
            self.artifact("twin-check", check)
            self.event("twin-check", "Energy Fabric", "Check the feeder, energy balance and job windows",
                       status="completed" if check["feasible"] else "failed", requires=("correction",), produces="twin-check")
            return result

        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="helios-validation") as executor:
            test_job = executor.submit(retest)
            simulation_job = executor.submit(replay)
            passed, deployed = test_job.result(), simulation_job.result()
        corrected = meter(candidate)
        valid = passed["passed"] and corrected["balanced"] and deployed["optimized"]["summary"]["feasible"]
        self.artifact("validation", {"passed": valid, "pytest": passed, "meter": corrected})
        self.event("validation", "Validation Agent", "Check the retest, AC balance, feeder limit, and workload completion",
                   status="completed" if valid else "failed", requires=("retest", "twin-check"), produces="validation")
        if not valid:
            raise RuntimeError("The candidate failed the release gate. No demo policy was deployed.")
        deployed["policy_version"] = state["candidate_version"]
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
        self.executor = ThreadPoolExecutor(max_workers=3, thread_name_prefix="helios-mission")

    def start(self, *, surveyed=False):
        with self.lock:
            if sum(mission.data["status"] in BUSY for mission in self.runs.values()) >= 3:
                raise ValueError("The mission runner is busy. Try again shortly.")
            if len(self.runs) >= 32:
                oldest = next((key for key, mission in self.runs.items()
                               if mission.data["status"] in IDLE), None)
                if oldest is not None:
                    del self.runs[oldest]
            mission_id = uuid4().hex
            mission = self.runs[mission_id] = Mission(self.root, mission_id, self.executor, surveyed=surveyed)
        self.executor.submit(mission.worker, mission.discover)
        return mission.snapshot()

    def get(self, mission_id):
        with self.lock:
            return self.runs.get(mission_id)
