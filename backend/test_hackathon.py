import time
import pytest

from .hackathon import MissionRegistry
from . import factory


def wait_for(mission, *states):
    deadline = time.monotonic() + 100
    while time.monotonic() < deadline:
        state = mission.snapshot()
        if state["status"] in (*states, "failed"):
            return state
        time.sleep(.05)
    raise AssertionError(f"Mission stalled in {mission.snapshot()['status']}")


@pytest.mark.parametrize("manual", [False, True], ids=["autonomous", "operator-controls"])
def test_mission_releases_only_after_new_feeder_regression_and_repair(tmp_path, manual):
    registry = MissionRegistry(tmp_path)
    mission = registry.get(registry.start(surveyed=manual)["id"])
    reviewed = wait_for(mission, "awaiting_activation")
    assert reviewed["status"] == "awaiting_activation", reviewed.get("error")
    assert "clear" not in reviewed and "deployment" not in reviewed["artifacts"]
    assert reviewed["artifacts"]["proposal"]["eligible"]
    assert len(reviewed["artifacts"]["discovery"]["candidates"]) > 1
    with pytest.raises(ValueError):
        mission.apply_cloud_front()
    with pytest.raises(ValueError):
        mission.amend_feeder()
    mission.activate(hold_feeder=manual)
    if manual:
        clear = wait_for(mission, "awaiting_weather")
        assert "clear" in clear and "cloudy" not in clear
        site = clear["property"]
        assert site["estimate_basis"] == "mapped-panel-layout"
        assert site["panel_count"] == 13 and site["capacity_kw"] == 5.2
        assert clear["clear"]["inputs"]["solar_profile"] == site["regional_solar_profile"]
        assert clear["clear"]["rooftops"][0]["solar_profile"] == site["solar_profile"]
        assert clear["artifacts"]["solar"]["daily_kwh"] == pytest.approx(sum(site["solar_profile"]), abs=.0001)
        mission.activate(hold_feeder=True)
        with pytest.raises(ValueError):
            mission.amend_feeder()
        mission.apply_cloud_front()
        mission.apply_cloud_front()
        cloudy = wait_for(mission, "awaiting_feeder")
        assert "cloudy" in cloudy and "change-request" not in cloudy["artifacts"]
        mission.amend_feeder()
        mission.amend_feeder()
    complete = wait_for(mission, "complete")
    assert complete["status"] == "complete", complete.get("error")
    assert mission.snapshot_if_changed(len(complete["events"]), "complete") is None
    assert mission.snapshot_if_changed(len(complete["events"]), "amending")["status"] == "complete"
    assert mission.snapshot_if_changed(0, "complete")["id"] == mission.data["id"]
    artifacts = complete["artifacts"]
    if not manual:
        assert complete["property"]["estimate_basis"] == "area-screening"
        assert "selected_roof_profile" not in complete["clear"]["inputs"]
    assert artifacts["forecast"]["cloudy_kwh"] < artifacts["forecast"]["clear_kwh"]
    assert artifacts["candidate"]["meter"]["allocated"] == 26
    assert artifacts["candidate"]["meter"]["export"] > artifacts["specification"]["export_limit_kw"]
    assert artifacts["failed-test"]["exit_code"] == 1
    assert artifacts["correction"]["changed"] == ["subtract_battery_charge"]
    assert artifacts["validation"]["pytest"]["passed"]
    assert artifacts["retest"]["version"] == artifacts["deployment"]["version"]
    assert artifacts["twin-check"]["hours"] == 24
    assert artifacts["twin-check"]["peak_export_kw"] <= artifacts["specification"]["export_limit_kw"]
    written = set()
    for event in complete["events"]:
        assert written.issuperset(event["requires"]), event
        if event["produces"]:
            assert event["produces"] not in written
            written.add(event["produces"])
    assert {"twin-check", "retest", "validation", "deployment"} <= written
    assert next(e["requires"] for e in complete["events"] if e["produces"] == "validation") == ["retest", "twin-check"]
    assert artifacts["deployment"]["meter"]["allocated"] == 20
    assert complete["deployed"]["inputs"]["export_limit_kw"] == 7
    assert complete["deployed"]["policy_version"] == artifacts["deployment"]["version"]
    assert complete["deployed"]["optimized"]["summary"]["unserved_gpu_hours"] == 0


def test_failed_retest_keeps_candidate_out_of_the_twin(tmp_path, monkeypatch):
    stage_candidate = factory.stage

    def ineffective_repair(root, state, policy, status):
        if status == "retesting":
            policy = {"subtract_battery_charge": False}
        return stage_candidate(root, state, policy, status)

    monkeypatch.setattr(factory, "stage", ineffective_repair)
    registry = MissionRegistry(tmp_path)
    mission = registry.get(registry.start(surveyed=True)["id"])
    wait_for(mission, "awaiting_activation")
    mission.activate()
    rejected = wait_for(mission, "failed")
    assert rejected["artifacts"]["retest"]["exit_code"] == 1
    assert rejected["artifacts"]["validation"]["passed"] is False
    assert "deployed" not in rejected and "deployment" not in rejected["artifacts"]
