"""End-to-end HTTP checks against Uvicorn, using isolated on-disk workspaces."""

import json
import socket
import threading
import time

import httpx
import pytest
import uvicorn

from . import blender_analysis, rooftop_map, satellite
from .main import create_app


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("HELIOS_LLM_ROUTES", "[]")
    app = create_app(tmp_path)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        worker = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        worker.start()
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=65, trust_env=False) as client:
                startup_deadline = time.monotonic() + 45
                while not server.started and time.monotonic() < startup_deadline:
                    if not worker.is_alive():
                        pytest.fail("Uvicorn exited during startup")
                    time.sleep(.05)
                assert server.started, "Uvicorn did not finish startup"
                yield client
        finally:
            server.should_exit = True
            worker.join(timeout=10)


def mutate(api, route, payload=None):
    response = api.post(route, json=payload or {})
    assert response.status_code == 200, response.text[:500]
    return response.json()


def test_aerial_identification_requires_a_point_inside_the_roof(api):
    route = "/api/map/identify-roof"
    center = {"city": "Tokyo", "latitude": 35.6455282685, "longitude": 139.6539613619}
    hit = api.get(route, params=center)
    assert hit.status_code == 200, hit.text
    model = hit.json()
    assert model["site_id"] == "tokyo-footprint-2364"
    assert model["match_method"] == "point-in-polygon"
    assert model["roof_facets"] == 4 and model["roof_returns"] > 2000
    assert model["footprint_iou"] > .99
    # Just east of the roof boundary, still within the ordinary nearest-roof search radius.
    outside = {**center, "longitude": 139.654028}
    assert api.get(route, params=outside).status_code == 404


@pytest.mark.parametrize("city", ["Manila", "Tokyo"])
def test_real_archived_solar_observations(tmp_path, city):
    roof = satellite.assess({"city": city}, tmp_path, fetch=False)
    assert roof["source"] == "cached"
    assert roof["time_standard"] == "LST"
    assert roof["units"] == {"ALLSKY_SFC_SW_DWN": "Wh/m^2", "T2M": "C"}
    assert len(roof["solar_profile"]) == 24
    archive = json.loads((satellite.ARCHIVE / f"{city}-2024-06-15.json").read_text("utf-8-sig"))
    values = archive["payload"]["properties"]["parameter"]["ALLSKY_SFC_SW_DWN"]
    assert roof["retrieved_at"] == archive["retrieved_at"]
    assert roof["solar_profile"][12] == pytest.approx(values["2024061512"] / 1000 * roof["capacity_kw"] * .8, abs=1e-5)


def test_failed_solar_retrieval_is_labeled(tmp_path, monkeypatch):
    def offline(request, timeout):
        raise TimeoutError("offline test")
    monkeypatch.setattr(satellite, "urlopen", offline)
    roof = satellite.assess({"date": "2024-07-10"}, tmp_path)
    assert roof["source"] == "synthetic"
    assert roof["retrieved_at"] is None
    assert "offline test" in roof["fallback_reason"]


def trace_fixture(parameters, _runtime):
    visibility = 0.5 if parameters["nearby_obstructions"] else 1.0
    faces = parameters.get("survey_geometry",{}).get("surfaces",[])
    return blender_analysis.RayReport(blender_version="test", samples_per_face=81,
        obstruction_count=int(parameters["nearby_obstructions"]), hours=[
            blender_analysis.RayHour(primary_sunlit_fraction=visibility if vector else None,
                                     opposite_sunlit_fraction=visibility if vector else None,
                                     facet_sunlit_fractions={s["id"]:visibility for s in faces if s.get("panel_count")} if vector else None)
            for vector in parameters["sun_vectors"]])


