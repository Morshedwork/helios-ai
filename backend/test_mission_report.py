"""Site reports retain the exact completed run, including across site and workspace changes."""

import json
import time
from copy import deepcopy

import pytest

from . import blender_analysis, mission_report
from .models import Objective
from .test_api import api, mutate, trace_fixture


def test_completed_report_preserves_site_and_recalculates_only_the_scenario(api, monkeypatch, tmp_path):
    monkeypatch.setattr(blender_analysis, "trace_roof", trace_fixture)
    prop = api.get("/api/state").json()["property"]
    assert api.get("/api/agents/reports").json()["reports"] == []
    assert Objective().demonstrate_repair is False
    assert api.post("/api/agents/run", json={"demonstrate_repair": True}).status_code == 422
    baseline = api.post("/api/factory/repair", json={}, timeout=180)
    assert baseline.status_code == 200
    prior = baseline.json()["factory"]["deployed_version"]
    assert prior
    run = mutate(api, "/api/agents/run", {"mission": True, "site_id": prop["id"],
                                         "demonstrate_repair": True, "planning": "deterministic", "rooftop_physics": True})["run"]
    route = f"/api/agents/runs/{run['id']}/report"
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        receipt = api.get(route)
        if receipt.status_code == 200:
            break
        assert receipt.status_code == 409, receipt.text
        time.sleep(.1)
    assert receipt.status_code == 200
    report = receipt.json()
    assert report["capture"] == "mission_completion"
    assert report["run"]["status"] == "completed" and report["run"]["finished_at"]
    assert report["run"]["demonstrate_repair"] is True
    assert report["site"]["building_id"] == prop["roof_model"]["building_id"]
    assert report["site"]["roof_fit"]["facet_count"] == 4
    assert report["solar"]["annual_estimate_kwh"] == prop["annual_generation_kwh"]
    assert report["solar"]["panel_count"] == 13
    assert len(report["solar"]["blender"]["hours"]) == 24 and report["dispatch"]["audit"]["passed"]
    assert report["verification"]["failed_tests"][0]["failures"][0]["expected"] == 8
    assert report["verification"]["passed_tests"][-1]["exit_code"] == 0 and report["verification"]["repair"]["diff"]
    tools = [e["tool"] for e in report["events"]]
    staged = next(e for e in report["events"] if e["tool"] == "write_policy_candidate")
    assert staged["output"]["deployed_version"] == prior and staged["output"]["candidate"] != prior
    assert tools.index("compare_compute_scenarios") < tools.index("write_policy_candidate")
    assert [e["tool"] for e in report["events"] if e["tool"] in {
        "write_policy_candidate", "pytest", "apply_validated_policy_template", "promote_policy",
    }] == ["write_policy_candidate", "pytest", "apply_validated_policy_template", "pytest", "promote_policy"]
    assert report["verification"]["deployed_version"] not in {prior, staged["output"]["candidate"]}
    assert report["compute"]["schedule"]["completed_gpu_hours"] and report["verification"]["deployed_version"]
    detail = report["dispatch"]["physical"]["modeled"]
    assert report["investment_basis"]["self_consumption_fraction"] == pytest.approx(detail["direct"] / detail["generation"])
    assert report["investment_basis"]["exportable_surplus_fraction"] == pytest.approx(
        detail["solar_to_grid"] / (detail["generation"] - detail["direct"]))
    assert {e["run_id"] for e in report["events"]} == {run["id"]}
    mutate(api, "/api/property/analyze", {"city": "Manila"})
    scenario = mutate(api, route + "/scenario", {"capex_jpy_per_kw": 500000})
    assert scenario["investment"]["capex_jpy"] == 5.2 * 500000
    assert scenario["investment"]["capex_jpy"] != report["investment"]["capex_jpy"]
    assert api.post(route + "/scenario", json={"random_field": 1}).status_code == 422
    assert api.get(route).json() == report
    assert api.get("/api/agents/reports").json()["reports"][0]["site_id"] == prop["id"]
    assert json.loads(mission_report.report_path(tmp_path, run["id"]).read_text("utf-8")) == report
    mutate(api, "/api/session/demo")
    assert api.get(route).status_code == 404 and api.get("/api/agents/reports").json()["reports"] == []


def test_archived_reports_require_site_bound_evidence_and_never_use_neighborhood_totals():
    run = {"id": "a" * 32, "mission": True, "status": "completed", "finished_at": "2026-12-05T09:00:00Z",
           "site": {"id": "house", "name": "Tokyo house", "city": "Tokyo", "coordinates": [35.6, 139.6],
                    "footprint_id": 2364, "capacity_kw": 5.2}}
    events = [
        {"id": 4, "run_id": run["id"], "tool": "regional_resource_assessment", "status": "completed",
         "input": {"coordinates": [35.6, 139.6], "footprint_id": 2364}, "output": {}},
        {"id": 5, "run_id": run["id"], "tool": "compare_compute_scenarios", "status": "completed",
         "input": {}, "output": {"cases": [{"generation": 400, "selected_roof_kwh": 24}]}},
        {"id": 6, "run_id": run["id"], "tool": "promote_policy", "status": "completed",
         "input": {}, "output": {"version": "policy-0002"}},
    ]
    receipt = mission_report.assemble(run, events)
    assert receipt["capture"] == "archived_run_events"
    assert receipt["solar"]["annual_estimate_kwh"] is None
    assert receipt["investment_basis"]["self_consumption_fraction"] is None
    assert receipt["solar"]["blender"] is None and receipt["dispatch"]["physical"] is None
    assert receipt["run"]["site"] == run["site"]
    changed = deepcopy(events)
    changed[0]["input"]["footprint_id"] = 5
    assert mission_report.assemble(run, changed) is None
    changed[0]["run_id"] = "b" * 32
    assert mission_report.assemble(run, changed) is None

    blocked = {**run, "status": "failed", "decision": "The feeder capacity blocks release."}
    failure = {**events[-1], "tool": "evaluate_candidate", "status": "failed",
               "output": {"violations": ["Feeder import limit exceeded"]}}
    failed = mission_report.assemble(blocked, [*events[:-1], failure])
    assert failed["run"]["status"] == "failed"
    assert failed["verification"]["deployed_version"] is None
    assert failed["events"][-1]["output"]["violations"] == ["Feeder import limit exceeded"]
