"""Local, single-project state machine. Mutations are serialized by the HTTP layer."""

import json
import threading
import time
from contextlib import contextmanager
from copy import deepcopy
from datetime import date
from math import atan2, degrees, isclose
from pathlib import Path
from uuid import uuid4

from . import factory, mission_report, rooftop_map, satellite
from .energy import simulate
from .finance import calculate_finance, regional_scaling
from .models import BlenderAnalysis
from .planner import Planner


AGENTS = {
    "orchestrator": "Orchestrator", "space": "Space Scout", "capital": "Marketplace & Capital",
    "demand": "Demand Intelligence", "energy": "Energy Optimization", "qa": "Software QA",
    "maintenance": "Self-Correction & Maintenance",
    "grid": "Grid Agent", "compute": "Compute Agent",
}
FIXTURE = {"scenario": "fixture", "solar_kwh": 20, "household_kwh": 8, "flexible_kwh": 4,
           "battery_kwh": 2, "retail_price": .20, "export_price": .09, "weather": "clear",
           "export_limit_kw": 6, "regional_demand_kwh": 100, "outage_hours": [],
           "target_region": "Any", "procurement_period": "all", "max_procurement_price": .15}
DEFAULT_INVESTOR = {"investment_budget": 25000, "investor_region": "Any", "min_return_pct": 0}
ASSESSMENT_FIELDS = ("name", "date", "area_m2", "household_kwh", "annual_rent", "retail_price", "battery_kwh")


def roof_conditions(prop):
    return {**FIXTURE, "scenario": "rooftop", "solar_kwh": prop["daily_generation_kwh"],
            "solar_profile": prop["solar_profile"], "household_kwh": prop["household_kwh"],
            "battery_kwh": prop["battery_kwh"], "retail_price": prop["retail_price"],
            "flexible_kwh": 3, "export_limit_kw": 5}