def test_physics_compares_regional_and_shaded_profiles_without_changing_state(api, monkeypatch):
    monkeypatch.setattr(blender_analysis, "trace_roof", trace_fixture)
    before = api.get("/api/state").json()
    clear = mutate(api, "/api/property/blender-analysis", {"tilt_deg": 0, "nearby_obstructions": False})
    shaded = mutate(api, "/api/property/blender-analysis", {"tilt_deg": 0})
    assert len(shaded["hours"]) == 24
    prop=before["property"]
    assert shaded["regional_kwh"] == pytest.approx(sum(prop.get("regional_solar_profile",prop["solar_profile"])),abs=.0002)
    assert clear["unshaded_kwh"] == pytest.approx(sum(prop["solar_profile"]),abs=.0002)
    assert clear["unshaded_kwh"] == clear["modeled_kwh"]
    assert 0 < shaded["modeled_kwh"] < shaded["unshaded_kwh"]
    assert shaded["modeled_kwh"] == pytest.approx(sum(row["modeled_kwh"] for row in shaded["hours"]))
    assert shaded["hours"][0]["primary_sunlit_fraction"] is None
    assert shaded["hours"][0]["modeled_kwh"] == 0
    assert api.post("/api/property/blender-analysis", json={"tilt_deg": 61}).status_code == 422
    assert api.get("/api/state").json() == before


def test_unavailable_blender_returns_actionable_error(api, monkeypatch):
    monkeypatch.setenv("HELIOS_BLENDER_EXE", "invalid-local-path")
    response = api.post("/api/property/blender-analysis", json={})
    assert response.status_code == 503
    assert "HELIOS_BLENDER_EXE" in response.json()["detail"]


def test_map_detection_feeds_the_selected_outline_to_blender(api, monkeypatch):
    point = {"city": "Tokyo", "latitude": 35.6464, "longitude": 139.6532}
    detected = mutate(api, "/api/property/analyze", point)["property"]
    assert detected["roof_outline"][0] == detected["roof_outline"][-1]
    assert detected["footprint_area_m2"] == detected["area_m2"] > 0
    assert detected["resource_coordinates"] == satellite.SITES["Tokyo"]["coordinates"]
    assert detected["outline_xy_m"] and detected["obstruction_outlines_xy_m"]

    def trace_detected(parameters, runtime):
        assert parameters["outline_xy_m"] == detected["outline_xy_m"]
        assert parameters["obstruction_outlines_xy_m"] == detected["obstruction_outlines_xy_m"]
        return trace_fixture(parameters, runtime)

    monkeypatch.setattr(blender_analysis, "trace_roof", trace_detected)
    report = mutate(api, "/api/property/blender-analysis")
    assert report["footprint_id"] == detected["footprint_id"]
    assert report["modeled_roof_area_m2"] > report["footprint_area_m2"]
    listing = mutate(api, "/api/property/register", {"city": "Tokyo", "area_m2": 75})["listing"]
    assert listing["area_m2"] == 75 and listing["roof_outline"] == detected["roof_outline"]
    assert mutate(api, "/api/property/analyze", {"city": "Manila"})["property"].get("footprint_id") is None
    selected = mutate(api, "/api/property/analyze", {"city": "Tokyo", "footprint_id": detected["footprint_id"]})
    assert selected["listing"]["id"] == detected["id"]
    assert api.post("/api/property/analyze", json={"city": "Tokyo", "latitude": 0}).status_code == 422
    assert api.post("/api/property/analyze", json={"city": "Tokyo", "latitude": 0, "longitude": 0}).status_code == 422
    assert api.get("/api/state").json()["property"]["id"] == detected["id"]


