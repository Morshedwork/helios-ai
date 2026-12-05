"""Check optional Blender behavior over HTTP, including a real worker when installed."""

import time

import pytest

from . import blender_analysis
from .test_api import api


def test_missing_blender_leaves_main_workflows_available(api, monkeypatch, tmp_path):
    monkeypatch.setenv("HELIOS_BLENDER_EXE", str(tmp_path / "missing-blender.exe"))
    response = api.post("/api/property/blender-analysis", json={"tilt_deg": 22})
    assert response.status_code == 503
    assert "Blender" in response.json()["detail"]
    assert api.get("/api/health").json()["status"] == "ok"
    assert api.get("/api/state").json()["network"]["grid_review"]["release_eligible"]
    invalid = api.post("/api/property/blender-analysis", json={"tilt_deg": 70})
    assert invalid.status_code == 422


def test_blender_report_chart_cache_and_agent_handoff(api, monkeypatch):
    try:
        blender_analysis.blender_executable()
    except blender_analysis.BlenderAnalysisError as unavailable:
        if unavailable.status_code == 503:
            pytest.skip("Local Blender executable is unavailable")
        raise
    endpoint = "/api/property/blender-analysis"
    response = api.post(endpoint, json={})
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["engine"] == "Blender" and report["samples_per_face"] > 0
    assert [row["hour"] for row in report["hours"]] == list(range(24))
    for key in ("regional_kwh", "unshaded_kwh", "modeled_kwh"):
        assert report[key] == pytest.approx(sum(row[key] for row in report["hours"]), abs=.0001)
    assert 0 < report["modeled_kwh"] <= report["unshaded_kwh"] + 1e-5
    with monkeypatch.context() as changed:
        def unexpected_worker(*args, **kwargs):
            pytest.fail("A repeated chart request launched Blender again")
        changed.setattr(blender_analysis.subprocess, "run", unexpected_worker)
        assert api.post(endpoint, json={}).json() == report

    changed = api.post(endpoint, json={"nearby_obstructions": False}).json()
    assert changed["obstruction_count"] == 0
    assert changed["modeled_kwh"] >= report["modeled_kwh"] - 1e-5
    response = api.post("/api/agents/run", json={"planning": "deterministic", "rooftop_physics": True})
    assert response.status_code == 200, response.text
    run = response.json()["run"]
    end = time.monotonic() + 90
    while time.monotonic() < end:
        events = api.get("/api/agents/events").json()
        if events["run"]["status"] != "running":
            break
        time.sleep(.15)
    assert events["run"]["status"] == "completed", events["run"]
    outputs = {event["tool"]: event["output"] for event in events["events"] if event["run_id"] == run["id"]}
    assert outputs["blender_rooftop_physics"]["modeled_kwh"] == pytest.approx(report["modeled_kwh"])
    assert outputs["simulate_rooftop_physics_dispatch"]["modeled"]["generation"] == pytest.approx(report["modeled_kwh"])
    assert outputs["audit_rooftop_physics_dispatch"]["passed"] is True