class Workspace:
    def __init__(self, root, review_planner=None):
        self.root = Path(root).resolve()
        self.planner = review_planner if review_planner is not None else Planner()
        self.cache = self.root / "observations"
        self.path = self.root / "workspace.json"
        self.guard = threading.RLock()
        self.operation = threading.Lock()
        if self.path.exists():
            self.state = json.loads(self.path.read_text("utf-8"))
            self.state["agents"] = dict(AGENTS)
            if self.state["run"]["status"] == "running":
                saved = mission_report.read_report(self.root, self.state["run"].get("id"))
                if saved is not None:
                    self.state["run"] = saved["run"]
                else:
                    self.state["run"].update(status="failed", error="Application stopped during the previous run.")
            # Older workspaces retained only the most recent run. Preserve its own surviving evidence
            # before the property is refreshed or a later mission takes ownership of the workspace.
            mission_report.capture(self.root, self.state["run"], self.state["events"])
            updated = self.refresh_survey()
            if updated or "network" not in self.state:
                self.update_network({}, log=False)
            self.save()
            return
        focus = rooftop_map.FOCUS_SITE
        geometry = rooftop_map.detect(focus["city"], footprint_id=focus["footprint_id"])
        prop = self.assess_site({"city": focus["city"], "date": focus["date"]}, geometry, fetch=False)
        self.state = {"property": prop, "catalog": [], "listing": None, "listings": [], "match": None,
                      "conditions": roof_conditions(prop), "investor": dict(DEFAULT_INVESTOR),
                      "events": [], "run": {"id": None, "status": "idle"}, "agents": AGENTS,
                      "mode": "LLM available" if self.planner.routes else "Deterministic", "anomalies": [],
                      "factory": factory.initial(self.root), "analyzed": False}
        for city in satellite.SITES:
            site = prop if city == prop["city"] else satellite.assess({"city": city}, self.cache, False)
            case = roof_conditions(site)
            estimate = calculate_finance({**case, **DEFAULT_INVESTOR, "annual_rent": site["annual_rent"]}, simulate(case), site)
            self.state["catalog"].append({**site, "finance": estimate, "registered": False})
        self.recalculate()
        self.update_network({}, log=False)
        self.save()

    def save(self):
        with self.guard:
            satellite.write_json(self.path, self.state)

    def view(self):
        with self.guard:
            return deepcopy(self.state)

    def update(self, **items):
        with self.guard:
            self.state.update(items)
            self.save()

    @contextmanager
    def action(self):
        if not self.operation.acquire(blocking=False):
            raise BusyError("Another project action is running. Retry after it completes.")
        try:
            yield
        finally:
            self.operation.release()

    def event(self, agent, task, tool, inputs, output, decision, start, status="completed"):
        with self.guard:
            last = self.state["events"][-1]["id"] if self.state["events"] else 0
            entry = {"id": last + 1, "run_id": self.state["run"].get("id") if self.state["run"]["status"] == "running" else None,
                     "agent": AGENTS[agent], "task": task, "tool": tool, "input": inputs,
                     "output": output, "decision": str(decision), "timestamp": satellite.now(),
                     "status": status, "duration_ms": round((time.perf_counter() - start) * 1000, 2)}
            self.state["events"] = (self.state["events"] + [entry])[-240:]
            self.save()
            return entry

    def policy(self):
        f = self.state["factory"]
        return factory.read_policy(self.root, f["deployed_version"]) if f["deployed_version"] else dict(factory.SAFE)

    def assess_site(self, fields, geometry=None, *, fetch=True):
        if geometry is None:
            return satellite.assess(fields, self.cache, fetch=fetch)
        city = fields["city"]
        focus = rooftop_map.FOCUS_SITE
        name = (focus["name"] if geometry["id"] == focus["id"] else
                f"{satellite.SITES[city]['neighborhood']} rooftop {geometry['footprint_id']}")
        defaults = {"name": name, "area_m2": geometry["footprint_area_m2"]}
        prop = satellite.assess({**defaults, **fields}, self.cache, fetch=fetch)
        prop = {**prop, "resource_coordinates": prop["coordinates"], **geometry}
        if "roof_model" in prop:
            from .blender_analysis import fitted_estimate
            return fitted_estimate(prop)
        return prop

    def refresh_survey(self):
        """Upgrade earlier Setagaya assessments while retaining options and investment records."""
        focus = rooftop_map.FOCUS_SITE
        geometry = rooftop_map.detect(focus["city"], footprint_id=focus["footprint_id"])
        model = geometry.get("roof_model")
        if not model:
            return False
        from .blender_analysis import survey_profile_version
        def renew(record):
            if not record or record.get("id") != focus["id"]:
                return record
            if (record.get("roof_model", {}).get("revision") == model["revision"]
                    and record.get("survey_profile_version") == survey_profile_version(record)):
                return record
            fields = {key:record[key] for key in ASSESSMENT_FIELDS if key in record}
            return {**record, **self.assess_site({**fields,"city":focus["city"]},geometry,fetch=False)}
        original = self.state["property"]
        current = renew(original)
        self.state["listings"] = [renew(entry) for entry in self.state["listings"]]
        self.state["listing"] = renew(self.state["listing"])
        for index,entry in enumerate(self.state["catalog"]):
            revised = renew(entry)
            if revised is not entry:
                case = roof_conditions(revised)
                revised["finance"]=calculate_finance({**case,**self.state["investor"],"annual_rent":revised["annual_rent"]},
                                                       simulate(case), revised)
                self.state["catalog"][index]=revised
        if current is original:
            return False
        self.state["property"] = current
        conditions = dict(self.state["conditions"])
        if conditions["scenario"]=="rooftop":
            conditions["solar_profile"]=current["solar_profile"]
            if isclose(conditions["solar_kwh"],original["daily_generation_kwh"],abs_tol=.001):
                conditions["solar_kwh"]=current["daily_generation_kwh"]
        self.recalculate(conditions)
        return True

    def analysis(self, data, register=False):
        start = time.perf_counter()
        current = self.state["property"]
        city = data.get("city", current["city"])
        listing = next((x for x in self.state["listings"] if x["city"] == city), None)
        source = current if current["city"] == city else (listing or {})
        selector = {key: data[key] for key in ("footprint_id", "latitude", "longitude") if key in data}
        geometry = rooftop_map.detect(city, **selector) if selector else rooftop_map.saved_geometry(source)
        if selector and source.get("id") != geometry["id"]:
            source = listing if listing and listing["id"] == geometry["id"] else {}
        fields = {key: source[key] for key in ASSESSMENT_FIELDS if key in source}
        if current["city"] == city:
            fields.setdefault("date", current["date"])
        merged = {**fields, **data, "city": city}
        if "date" in merged and not date(2001, 1, 1) <= date.fromisoformat(str(merged["date"])) < date.today():
            raise ValueError("Select a historical NASA POWER date from 2001 onward")
        prop = self.assess_site(merged, geometry)
        listings = list(self.state["listings"])
        if register:
            listing = dict(prop, registered_at=satellite.now())
            listings = [entry for entry in listings if entry["city"] != city] + [listing]
        elif listing and any(listing.get(key) != prop.get(key) for key in ("id", *ASSESSMENT_FIELDS)):
            listing = None
        self.update(property=prop, listing=listing, listings=listings, conditions=roof_conditions(prop),
                    analyzed=True, match=None)
        self.event("space", "Assess rooftop solar resource", "nasa_power.hourly + roof_capacity", merged,
                   {key: prop[key] for key in ("source", "capacity_kw", "daily_generation_kwh", "annual_generation_kwh",
                                              "panel_count", "geometry_source")},
                   f"Use {prop['source']} regional resource with a separately assumed annual yield.", start)
        self.recalculate(log=True)
        self.update_network({}, log=True)
        catalog = self.state["catalog"]
        catalog = [({**prop, "finance": self.state["finance"], "registered": bool(listing)} if p["city"] == city else p) for p in catalog]
        self.update(catalog=catalog)

    def update_energy(self, inputs):
        current = self.state["conditions"]
        if inputs.get("scenario", current["scenario"]) != current["scenario"]:
            current = dict(FIXTURE) if inputs["scenario"] == "fixture" else roof_conditions(self.state["property"])
        new = {**current, **inputs}
        self.recalculate(new, log=True)
        shared = {k: v for k, v in inputs.items() if k in ("weather", "retail_price", "export_price", "outage_hours")}
        if shared:
            self.update_network(shared)

    def update_network(self, changes, log=True):
        from .network import simulate_network

        start = time.perf_counter()
        prop = self.state["property"]
        overrides = {**self.state.get("network_controls", {}), **changes}
        settings = {
            "city": prop["city"],
            "site_capacity_kw": prop["capacity_kw"],
            "solar_profile": prop["solar_profile"],
            "specific_yield_kwh_kw": sum(prop["irradiation"]) * .80,
            **overrides,
        }
        modeled = self.active_roof_profile()
        if modeled is not None:
            settings["selected_roof_profile"] = modeled
        network = simulate_network(settings, self.policy())
        baseline = network["baseline"]["summary"]
        optimized = network["optimized"]["summary"]
        if log:
            self.event("compute", "Schedule flexible GPU jobs", "simulate_network / deadline_scheduler",
                       {"baseline_import_kwh": baseline["grid_import"], "gpu_slots": network["inputs"]["gpu_slots"],
                        "deadline_hour": network["inputs"]["deadline_hour"], "solar_source": prop["source"]},
                       {"jobs": network["optimized"]["jobs"], "completed_gpu_hours": optimized["gpu_hours"],
                        "required_gpu_hours": optimized["required_gpu_hours"],
                        "renewable_compute_pct": optimized["gpu_renewable_pct"]},
                       network["decision"], start)
        audit_start = time.perf_counter()
        issues = []
        for row in network["optimized"]["hours"]:
            h = row["hour"]
            supply = row["generation"] + row["grid_import"] + row["discharge"] + row["unmet"]
            use = row["demand"] + row["grid_export"] + row["charge"] + row["curtailed"]
            if abs(supply - use) > 1e-4:
                issues.append(f"Hour {h}: AC energy ledger is unbalanced.")
            if row["grid_import"] > network["inputs"]["import_limit_kw"] + 1e-5:
                issues.append(f"Hour {h}: import exceeds the feeder rating.")
            if row["grid_export"] > network["inputs"]["export_limit_kw"] + 1e-5:
                issues.append(f"Hour {h}: export exceeds the feeder rating.")
            if h in network["inputs"].get("outage_hours", []) and max(row["grid_import"], row["grid_export"]) > 1e-5:
                issues.append(f"Hour {h}: grid flow during an outage.")
        violations = list(optimized["violations"]) + issues
        release = bool(optimized["feasible"] and not violations)
        network["grid_review"] = {"release_eligible": release, "violations": violations,
                                  "peak_import_kw": optimized["peak_import_kw"]}
        network["resource"] = {"source": prop["source"], "source_name": prop["source_name"],
                               "measurement_date": prop["measurement_date"],
                               "coordinates": prop.get("resource_coordinates", prop["coordinates"])}
        if "selected_roof_profile" in settings:
            network["resource"]["selected_roof"] = {"id": prop["id"], "name": prop["name"],
                                                    "basis": "Blender roof and obstruction model"}
        network["policy_version"] = self.state["factory"]["deployed_version"] or "reference-preview"
        self.update(network_controls=overrides, network=network)
        if log:
            self.event("grid", "Verify feeder flows and service", "audit_neighborhood_ledger",
                       {"hours": len(network["optimized"]["hours"]), "import_limit_kw": network["inputs"]["import_limit_kw"],
                        "export_limit_kw": network["inputs"]["export_limit_kw"]}, network["grid_review"],
                       "Dispatch fits grid constraints and job deadlines." if release else "Hold dispatch and report unmet constraints.",
                       audit_start, "completed" if release else "failed")

    def recalculate(self, conditions=None, log=False):
        start = time.perf_counter()
        prop = self.state["property"]
        conditions = dict(conditions if conditions is not None else self.state["conditions"])
        model = simulate(self.roof_dispatch_inputs(conditions), self.policy())
        b, o = model["baseline"]["summary"], model["optimized"]["summary"]
        if log:
            self.event("demand", "Measure load and flexibility", "hourly_load_profile",
                       {k: conditions[k] for k in ("scenario","household_kwh","flexible_kwh","weather")},
                       {"hourly_demand": [round(h["fixed"]+h["flexible"], 3) for h in model["baseline"]["hours"]],
                        "flexible_kwh": conditions["flexible_kwh"]}, "Pass demand windows to optimizer.", start)
            self.event("energy", "Compare dispatch strategies", "simulate + enumerate_dispatch",
                       {"baseline_curtailment_kwh": b["curtailed"], "export_limit_kw": conditions["export_limit_kw"]},
                       {"strategy": model["optimized"]["strategy"], "net_value": o["net_value"],
                        "curtailment_kwh": o["curtailed"], "feasible": o["feasible"]}, model["decision"], start)
        finance = calculate_finance({**conditions, "annual_rent": prop["annual_rent"], **self.state["investor"]}, model, prop)
        scaling = regional_scaling({**conditions, "region": prop["region"]}, model, prop["capacity_kw"])
        anomalies = []
        if not o["feasible"]:
            anomalies.append({"kind": "constraint", "detail": str(o.get("violations", "Simulation infeasible"))})
        if o["generation"] and o["curtailed"]/o["generation"] > .2:
            anomalies.append({"kind": "curtailment", "detail": "More than 20% of available energy remains curtailed after replanning."})
        if conditions["retail_price"] > 1:
            anomalies.append({"kind": "tariff", "detail": "Retail tariff exceeds the scenario monitoring threshold of $1/kWh."})
        if log:
            self.event("qa", "Monitor digital twin constraints", "audit_dispatch", {"strategy": model["optimized"]["strategy"]},
                       {"anomalies": anomalies, "violations": o.get("violations", [])},
                       "Hold infeasible dispatch." if not o["feasible"] else "Record monitored dispatch.", start)
        model["policy_version"] = self.state["factory"]["deployed_version"] or "reference-preview"
        self.update(simulation=model, finance=finance, scaling=scaling, conditions=conditions, anomalies=anomalies)
        if self.state["match"]:
            self.match({}, force_review=True)

    def finance(self, data):
        changes = {k: v for k, v in data.items() if k in ("retail_price","export_price")}
        updated_investor = {**self.state["investor"], **{k:v for k,v in data.items() if k not in changes}}
        self.update(investor=updated_investor)
        self.recalculate({**self.state["conditions"], **changes}, log=True)

    def match(self, data, force_review=False):
        start = time.perf_counter()
        prop = self.state["property"]
        investor = dict(self.state["investor"])
        for key, dest in [("budget","investment_budget"), ("region","investor_region"), ("min_return_pct","min_return_pct"), ("installation_cost","installation_cost")]:
            if key in data:
                investor[dest] = data[key]
        conditions = self.state["conditions"]
        if "export_price" in data and data["export_price"] != conditions["export_price"]:
            self.update(match=None, investor=investor)
            self.update_energy({"export_price": data["export_price"]})
            conditions = self.state["conditions"]
        finance = calculate_finance({**conditions,"annual_rent":prop["annual_rent"],**investor}, self.state["simulation"],prop)
        reasons = list(finance.get("reasons", [])) if not finance["feasible"] else []
        if not self.state["listing"]:
            reasons.append("Register the selected rooftop before committing capital.")
        if not self.state["simulation"]["optimized"]["summary"]["feasible"]:
            reasons.append("Dispatch is infeasible.")
        accept = not reasons and finance["feasible"]
        prior = self.state["match"] or {}
        same_terms = prior.get("budget") == investor["investment_budget"] and prior.get("region") == investor["investor_region"] and prior.get("npv") == finance["npv"]
        committed = accept and (data.get("commit", False) or (prior.get("committed", False) and same_terms))
        result = {"property_id":prop["id"], "decision":"accepted" if accept else "rejected", "committed": bool(committed),
                  "reason":" ".join(reasons) or "Project meets the simulated investor's cost, yield and regional criteria.",
                  "budget":investor["investment_budget"], "region":investor["investor_region"], "npv":finance["npv"],
                  "installation_cost":finance["installation_cost"], "type":"Simulated infrastructure investment"}
        self.update(investor=investor,match=result,finance=finance)
        self.event("capital", "Reevaluate investment" if force_review else "Match infrastructure capital",
                   "investor_cash_flow + constraint_check", investor, result, result["decision"], start)

    def test(self):
        start = time.perf_counter()
        state, record = factory.run_tests(self.root, self.state["factory"])
        if not record["passed"]:
            evidence = next((f for f in record["failures"] if f["test"] == "test_export_deducts_charging"), None)
            if evidence:
                state["diagnosis"] = (f"The independent export check observed {evidence['actual']} kWh; expected "
                    f"{evidence['expected']} kWh. The candidate allocated charging energy twice.")
            else:
                state["diagnosis"] = "Independent verification failed. Inspect pytest output before releasing this candidate."
        self.update(factory=state)
        self.event("qa","Execute independent policy and engine tests","pytest",{"version":record["version"]},
                   {k:record[k] for k in ("exit_code","passed_count","test_count","failures","artifact")},
                   "Eligible for release." if record["passed"] else "Block candidate deployment.",start,
                   "completed" if record["passed"] else "failed")
        return record

    def inject(self):
        start = time.perf_counter()
        candidate = factory.stage(self.root,self.state["factory"],{"subtract_battery_charge":False},"fault-injected")
        candidate.update(attempts=0, diagnosis="Deliberate fault injection awaiting independent verification.")
        self.update(factory=candidate)
        self.event("orchestrator","Stage deliberate charging-accounting fault","write_policy_candidate",{},
                   {"candidate":candidate["candidate_version"], "deployed_version":candidate["deployed_version"],
                    "preview":candidate["preview"]},"Run independent checks.",start)
        return self.test()

    def repair(self):
        current = self.state["factory"]
        report = current["tests"][-1] if current["tests"] else None
        if not report or report["version"] != current["candidate_version"]:
            report = self.test()
        while not report["passed"] and self.state["factory"]["attempts"] < 3:
            start = time.perf_counter()
            state = self.state["factory"]
            current_policy = factory.read_policy(self.root,state["candidate_version"])
            known = any(f["test"] == "test_export_deducts_charging" for f in report["failures"])
            if not known or current_policy["subtract_battery_charge"]:
                self.event("maintenance","Diagnose candidate failure","inspect_failure_report",{"report":report["id"]},
                           {"failures": report["failures"]},"No applicable repair template; deployment blocked.",start,"failed")
                return False
            fixed = factory.stage(self.root,state,factory.SAFE,"retesting")
            fixed["attempts"] = state["attempts"] + 1
            self.update(factory=fixed)
            self.event("maintenance","Repair charging allocation","apply_validated_policy_template",
                       {"version":state["candidate_version"],"failure":report["failures"][0]},
                       {"version":fixed["candidate_version"],"diff":fixed["diff"]},"Rerun independent checks.",start)
            report = self.test()
        if not report["passed"]:
            return False
        start = time.perf_counter()
        updated = dict(self.state["factory"])
        candidate = factory.read_policy(self.root, updated["candidate_version"])
        preview = simulate(self.roof_dispatch_inputs(self.state["conditions"]),candidate)
        from .network import simulate_network
        regional_preview = simulate_network(self.state["network"]["inputs"], candidate)["optimized"]["summary"]
        if (not preview["optimized"]["summary"]["feasible"] or not regional_preview["feasible"]
                or not self.state["network"]["grid_review"]["release_eligible"]):
            updated["status"] = "blocked"
            self.update(factory=updated)
            self.event("qa","Check live scenario release gate","evaluate_candidate",{"version":updated["candidate_version"]},
                       {"violations": list(dict.fromkeys(preview["optimized"]["summary"].get("violations",[])
                                       + regional_preview["violations"] + self.state["network"]["grid_review"]["violations"]))},
                       "Hold release for infeasible scenario.",start,"failed")
            return False
        updated.update(status="deployed",deployed_version=updated["candidate_version"],last_verified=report["timestamp"])
        self.update(factory=updated)
        self.recalculate(log=True)
        self.update_network({}, log=True)
        self.event("maintenance","Deploy verified energy policy","promote_policy",{"test_run":report["id"]},
                   {"version":updated["deployed_version"],"preview":updated["preview"]},"Activate policy in the digital twin.",start)
        return True

    @staticmethod
    def roof_study_site(prop):
        return {key: prop[key] for key in ("id", "date", "area_m2", "capacity_kw", "irradiation")}

    def active_roof_profile(self):
        study = self.state.get("active_roof_study")
        if study and study["site"] == self.roof_study_site(self.state["property"]):
            return study["hourly_kwh"]
        return None

    def roof_dispatch_inputs(self, conditions):
        modeled = self.active_roof_profile()
        if modeled is None or conditions["scenario"] != "rooftop":
            return conditions
        return {**conditions, "solar_profile": modeled, "solar_kwh": sum(modeled)}

    def review_rooftop_physics(self, prop, *, infer_orientation=False):
        from .blender_analysis import BlenderAnalysisError, analyze_mission_rooftop

        start = time.perf_counter()
        settings = BlenderAnalysis()
        orientation = "Default panel azimuth"
        outline = prop.get("outline_xy_m")
        if infer_orientation and outline:
            edges = [(end[0] - start[0], end[1] - start[1])
                     for start, end in zip(outline, outline[1:] + outline[:1])]
            east, north = max(edges, key=lambda direction: direction[0] ** 2 + direction[1] ** 2)
            settings = BlenderAnalysis(azimuth_deg=(degrees(atan2(east, north)) + 90) % 180)
            orientation = "Roof axis inferred from the longest footprint edge"
        site = {key: prop[key] for key in ("city", "date", "coordinates", "area_m2", "capacity_kw")}
        request = {**site, **settings.model_dump(), "footprint_id": prop.get("footprint_id"),
                   "geometry_source": prop["geometry_source"]}
        def waiting():
            self.update(run={**self.state["run"], "progress": "Waiting for the active rooftop trace to finish."})

        try:
            report = analyze_mission_rooftop(prop, settings, self.root, waiting)
        except BlenderAnalysisError as error:
            self.event("space", "Calculate rooftop solar physics", "blender_rooftop_physics", request,
                       {"error": str(error)}, "The requested Blender calculation failed.", start, "failed")
            raise
        finally:
            if "progress" in self.state["run"]:
                self.update(run={key: value for key, value in self.state["run"].items() if key != "progress"})
        report.setdefault("orientation_basis", orientation)
        physics = self.event("space", "Calculate rooftop solar physics", "blender_rooftop_physics", request, report,
                             "Pass the modeled 24-hour generation profile to Energy Optimization.", start)

        start = time.perf_counter()
        control = roof_conditions(prop)
        if self.state["conditions"]["scenario"] == "rooftop":
            control.update(self.state["conditions"])
        # The regional and modeled profiles already include the historical all-sky resource.
        control["weather"] = "clear"
        profiles = {"regional": prop.get("regional_solar_profile", prop["solar_profile"]),
                    "modeled": [row["modeled_kwh"] for row in report["hours"]]}
        policy = self.policy()
        inputs = {"physics_event_id": physics["id"], "city": prop["city"], "date": prop["date"],
                  "dispatch_controls": {key: value for key, value in control.items()
                                        if key not in ("solar_profile", "solar_kwh")}}
        try:
            simulations = {name: simulate({**control, "solar_profile": profile, "solar_kwh": sum(profile)}, policy)
                           for name, profile in profiles.items()}
        except ValueError as error:
            self.event("energy", "Compare rooftop dispatch scenarios", "simulate_rooftop_physics_dispatch", inputs,
                       {"error": str(error)}, "The rooftop dispatch comparison could not be calculated.", start, "failed")
            raise
        metrics = ("generation", "direct", "battery_to_house", "solar_to_grid", "battery_to_grid", "battery_loss",
                   "grid_import", "grid_export", "curtailed",
                   "unmet", "cost", "feasible", "violations")
        comparison = {name: {"strategy": model["optimized"]["strategy"],
                             **{key: model["optimized"]["summary"][key] for key in metrics}}
                      for name, model in simulations.items()}
        dispatch = self.event("energy", "Compare rooftop dispatch scenarios", "simulate_rooftop_physics_dispatch",
                              inputs, comparison, "Compare both profiles under identical rooftop controls.", start)

        start = time.perf_counter()
        issues = []
        if ((report["city"], report["date"], report["area_m2"], report.get("footprint_id"))
                != (prop["city"], prop["date"], prop["area_m2"], prop.get("footprint_id"))):
            issues.append("The physics report does not match the selected site and date.")
        if [row["hour"] for row in report["hours"]] != list(range(24)):
            issues.append("The physics report does not contain 24 ordered hourly intervals.")
        if not isclose(sum(profiles["modeled"]), report["modeled_kwh"], abs_tol=0.001):
            issues.append("The reported daily modeled energy differs from the sum of the hourly profile.")
        for name, profile in profiles.items():
            for strategy in ("baseline", "optimized"):
                generation = [row["generation"] for row in simulations[name][strategy]["hours"]]
                if len(generation) != len(profile) or not all(
                    isclose(actual, expected, abs_tol=1e-6) for actual, expected in zip(generation, profile)
                ):
                    issues.append(f"The {name} {strategy} dispatch changed the hourly generation profile.")
            if not comparison[name]["feasible"]:
                issues.append(f"The {name} rooftop dispatch does not satisfy its operating constraints.")
        self.event("qa", "Verify rooftop physics and dispatch", "audit_rooftop_physics_dispatch",
                   {"physics_event_id": physics["id"], "dispatch_event_id": dispatch["id"]},
                   {"passed": not issues, "issues": issues},
                   "Rooftop dispatch review failed verification." if issues else "Verified both profiles and dispatch constraints.",
                   start, "failed" if issues else "completed")
        if issues:
            raise ValueError(" ".join(issues))
        return profiles["modeled"]

    def mission_phase(self, phase):
        self.update(run={**self.state["run"], "phase": phase})

    def assess_compute_resilience(self):
        """Evaluate reduced solar availability while holding work and feeder limits constant."""
        from .network import simulate_network

        start = time.perf_counter()
        network = self.state["network"]
        controls = network["inputs"]
        reduced = simulate_network({**controls, "solar_scale": controls["solar_scale"] * .75}, self.policy())
        fields = ("generation", "gpu_hours", "required_gpu_hours", "unserved_gpu_hours",
                  "gpu_renewable_pct", "peak_import_kw", "cost", "feasible")
        cases = []
        scenarios = [("Site estimate", network), ("25% less solar", reduced)]
        if "selected_roof_profile" in controls:
            regional = {name: value for name, value in controls.items() if name != "selected_roof_profile"}
            scenarios = [("Regional profile", simulate_network(regional, self.policy())),
                         ("Mapped roof model", network), ("25% less solar", reduced)]
        for label, result in scenarios:
            plan = result["optimized"]
            cases.append({"label": label, "scheduling": plan["strategy"], "storage": plan["battery_strategy"],
                          "policies_compared": result["evaluated_policies"],
                          "selected_roof_kwh": result["rooftops"][0]["estimated_generation_kwh"],
                          **{key: plan["summary"][key] for key in fields}})
        decision = ("All scenarios met the workload and feeder constraints." if all(case["feasible"] for case in cases)
                    else "At least one scenario missed a workload or feeder constraint. Review the shortfall before relying on the schedule.")
        self.event("compute", "Stress-test GPU scheduling", "compare_compute_scenarios",
                   {"solar_reduction_pct": 25, "deadline_hour": controls["deadline_hour"],
                    "import_limit_kw": controls["import_limit_kw"], "export_limit_kw": controls["export_limit_kw"]},
                   {"cases": cases}, decision, start)

    def workflow(self, objective, planning="auto", rooftop_physics=False, mission=False, demonstrate_repair=False):
        prop = self.state["property"]
        assessed_now = not self.state["analyzed"]
        if assessed_now:
            fields = {key: prop[key] for key in ("city", *ASSESSMENT_FIELDS)}
            prop = self.assess_site(fields, rooftop_map.saved_geometry(prop))
            self.update(property=prop, analyzed=True)
        if mission and (assessed_now or self.state["conditions"]["scenario"] == "fixture"):
            current = self.state["conditions"]
            conditions = roof_conditions(prop) if current["scenario"] == "fixture" else {
                **current, "solar_profile": prop["solar_profile"], "solar_kwh": prop["daily_generation_kwh"],
            }
            self.recalculate(conditions)
            self.update_network({}, log=False)
        start = time.perf_counter()
        req = factory.requirements(self.root,self.state["conditions"],objective,self.state["network"]["inputs"])
        updated = dict(self.state["factory"], requirements=req["requirements"])
        self.update(factory=updated)
        self.event("orchestrator","Compile engineering requirements","write_requirements",{"objective":objective},
                   req,"Assess regional resource and dispatch.",start)
        start = time.perf_counter()
        self.event("space","Inspect site and solar resource","regional_resource_assessment",
                   {"coordinates":prop["coordinates"], "footprint_id": prop.get("footprint_id")},
                   {"source":prop["source"],"measurement_date":prop["measurement_date"],"capacity_kw":prop["capacity_kw"],
                    "geometry_source":prop.get("geometry_source"),
                    "resource_coordinates":prop.get("resource_coordinates", prop["coordinates"])},
                   "Pass assessed roof capacity to capital review.",start)
        if mission:
            self.update(run={**self.state["run"], "site": {
                **self.state["run"]["site"], "source": prop["source"],
                "measurement_date": prop["measurement_date"], "capacity_kw": prop["capacity_kw"],
                "geometry_source": prop.get("geometry_source"),
            }})
        if rooftop_physics:
            hourly_kwh = self.review_rooftop_physics(prop, infer_orientation=mission)
            if mission and prop.get("footprint_id") is not None:
                self.update(active_roof_study={"site": self.roof_study_site(prop), "hourly_kwh": hourly_kwh})
                self.recalculate()
                self.update_network({}, log=False)
        elif mission and self.state.get("active_roof_study"):
            self.update(active_roof_study=None)
            self.recalculate()
            self.update_network({}, log=False)
        if mission:
            self.mission_phase("compute")
        self.match({})
        start = time.perf_counter()
        b = self.state["simulation"]["baseline"]["summary"]
        evidence = {"curtailed": b["curtailed"], "net_value": b["net_value"], "match": self.state["match"]["decision"],
                    "regional_feasible": self.state["network"]["grid_review"]["release_eligible"],
                    "renewable_gpu_pct": self.state["network"]["optimized"]["summary"]["gpu_renewable_pct"]}
        route = self.planner.choose_review(objective, evidence, planning)
        self.update(mode=route["mode"])
        self.event("orchestrator","Select next engineering review","choose_review",{"planning": planning, **evidence},
                   route,route["reason"],start)
        if route["tool"] == "evaluate_capital":
            self.match({},force_review=True)
        elif route["tool"] == "evaluate_flexibility":
            start = time.perf_counter()
            demand = self.state["conditions"]["flexible_kwh"]
            self.event("demand","Resolve surplus allocation","evaluate_flexibility",{"baseline_curtailment":b["curtailed"],"flexible_load":demand},
                       {"maximum_shiftable_kwh": min(demand,b["curtailed"])},"Compare household load shifting against export.",start)
        else:
            self.update_network({}, log=True)
        self.recalculate(log=True)
        if route["tool"] not in ("evaluate_feeder", "schedule_compute"):
            self.update_network({}, log=True)
        if mission:
            self.assess_compute_resilience()
            self.mission_phase("verify")
        if demonstrate_repair:
            self.inject()  # Stages the candidate and runs its independent checks; repair consumes that exact report.
        else:
            self.test()
        return self.repair()

    def start(self, objective, planning="auto", rooftop_physics=False, *, mission=False, site_id=None, demonstrate_repair=False):
        if demonstrate_repair and not mission:
            raise ValueError("A repair demonstration requires a site mission.")
        if not self.operation.acquire(blocking=False):
            raise BusyError("Another project action is already running.")
        try:
            site = self.state["property"]
            if site_id is not None and site_id != site["id"]:
                raise BusyError("The selected rooftop changed. Review the new site before starting a run.")
            run = {"id":uuid4().hex, "status":"running","started_at":satellite.now(),"objective":objective,
                   "planning":planning, "rooftop_physics": rooftop_physics}
            if mission:
                run.update(mission=True, phase="site", demonstrate_repair=demonstrate_repair, site={
                    key: site.get(key) for key in ("id", "city", "name", "coordinates", "footprint_id")
                })
            self.update(run=run)
        except Exception:
            self.operation.release()
            raise

        def execute():
            try:
                verified = self.workflow(objective, planning, rooftop_physics, mission, demonstrate_repair)
                outcome = {"status": "completed" if verified else "failed",
                           "decision": "Policy deployed." if verified else "Verification or dispatch gate blocked release."}
            except Exception as error:
                outcome = {"status": "failed", "error": str(error)[:500]}
            try:
                with self.guard:
                    terminal = {**self.state["run"], **outcome, "finished_at": satellite.now()}
                    try:
                        mission_report.capture(self.root, terminal, self.state["events"], self.state["property"])
                    finally:
                        self.update(run=terminal)
            finally:
                self.operation.release()
        threading.Thread(target=execute, name="helios-orchestrator", daemon=True).start()
        return {"run":run}


class BusyError(RuntimeError):
    pass