def test_setagaya_house_is_default_and_can_be_reselected(api):
    state = api.get("/api/state").json()
    focus = state["focus_site"]
    prop = state["property"]
    assert prop["id"] == focus["id"] == "tokyo-footprint-2364"
    assert prop["name"] == focus["name"] == "Setagaya House"
    ways = json.loads((rooftop_map.ASSETS / "tokyo.json").read_text("utf-8-sig"))
    house = ways[focus["footprint_id"]]
    assert house[:2] == ["building", "house"] and house[3] == prop["roof_outline"]
    assert focus["osm_way_id"] == 1541021202
    assert prop["source"] == "cached" and prop["date"] == focus["date"]
    assert prop["resource_coordinates"] == satellite.SITES["Tokyo"]["coordinates"]
    assert prop["footprint_area_m2"] == pytest.approx(69.03)
    assert state["conditions"]["scenario"] == "rooftop"
    assert state["conditions"]["solar_profile"] == prop["solar_profile"]
    assert state["conditions"]["solar_kwh"] == pytest.approx(sum(prop["solar_profile"]),abs=.0001)
    model=prop["roof_model"]
    assert model["building_id"]=="bldg_73fc7b41-9fa8-43fe-95e4-5215d8ed6abc"
    assert prop["panel_count"]==len(model["panel_layout"])>0
    assert prop["capacity_kw"]==pytest.approx(len(model["panel_layout"])*.4)
    assert prop["solar_profile"]==pytest.approx([x*prop["capacity_kw"]*.8 for x in prop["plane_irradiation"]],abs=1e-5)

    other = mutate(api, "/api/property/register", {
        "city": "Tokyo", "latitude": 35.6464, "longitude": 139.6532,
    })
    assert other["listing"]["id"] != focus["id"]
    selected = mutate(api, "/api/property/analyze", {
        key: focus[key] for key in ("city", "footprint_id", "date")
    })
    assert selected["property"] == prop
    assert selected["listing"] is None
    assert selected["listings"] == other["listings"]


def test_registration_constraints_commitment_and_switching(api):
    original = api.get("/api/state").json()
    net = original["network"]
    assert (len(net["rooftops"]), len(net["batteries"]), len(net["data_centers"])) == (20, 3, 1)
    assert len(original["catalog"]) == 2
    fixture = mutate(api, "/api/energy/simulate", {"scenario": "fixture"})
    assert fixture["simulation"]["optimized"]["summary"]["utilization_pct"] == pytest.approx(99)
    rejected = mutate(api, "/api/marketplace/match", {"commit": True})
    assert rejected["match"]["decision"] == "rejected"
    listing = mutate(api, "/api/property/register", {"city": "Tokyo", "name": "Setagaya test site"})
    assert listing["network"]["resource"]["coordinates"] == listing["property"]["resource_coordinates"]
    assert listing["network"]["inputs"]["site_capacity_kw"] == listing["property"]["capacity_kw"]
    assert listing["listing"]["name"] == "Setagaya test site"
    matched = mutate(api, "/api/marketplace/match", {"budget": 50000, "region": "Tokyo", "commit": True})
    assert matched["match"]["committed"]
    poor = mutate(api, "/api/marketplace/match", {"budget": 20, "commit": True})
    assert poor["match"]["decision"] == "rejected"
    assert not poor["match"]["committed"]
    switched = mutate(api, "/api/property/analyze", {"city": "Manila"})
    assert switched["listing"] is None and switched["match"] is None
    assert len(switched["listings"]) == 1
    assert switched["property"]["source"] == "cached"
    invalid = api.post("/api/property/analyze", json={"area_m2": -1})
    assert invalid.status_code == 422
    assert api.get("/api/state").json()["property"] == switched["property"]


def test_infeasible_neighborhood_blocks_release(api):
    clear = api.get("/api/state").json()["network"]
    cloudy = mutate(api, "/api/network/optimize", {"weather": "overcast"})
    assert sum(r["generation"] for r in cloudy["network"]["optimized"]["hours"]) < sum(r["generation"] for r in clear["optimized"]["hours"])
    limited = mutate(api, "/api/network/optimize", {"gpu_slots": 1, "deadline_hour": 1, "import_limit_kw": 1})
    assert not limited["network"]["grid_review"]["release_eligible"]
    blocked = mutate(api, "/api/factory/repair")
    assert blocked["factory"]["status"] == "blocked" and blocked["factory"]["deployed_version"] is None
    assert blocked["factory"]["tests"][-1]["passed"]
    assert any(e["agent"] == "Grid Agent" and e["status"] == "failed" for e in limited["events"])


