"""Immutable, workspace-local analysis of completed site missions."""

import json
import re
from copy import deepcopy
from math import isclose, isfinite
from pathlib import Path

from .satellite import write_json


RUN_ID = re.compile(r"[a-f0-9]{32}")


def report_path(root, run_id):
    if isinstance(run_id, str) and RUN_ID.fullmatch(run_id):
        return Path(root) / "mission-reports" / (run_id + ".json")
    return None


def read_report(root, run_id):
    path = report_path(root, run_id)
    if path and path.is_file():
        return json.loads(path.read_text("utf-8"))
    return None


def included(record, *keys):
    return {key: record[key] for key in keys if record.get(key) is not None}


def checked_rooftop(events, site):
    """Require the exact event links written by the rooftop physics and energy audit."""
    by_id = {event["id"]: event for event in events}
    for audit in reversed(events):
        if audit["tool"] != "audit_rooftop_physics_dispatch" or audit["status"] != "completed":
            continue
        links = audit["input"]
        physics = by_id.get(links.get("physics_event_id"), {})
        dispatch = by_id.get(links.get("dispatch_event_id"), {})
        if not (
            audit["output"].get("passed") is True
            and physics.get("tool") == "blender_rooftop_physics" and physics.get("status") == "completed"
            and dispatch.get("tool") == "simulate_rooftop_physics_dispatch" and dispatch.get("status") == "completed"
            and dispatch["input"].get("physics_event_id") == physics["id"]
        ):
            continue
        request, result = physics["input"], physics["output"]
        if (
            request.get("coordinates") != site.get("coordinates")
            or request.get("city") != site.get("city")
            or request.get("footprint_id") != site.get("footprint_id")
            or result.get("footprint_id") != site.get("footprint_id")
            or result.get("date") != request.get("date")
            or (site.get("measurement_date") is not None and result.get("date") != site["measurement_date"])
            or result.get("city") != site.get("city")
        ):
            continue
        return physics, dispatch, audit
    return None, None, None


def investment_fractions(dispatch, trace):
    """Credit the site's measured model outputs that could be attributed to PV alone."""
    if not dispatch:
        return None, None
    modeled = dispatch["output"].get("modeled", {})
    controls = dispatch["input"].get("dispatch_controls", {})
    if controls.get("scenario") != "rooftop" or not modeled.get("feasible"):
        return None, None
    values = [modeled.get(k) for k in ("generation", "direct")]
    if not all(isinstance(value, (float, int)) and isfinite(value) and value >= 0 for value in values):
        return None, None
    generation, direct = values
    if generation <= 0 or direct > generation + 1e-6:
        return None, None
    exported = modeled.get("solar_to_grid")
    if exported is None and trace:
        # Older evidence only logged total grid export. Recover direct PV export when the original
        # hourly inputs reproduce every recorded energy total and the original dispatch strategy.
        from .energy import simulate
        profile = [row.get("modeled_kwh") for row in trace.get("hours", [])]
        if len(profile) == 24 and all(isinstance(n, (float, int)) and isfinite(n) for n in profile):
            try:
                replay = simulate({**controls, "solar_profile": profile, "solar_kwh": sum(profile)})["optimized"]
            except (ValueError, TypeError):
                # Older control formats may no longer be reproducible. The recorded direct use is still valid.
                return min(1.0, direct / generation), None
            totals = ("generation", "direct", "battery_to_house", "grid_import", "grid_export", "curtailed", "unmet", "cost")
            if replay["strategy"] == modeled.get("strategy") and all(
                isinstance(modeled.get(key), (float, int)) and isclose(replay["summary"][key], modeled[key], abs_tol=1e-6)
                for key in totals
            ):
                exported = replay["summary"]["solar_to_grid"]
    if not isinstance(exported, (float, int)) or not 0 <= exported <= generation - direct + 1e-6:
        return min(1.0, direct / generation), None
    surplus = generation - direct
    return min(1.0, direct / generation), min(1.0, exported / surplus) if surplus > 1e-6 else 0.0


def scenario(report, overrides=None):
    """Calculate only from a report's frozen input; the stored baseline remains immutable."""
    from .solar_investment import project_solar_investment
    basis = report["investment_basis"]
    if "investment" in report:
        basis = {**basis, "baseline_assumptions": report["investment"].get("assumptions", {})}
    return {**report, "investment": project_solar_investment(basis, overrides)}


