"""Independent audit of hourly meter readings and stakeholder accounting."""

import math

import pytest

from backend.energy import export_allocation, simulate
from backend.finance import calculate_finance, regional_scaling


def test_mandatory_demo_disposition_and_economics():
    result = simulate({"scenario": "fixture"})
    baseline, optimized = (result[key]["summary"] for key in ("baseline", "optimized"))
    for summary, expected in ((baseline, [8, 6, 4, 6, 0, 0, 70, 2.14]),
                              (optimized, [12, 7.8, 0, 0, 2, .2, 99, 3.102])):
        actual = [summary[key] for key in ("direct", "grid_export", "grid_import", "curtailed",
                                            "charge", "battery_loss", "utilization_pct", "gross_value")]
        assert actual == pytest.approx(expected)
        assert summary["feasible"]
    assert optimized["battery_to_grid"] == pytest.approx(1.8)
    assert optimized["net_value"] == pytest.approx(3.102 - 1.8 * .01)
    assert optimized["terminal_soc"] == pytest.approx(0)


@pytest.mark.parametrize("params", [
    {}, {"scenario": "rooftop", "weather": "cloudy"}, {"weather": "overcast", "battery_kwh": 0},
    {"solar_kwh": 0}, {"household_kwh": 0, "flexible_kwh": 0}, {"regional_demand_kwh": 0},
    {"export_limit_kw": .02, "charge_efficiency": .83, "discharge_efficiency": .74},
    {"scenario": "rooftop", "initial_soc_kwh": .5, "export_prices": [.01] * 18 + [.19] * 6},
    {"initial_soc_kwh": 1.5, "battery_kwh": 1.5, "outage_hours": [0, 23]},
    {"retail_prices": [.19] * 12 + [.32] * 12, "solar_kwh": 50, "battery_kwh": 10},
    {"flex_start_hour": 18, "flex_end_hour": 6, "flex_max_kw": .8},
])
def test_hourly_ac_and_storage_constraints(params):
    run = simulate(params)
    inputs = run["inputs"]
    for key in ("baseline", "optimized"):
        plan = run[key]
        assert len(plan["hours"]) == 24
        assert plan["summary"]["feasible"], plan["summary"]["violations"]
        previous = inputs["initial_soc_kwh"]
        for h, row in enumerate(plan["hours"]):
            assert row["hour"] == h
            flows = [row[k] for k in ("generation", "direct", "charge", "discharge", "grid_import",
                                      "grid_export", "curtailed", "soc", "unmet")]
            assert min(flows) >= -1e-9
            assert row["generation"] == pytest.approx(row["direct"] + row["solar_to_grid"] + row["charge"] + row["curtailed"])
            assert row["fixed"] + row["flexible"] == pytest.approx(row["direct"] + row["battery_to_house"] + row["grid_import"])
            assert row["grid_export"] == pytest.approx(row["solar_to_grid"] + row["battery_to_grid"])
            assert row["discharge"] == pytest.approx(row["battery_to_house"] + row["battery_to_grid"])
            assert row["soc"] == pytest.approx(previous + row["charge"] * inputs["charge_efficiency"] -
                                               row["discharge"] / inputs["discharge_efficiency"])
            assert row["soc"] <= inputs["battery_kwh"] + 1e-9
            assert row["charge"] <= inputs["max_charge_kw"] + 1e-9
            assert row["discharge"] <= inputs["max_discharge_kw"] + 1e-9
            assert row["grid_export"] <= row["export_limit"] + 1e-9
            assert row["grid_export"] <= row["regional_demand"] + 1e-9
            assert row["grid_import"] * row["grid_export"] < 1e-8
            assert row["charge"] * row["discharge"] < 1e-8
            assert row["unmet"] == pytest.approx(0)
            assert row["flexible"] <= inputs["flex_max_kw"] + 1e-9
            start, end = inputs["flex_start_hour"], inputs["flex_end_hour"]
            if (start <= end and not start <= h <= end) or (start > end and end < h < start):
                assert row["flexible"] == pytest.approx(0)
            previous = row["soc"]
        assert previous == pytest.approx(inputs["initial_soc_kwh"])
        assert sum(row["flexible"] for row in plan["hours"]) == pytest.approx(inputs["flexible_kwh"])
    assert run["optimized"]["summary"]["cost"] <= run["baseline"]["summary"]["cost"] + 1e-7


def test_outage_disables_all_on_grid_hardware_and_reports_unmet_demand():
    run = simulate({"scenario": "rooftop", "outage_hours": [12]})
    for mode in ("baseline", "optimized"):
        row = run[mode]["hours"][12]
        assert row["unmet"] >= row["fixed"] > 0
        assert row["curtailed"] == row["generation"] > 0
        assert row["grid_export"] == row["grid_import"] == row["direct"] == row["discharge"] == row["charge"] == 0
        assert not run[mode]["summary"]["feasible"]
    assert "blocked" in run["decision"]


def test_zero_flexible_window_capacity_reports_infeasibility():
    plan = simulate({"flexible_kwh": 4, "flex_start_hour": 12, "flex_end_hour": 12, "flex_max_kw": 1})
    assert not plan["optimized"]["summary"]["feasible"]
    assert "Flexible demand" in plan["optimized"]["summary"]["violations"][0]


