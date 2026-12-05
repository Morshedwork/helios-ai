"""Audit public neighborhood ledgers independently of the scheduler's internal checks."""

import math

import pytest

from backend.network import simulate_network


def test_blender_profile_replaces_only_the_selected_roof():
    profile = [0.] * 12 + [1.4, 2.1, .3] + [0.] * 9
    baseline = simulate_network()
    detailed = simulate_network({"selected_roof_profile": profile})
    stressed = simulate_network({"selected_roof_profile": profile, "solar_scale": .75})
    assert detailed["rooftops"][0]["solar_profile"] == profile
    assert detailed["rooftops"][1:] == baseline["rooftops"][1:]
    assert stressed["rooftops"][0]["solar_profile"] == pytest.approx([hour * .75 for hour in profile])
    assert detailed["optimized"]["hours"][13]["generation"] - baseline["optimized"]["hours"][13]["generation"] == pytest.approx(
        profile[13] - baseline["rooftops"][0]["solar_profile"][13])


def test_neighborhood_and_gpu_procurement():
    n = simulate_network()
    assert len(n["rooftops"]) == 20
    assert len(n["batteries"]) == 3
    assert len(n["data_centers"]) == 1
    assert len({tuple(r["solar_profile"]) for r in n["rooftops"]}) == 20
    assert n["capacity_kw"] == pytest.approx(sum(r["capacity_kw"] for r in n["rooftops"]))
    base, optimized = n["baseline"], n["optimized"]
    assert base["summary"]["feasible"] and optimized["summary"]["feasible"]
    assert optimized["summary"]["required_gpu_hours"] == base["summary"]["gpu_hours"] == optimized["summary"]["gpu_hours"]
    assert optimized["summary"]["cost"] < base["summary"]["cost"]
    assert optimized["summary"]["gpu_renewable_pct"] > base["summary"]["gpu_renewable_pct"] + 15
    assert optimized["summary"]["peak_import_kw"] < base["summary"]["peak_import_kw"]
    assert any(a["schedule"] != b["schedule"] for a, b in zip(base["jobs"], optimized["jobs"]))


@pytest.mark.parametrize("changes", [
    {}, {"weather": "cloudy"}, {"weather": "overcast", "gpu_slots": 4},
    {"outage_hours": [2, 12, 18]}, {"import_limit_kw": 7, "export_limit_kw": 2},
    {"battery_capacity_kwh": 0, "export_limit_kw": 0}, {"battery_capacity_kwh": 150, "deadline_hour": 8},
    {"solar_scale": 0, "gpu_workload_scale": 2}, {"gpu_slots": 0}, {"gpu_workload_scale": 0},
    {"outage_hours": list(range(24))}, {"export_price": 1, "retail_price": .01}
])
def test_physical_energy_and_compute_constraints(changes):
    n = simulate_network(changes)
    s = n["inputs"]
    for mode in ("baseline", "optimized"):
        result = n[mode]
        rows = result["hours"]
        assert len(rows) == 24
        previous = [0.] * 3
        for h, r in enumerate(rows):
            assert r["hour"] == h
            assert r["generation"] == pytest.approx(sum(x["solar_profile"][h] for x in n["rooftops"]))
            assert r["demand"] == pytest.approx(r["household"] + r["dc_fixed"] + r["gpu_kwh"])
            assert r["generation"] + r["grid_import"] + r["discharge"] + r["unmet"] == pytest.approx(
                r["demand"] + r["grid_export"] + r["charge"] + r["curtailed"], abs=1e-7)
            assert r["direct"] + r["charge"] + r["grid_export"] + r["curtailed"] == pytest.approx(r["generation"])
            assert r["grid_import"] * r["grid_export"] < 1e-7
            assert r["charge"] * r["discharge"] < 1e-7
            assert 0 <= r["grid_export"] <= s["export_limit_kw"] + 1e-7
            assert 0 <= r["grid_import"] <= s["import_limit_kw"] + 1e-7
            assert 0 <= r["gpu_slots_used"] <= s["gpu_slots"]
            slots = sum(j["schedule"][h] for j in result["jobs"])
            assert slots == r["gpu_slots_used"]
            assert r["gpu_kwh"] == pytest.approx(slots * s["gpu_power_kw"])
            for b, meter in enumerate(r["battery_states"]):
                cell = n["batteries"][b]
                assert 0 <= meter["soc"] <= cell["capacity_kwh"] + 1e-7
                assert 0 <= meter["charge"] <= cell["power_kw"] + 1e-7
                assert 0 <= meter["discharge"] <= cell["power_kw"] + 1e-7
                expected = previous[b] + meter["charge"] * cell["charge_efficiency"] - meter["discharge"] / cell["discharge_efficiency"]
                assert meter["soc"] == pytest.approx(expected, abs=1e-7)
                previous[b] = meter["soc"]
            assert r["soc"] == pytest.approx(sum(previous))
            assert r["gpu_kwh"] + 1e-7 >= r["renewable_to_compute"] >= 0
            if h in s["outage_hours"]:
                assert r["grid_import"] == r["grid_export"] == r["gpu_kwh"] == r["discharge"] == r["charge"] == 0
                assert r["curtailed"] == pytest.approx(r["generation"])
        assert previous == pytest.approx([0, 0, 0], abs=1e-7)
        for j in result["jobs"]:
            assert j["scheduled_gpu_hours"] == sum(j["schedule"])
            assert j["scheduled_gpu_hours"] <= j["required_gpu_hours"]
            for h, used in enumerate(j["schedule"]):
                assert int(used) == used >= 0
                if h < j["release_hour"] or h >= j["deadline_hour"]:
                    assert used == 0
        summary = result["summary"]
        expense = sum(r["grid_import"] * r["price"] - r["grid_export"] * r["export_price"] + r["battery_wear"] for r in rows)
        assert summary["cost"] == pytest.approx(expense)
        assert summary["generation"] == pytest.approx(summary["direct"] + summary["discharge"] + summary["battery_loss"]
                                                       + summary["grid_export"] + summary["curtailed"])
        assert summary["gpu_hours"] == sum(j["scheduled_gpu_hours"] for j in result["jobs"])
        assert summary["feasible"] == (summary["unmet"] < .000001 and summary["unserved_gpu_hours"] == 0)
        assert bool(summary["violations"]) != summary["feasible"]


