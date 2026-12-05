import time

from .hackathon import MissionRegistry


def wait_for(mission, *states):
    deadline = time.monotonic() + 100
    while time.monotonic() < deadline:
        state = mission.snapshot()
        if state["status"] in (*states, "failed"):
            return state
        time.sleep(.05)
    raise AssertionError(f"Mission stalled in {mission.snapshot()['status']}")


def test_mission_releases_only_after_new_feeder_regression_and_repair(tmp_path):
    registry = MissionRegistry(tmp_path)
    mission = registry.get(registry.start()["id"])
    reviewed = wait_for(mission, "awaiting_activation")
    assert reviewed["status"] == "awaiting_activation", reviewed.get("error")
    assert "clear" not in reviewed and "deployment" not in reviewed["artifacts"]
    assert reviewed["artifacts"]["proposal"]["eligible"]
    assert len(reviewed["artifacts"]["discovery"]["candidates"]) > 1
    mission.activate()
    complete = wait_for(mission, "complete")
    assert complete["status"] == "complete", complete.get("error")
    artifacts = complete["artifacts"]
    assert artifacts["forecast"]["cloudy_kwh"] < artifacts["forecast"]["clear_kwh"]
    assert artifacts["candidate"]["meter"]["allocated"] == 26
    assert artifacts["candidate"]["meter"]["export"] > artifacts["specification"]["export_limit_kw"]
    assert artifacts["failed-test"]["exit_code"] == 1
    assert artifacts["correction"]["changed"] == ["subtract_battery_charge"]
    assert artifacts["validation"]["pytest"]["passed"]
    assert artifacts["deployment"]["meter"]["allocated"] == 20
    assert complete["deployed"]["inputs"]["export_limit_kw"] == 7
    assert complete["deployed"]["optimized"]["summary"]["unserved_gpu_hours"] == 0