def test_clouds_demand_battery_and_tariff_trigger_real_dispatch_changes():
    sunny = simulate({})["optimized"]["summary"]
    cloudy = simulate({"weather": "cloudy"})["optimized"]["summary"]
    assert cloudy["generation"] == pytest.approx(sunny["generation"] * .55)
    assert cloudy["grid_import"] > sunny["grid_import"]
    assert simulate({"household_kwh": 40})["optimized"]["summary"]["grid_import"] > 0
    assert simulate({"export_limit_kw": 0})["optimized"]["summary"]["grid_export"] == 0
    assert simulate({"export_price": 0})["optimized"]["summary"]["battery_to_grid"] == 0
    assert simulate({"battery_kwh": 0})["optimized"]["summary"]["charge"] == 0


def test_measured_hourly_generation_preserves_magnitude_and_shape():
    measured = [0] * 10 + [1.25, 2.77, 1.13] + [0] * 11
    run = simulate({"scenario": "rooftop", "solar_profile": measured})
    assert [h["generation"] for h in run["optimized"]["hours"]] == measured
    assert run["inputs"]["solar_kwh"] == pytest.approx(sum(measured))


def test_injection_executes_alternative_policy_and_breaks_real_dispatch():
    running = {"subtract_battery_charge": False}
    assert export_allocation(20, 8, 4, 8, running) == 12
    assert export_allocation(20, 8, 4, 8, {"subtract_battery_charge": True}) == 8
    bad = simulate({}, running)["optimized"]["summary"]
    assert not bad["feasible"]
    assert any("export exceeds" in error for error in bad["violations"])


@pytest.mark.parametrize("inputs", [{"battery_kwh": -1}, {"charge_efficiency": 0}, {"outage_hours": [24]},
    {"solar_profile": [1]}, {"retail_prices": [float("nan")] * 24}, {"initial_soc_kwh": 4},
    {"flex_start_hour": 8.5}, {"weather": "invalid"}])
def test_invalid_simulation_inputs_fail_explicitly(inputs):
    with pytest.raises(ValueError):
        simulate(inputs)


def test_finance_separates_homeowner_and_investor_flows():
    run = simulate({})
    property_info = {"region": "Manila", "capacity_kw": 4.5, "annual_generation_kwh": 5900}
    params = {"annual_rent": 150, "household_ppa_price": .12}
    result = calculate_finance(params, run, property_info)
    annual_scale = 5900 / 20
    home_kwh = 12 * annual_scale
    home_revenue = home_kwh * .12
    assert result["homeowner_savings"] == pytest.approx(home_kwh * (.2 - .12))
    assert result["investor_gross_revenue"] == pytest.approx(home_revenue + 7.8 * .09 * annual_scale)
    assert result["homeowner_rent"] == 150
    assert result["annual_generation_kwh"] == 5900
    other = calculate_finance(dict(params, annual_rent=350), run, property_info)
    assert other["investor_gross_revenue"] == result["investor_gross_revenue"]
    assert other["investor_net_cash_flow"] == pytest.approx(result["investor_net_cash_flow"] - 200)
    assert other["homeowner_total_benefit"] == pytest.approx(result["homeowner_total_benefit"] + 200)
    assert result["feasible"]


def test_project_financing_discounting_replacement_and_feasibility():
    run = simulate({})
    property_info = {"region": "Manila", "capacity_kw": 4, "annual_generation_kwh": 5600}
    deal = calculate_finance({"loan_fraction": .4, "loan_years": 5, "battery_replacement_year": 7}, run, property_info)
    flows = deal["annual_cash_flows"]
    assert flows[4]["debt_service"] > 0 and flows[5]["debt_service"] == 0
    assert flows[6]["battery_replacement"] > 0
    expected_npv = -deal["equity_investment"] + sum(row["net_cash_flow"] / (1.06 ** row["year"]) for row in flows)
    assert deal["npv"] == pytest.approx(expected_npv)
    for rejected_input in ({"investment_budget": 100}, {"investor_region": "Tokyo"}, {"min_return_pct": 150},
                           {"installation_cost": 120000, "investment_budget": 200000}):
        rejected = calculate_finance(rejected_input, run, property_info)
        assert not rejected["feasible"] and rejected["reasons"]
    assert not calculate_finance({}, simulate({"outage_hours": [12]}), property_info)["feasible"]


def test_regional_buyer_respects_price_hourly_demand_and_region():
    run = simulate({})
    result = regional_scaling({}, run, 4)
    assert result["rows"][0]["eligible_kwh"] == pytest.approx(7.8)
    for row in result["rows"]:
        assert row["capacity_kw"] == row["rooftops"] * 4
        assert row["generation_kwh"] == row["rooftops"] * 20
        assert 0 < row["eligible_kwh"] <= row["regional_demand_kwh"]
        assert math.isfinite(row["coverage_pct"])
    evening = regional_scaling({"procurement_period": "evening"}, run, 4)["rows"][0]
    assert evening["eligible_kwh"] == pytest.approx(1.8)
    for params in ({"target_region": "Tokyo", "region": "Manila"}, {"max_procurement_price": .04}):
        assert regional_scaling(params, run, 4)["rows"][-1]["eligible_kwh"] == 0