def test_autonomous_failure_repair_and_deployment(api, tmp_path, monkeypatch):
    monkeypatch.setattr(blender_analysis, "trace_roof", trace_fixture)
    point = {"city": "Tokyo", "latitude": 35.6464, "longitude": 139.6532}
    site = mutate(api, "/api/property/analyze", point)["property"]
    assert api.post("/api/agents/run", json={"mission": True, "site_id": "stale-selection"}).status_code == 409
    fault = mutate(api, "/api/factory/inject-fault")
    failed = fault["factory"]["tests"][-1]
    assert not failed["passed"] and failed["exit_code"] == 1
    assert fault["factory"]["deployed_version"] is None
    assert fault["factory"]["preview"]["allocated"] == 24
    failure = next(e for e in failed["failures"] if e["test"] == "test_export_deducts_charging")
    assert (failure["actual"], failure["expected"]) == (12, 8)
    run = mutate(api, "/api/agents/run", {"objective": "Schedule GPU jobs for available regional solar and repair the defective policy.",
                                         "planning": "deterministic", "mission": True, "site_id": site["id"],
                                         "rooftop_physics": True})["run"]
    assert run["phase"] == "site" and run["site"]["coordinates"] == site["coordinates"]
    deadline = time.monotonic() + 70
    while time.monotonic() < deadline:
        result = api.get("/api/agents/events").json()
        if result["run"]["status"] != "running":
            break
        time.sleep(.05)
    assert result["run"]["status"] == "completed", result["run"]
    assert result["run"]["phase"] == "verify"
    assert result["run"]["site"]["footprint_id"] == site["footprint_id"]
    state = api.get("/api/state").json()
    repaired = state["factory"]
    assert repaired["preview"]["allocated"] == 20
    assert repaired["tests"][-1]["passed"]
    assert repaired["attempts"] == 1 and repaired["diff"]
    assert state["network"]["policy_version"] == state["simulation"]["policy_version"] == repaired["deployed_version"]
    req = json.loads((tmp_path / "requirements.json").read_text("utf-8"))
    assert req["neighborhood_constraints"]["gpu_slots"] == state["network"]["inputs"]["gpu_slots"]
    assert (tmp_path / repaired["tests"][-1]["artifact"]).is_file()
    run_events = [event for event in state["events"] if event["run_id"] == run["id"]]
    assert {"Grid Agent", "Compute Agent", "Space Scout", "Software QA", "Self-Correction & Maintenance"} <= {e["agent"] for e in run_events}
    assert any(e["tool"] == "choose_review" and e["output"]["tool"] == "schedule_compute" for e in run_events)
    stress = next(e for e in run_events if e["tool"] == "compare_compute_scenarios")
    regional, nominal, reduced = stress["output"]["cases"]
    assert regional["label"] == "Regional profile" and nominal["label"] == "Mapped roof model"
    assert reduced["generation"] == pytest.approx(nominal["generation"] * .75)
    assert reduced["required_gpu_hours"] == nominal["required_gpu_hours"]
    assert state["network"]["inputs"]["solar_scale"] == 1
    trace = next(e for e in run_events if e["tool"] == "blender_rooftop_physics")["output"]
    expected = [row["modeled_kwh"] for row in trace["hours"]]
    assert trace["orientation_basis"].startswith("Roof axis inferred")
    assert state["network"]["rooftops"][0]["solar_profile"] == expected
    assert [hour["generation"] for hour in state["simulation"]["optimized"]["hours"]] == pytest.approx(expected)
    assert nominal["selected_roof_kwh"] == pytest.approx(trace["modeled_kwh"])
    assert all(row["primary_kwh"] + row["opposite_kwh"] == pytest.approx(row["modeled_kwh"], abs=.00002)
               for row in trace["hours"])
    for event in run_events:
        assert {"agent", "task", "tool", "input", "output", "decision", "timestamp", "status", "duration_ms"} <= event.keys()