def test_changing_deadlines_weather_and_slots_changes_dispatch():
    clear = simulate_network()
    cloudy = simulate_network({"weather": "cloudy"})
    assert cloudy["optimized"]["summary"]["generation"] == pytest.approx(clear["optimized"]["summary"]["generation"] * .55)
    tight = simulate_network({"deadline_hour": 2, "gpu_slots": 2})
    assert not tight["optimized"]["summary"]["feasible"]
    assert tight["optimized"]["summary"]["gpu_hours"] == 4
    assert tight["optimized"]["summary"]["unserved_gpu_hours"] > 0


def test_selected_site_solar_shape_and_observed_zero():
    ref = [0.] * 24
    ref[11], ref[12], ref[13] = 2., 4., 2.
    n = simulate_network({"site_capacity_kw": 2, "specific_yield_kwh_kw": 4, "solar_profile": ref})
    assert n["rooftops"][0]["solar_profile"] == pytest.approx(ref)
    assert n["optimized"]["summary"]["generation"] == pytest.approx(n["capacity_kw"] * 4)
    assert simulate_network({"solar_profile": [0.] * 24})["optimized"]["summary"]["generation"] == 0
    assert simulate_network({"site_capacity_kw": 0})["capacity_kw"] == 0


def test_injected_export_policy_violates_the_neighborhood_meter():
    inputs = {"export_limit_kw": 0, "battery_capacity_kwh": 16}
    broken = simulate_network(inputs, {"subtract_battery_charge": False})["optimized"]
    assert any(r["direct"] + r["charge"] + r["grid_export"] + r["curtailed"] > r["generation"] + 1e-7
               for r in broken["hours"])
    assert not broken["summary"]["feasible"]
    corrected = simulate_network(inputs, {"subtract_battery_charge": True})["optimized"]
    assert corrected["summary"]["feasible"]
    assert all(r["grid_export"] == 0 for r in corrected["hours"])


@pytest.mark.parametrize("changes", [
    {"deadline_hour": 0}, {"gpu_slots": 2.3}, {"outage_hours": [24]}, {"solar_scale": -1},
    {"solar_profile": [0] * 23}, {"weather": "undefined"}, {"gpu_power_kw": math.nan}
])
def test_invalid_inputs_are_rejected(changes):
    with pytest.raises(ValueError):
        simulate_network(changes)