def assemble(run, events, prop=None):
    """A property is supplied only inside the original terminal worker's exclusive operation."""
    if not run.get("mission") or not run.get("finished_at") or run.get("status") not in {"completed", "failed"}:
        return None
    site = dict(run.get("site") or {})
    if not site.get("id") or not site.get("coordinates"):
        return None
    rows = [e for e in events if e.get("run_id") == run["id"]]
    if not rows:
        return None
    if prop is not None and (site["id"], site["coordinates"]) != (prop.get("id"), prop.get("coordinates")):
        raise ValueError("Terminal property does not match the mission site")
    archived = prop is None
    if archived:
        # A matching site in today's workspace is insufficient. Only this run's own task receipts
        # can populate old reports, and a truncated or unbound ledger cannot prove an old mission.
        resource = next((e for e in rows if e["tool"] == "regional_resource_assessment"), None)
        if not resource or resource["input"].get("coordinates") != site["coordinates"]:
            return None
        if resource["input"].get("footprint_id") != site.get("footprint_id"):
            return None
        if run["status"] == "completed" and not any(e["tool"] == "promote_policy" for e in rows):
            return None
    prop = prop or {}
    site.update(included(prop, "country", "neighborhood", "footprint_area_m2", "area_m2", "usable_area_m2",
                         "panel_count", "capacity_kw", "geometry_source", "resource_coordinates"))
    model = prop.get("roof_model") or {}
    site.update(included(model, "building_id", "height_m", "surveyed_ridge_height_m", "roof_area_m2", "panel_area_m2",
                         "module_kw", "setback_m", "geometry_basis", "surveyed_roof", "revision"))
    if model.get("source"):
        site["geometry_sources"] = model["source"]
    if model.get("roof_fit"):
        site["roof_fit"] = included(model["roof_fit"], "roof_returns", "validation_returns", "facet_count",
                                   "median_vertical_residual_m", "p95_vertical_residual_m", "source", "url")
    physics, dispatch, audit = checked_rooftop(rows, site)
    trace = physics["output"] if physics else None
    if trace:
        site.update(included(trace, "building_id", "footprint_area_m2", "area_m2", "capacity_kw"))
        if "panel_count" not in site and all(isinstance(trace.get(k), int) for k in ("modeled_primary_panels", "modeled_opposite_panels")):
            site["panel_count"] = trace["modeled_primary_panels"] + trace["modeled_opposite_panels"]
    annual = prop.get("annual_generation_kwh")
    regional_daily = (trace or {}).get("regional_kwh")
    if regional_daily is None and prop.get("regional_solar_profile"):
        regional_daily = round(sum(prop["regional_solar_profile"]), 5)
    solar = {"annual_estimate_kwh": annual, "annual_source": prop.get("annual_basis"),
             "annual_yield_kwh_kwp": prop.get("annual_yield_kwh_kwp"),
             "capacity_kw": site.get("capacity_kw"), "panel_count": site.get("panel_count"),
             "area_m2": site.get("area_m2"), "regional_daily_kwh": regional_daily,
             "site_daily_estimate_kwh": prop.get("daily_generation_kwh"), "blender": trace,
             "source_name": prop.get("source_name"), "source_url": prop.get("request_url"),
             "model_basis": prop.get("model_basis"), "measurement_date": site.get("measurement_date")}
    def last(tool):
        return next((e["output"] for e in reversed(rows) if e["tool"] == tool), None)
    tests = [e for e in rows if e["tool"] == "pytest"]
    case = {"physical": dispatch["output"] if dispatch else None, "audit": audit["output"] if audit else None,
            "controls": dispatch["input"].get("dispatch_controls") if dispatch else None,
            "physics_event_id": physics["id"] if physics else None, "dispatch_event_id": dispatch["id"] if dispatch else None,
            "audit_event_id": audit["id"] if audit else None}
    compute = {"scenarios": last("compare_compute_scenarios"), "schedule": last("simulate_network / deadline_scheduler"),
               "grid": last("audit_neighborhood_ledger"), "planner": last("choose_review")}
    deployment = last("promote_policy")
    verification = {"failed_tests": [e["output"] for e in tests if e["output"].get("exit_code") != 0],
                    "passed_tests": [e["output"] for e in tests if e["output"].get("exit_code") == 0],
                    "repair": last("apply_validated_policy_template"), "deployment": deployment,
                    "deployed_version": (deployment or {}).get("version")}
    fraction, exportable = investment_fractions(dispatch, trace)
    basis = {"site_id": site["id"], "city": site.get("city"), "country": site.get("country"),
             "country_code": "JP" if site.get("city") == "Tokyo" else None,
             "capacity_kw": solar["capacity_kw"], "annual_generation_kwh": annual,
             "annual_generation_basis": solar["annual_source"], "self_consumption_fraction": fraction,
             "exportable_surplus_fraction": exportable,
             "export_basis": (
                 "Direct PV export from the selected-roof dispatch divided by generation remaining after direct local use. "
                 "The annual scenario leaves the remaining modeled energy unmonetized."
                 if exportable is not None else None),
             "self_consumption_basis": (
                 f"Selected rooftop, verified {site.get('measurement_date') or 'study-day'} dispatch. "
                 "The annual scenario applies this day's direct solar supply to local loads as a fraction of generation. "
                 "PV-only savings exclude simulated battery discharge."
                 if fraction is not None else None)}
    report = {"schema_version": 1, "run": run, "site": site, "solar": solar, "dispatch": case,
              "compute": compute, "verification": verification, "events": rows, "investment_basis": basis,
              "capture": "archived_run_events" if archived else "mission_completion"}
    return deepcopy(scenario(report))


def capture(root, run, events, prop=None):
    path = report_path(root, run.get("id"))
    if not path or path.is_file():
        return
    report = assemble(run, events, prop)
    if report is not None:
        write_json(path, report)


def history(root):
    reports = []
    for path in (Path(root) / "mission-reports").glob("*.json"):
        row = read_report(root, path.stem)
        if row is None:
            continue
        site, run = row["site"], row["run"]
        reports.append({"run_id": run["id"], "site_id": site["id"], "site_name": site.get("name"),
                        "completed_at": run["finished_at"], "status": run["status"]})
    return sorted(reports, key=lambda row: (row["completed_at"], row["run_id"]), reverse=True)
