from copy import deepcopy

import pytest

from .solar_investment import project_solar_investment


def test_tokyo_fit_year_boundaries_energy_split_and_discounted_totals():
    site = {"city": "Tokyo", "capacity_kw": 5.2, "annual_generation_kwh": 5980,
            "annual_generation_basis": "Tokyo planning yield of 1,150 kWh/kWp/year."}
    result = project_solar_investment({"investment_basis": site})
    assert result["available"] and result["currency"] == "JPY"
    assert result["basis"]["generation"] == site["annual_generation_basis"]
    assert result["capex_jpy"] == 1326000
    flows = result["cashflows"]
    assert len(flows) == 21
    assert flows[0]["net_cashflow_jpy"] == flows[0]["discounted_cashflow_jpy"] == -1326000
    assert [flows[y]["export_price_jpy_per_kwh"] for y in [1, 4, 5, 10, 11, 20]] == [24,24,8.3,8.3,8.5,8.5]
    for year, row in enumerate(flows[1:], 1):
        generation = 5980 * .995 ** (year-1)
        assert row["generation_kwh"] == pytest.approx(generation)
        assert row["self_consumed_kwh"] + row["exported_kwh"] == pytest.approx(generation)
        assert row["avoided_grid_jpy"] == pytest.approx(generation * .3 * 27.31)
        assert row["export_revenue_jpy"] == pytest.approx(generation * .7 * row["export_price_jpy_per_kwh"])
        assert row["maintenance_jpy"] == 15600
        assert row["net_cashflow_jpy"] == pytest.approx(row["avoided_grid_jpy"] + row["export_revenue_jpy"] - 15600)
        assert row["discounted_cashflow_jpy"] == pytest.approx(row["net_cashflow_jpy"] / 1.03 ** year)
    assert result["npv_jpy"] == pytest.approx(sum(row["discounted_cashflow_jpy"] for row in flows))
    assert result["total_net_profit_jpy"] == pytest.approx(sum(row["net_cashflow_jpy"] for row in flows))
    assert result["roi_pct"] == pytest.approx(100 * result["total_net_profit_jpy"] / result["capex_jpy"])
    assert set(result["year_one"]) == set(flows[1])


def test_independent_exact_payback_roi_and_npv_with_no_sales_or_degradation():
    # A 250 JPY outlay at year zero earns 100 JPY at each of twenty year-ends.
    site = {"capacity_kw": 1, "annual_generation_kwh": 100, "self_consumption_fraction": 1}
    overrides = {"capex_jpy_per_kw": 250, "grid_jpy_per_kwh": 1, "degradation_fraction": 0,
                 "maintenance_jpy_per_kw_year": 0, "discount_rate": .1}
    result = project_solar_investment(site, overrides)
    assert result["simple_payback_years"] == 2.5
    assert result["roi_pct"] == 700
    assert result["total_net_profit_jpy"] == 1750
    assert result["npv_jpy"] == pytest.approx(-250 + 100 * (1 - 1.1**-20) / .1)


def test_immutable_overrides_export_only_and_no_day_annualization():
    site = {"capacity_kw": 5, "daily_generation_kwh": 99, "self_consumption_fraction": .4}
    snapshot = deepcopy(site)
    baseline = project_solar_investment(site)
    result = project_solar_investment(site, {"annual_specific_yield_kwh_per_kw": 1300, "self_consumption_fraction": 0})
    assert baseline["year_one"]["generation_kwh"] == 5000
    assert baseline["year_one"]["self_consumed_kwh"] == 2000
    assert result["year_one"]["exported_kwh"] == 6500
    assert result["year_one"]["avoided_grid_jpy"] == 0
    assert result["year_one"]["export_revenue_jpy"] == 6500 * 24
    assert "Operator" in result["basis"]["generation"]
    assert site == snapshot and project_solar_investment(site) == baseline


def test_zero_yield_never_recovers_initial_cost():
    result = project_solar_investment({"capacity_kw": 1, "annual_generation_kwh": 0})
    assert not result["simple_payback_years"]
    assert result["roi_pct"] < -100
    assert result["npv_jpy"] < -result["capex_jpy"]


def test_repricing_starts_from_the_receipts_archived_assumptions():
    site = {"city":"Tokyo", "capacity_kw":5.2, "annual_generation_kwh":5980}
    previous = project_solar_investment(site, {"capex_jpy_per_kw":290000,"grid_jpy_per_kwh":32,"discount_rate":.04})
    archived = {**site, "baseline_assumptions":previous["assumptions"]}
    unchanged = project_solar_investment(archived)
    assert unchanged["overridden_fields"] == []
    assert unchanged["cashflows"] == previous["cashflows"]
    scenario = project_solar_investment(archived, {"discount_rate":.07})
    assert scenario["capex_jpy"] == previous["capex_jpy"]
    assert scenario["year_one"]["avoided_grid_jpy"] == previous["year_one"]["avoided_grid_jpy"]
    assert scenario["overridden_fields"] == ["discount_rate"]
    assert scenario["npv_jpy"] < previous["npv_jpy"]


def test_credit_only_electricity_attributable_to_this_home_and_meter():
    site = {"capacity_kw":5.2, "annual_generation_kwh":5980,
            "self_consumption_fraction":12.8571/24.7315,
            "exportable_surplus_fraction":7.87443/(24.7315-12.8571),
            "export_basis":"Selected meter's actual modeled exports."}
    r = project_solar_investment(site)
    year = r["year_one"]
    assert year["self_consumed_kwh"] == pytest.approx(5980*12.8571/24.7315)
    assert year["exported_kwh"] == pytest.approx(5980*7.87443/24.7315)
    assert year["unmonetized_kwh"] == pytest.approx(5980 - year["self_consumed_kwh"] - year["exported_kwh"])
    assert year["export_revenue_jpy"] == pytest.approx(year["exported_kwh"]*24)
    assert r["basis"]["export"] == site["export_basis"]
    closed = project_solar_investment(site, {"exportable_surplus_fraction":0})
    assert closed["year_one"]["export_revenue_jpy"] == 0
    assert closed["year_one"]["unmonetized_kwh"] == pytest.approx(5980-year["self_consumed_kwh"])


@pytest.mark.parametrize("site", [{}, {"capacity_kw": 0}, {"capacity_kw": 10},
                                  {"capacity_kw": 5, "city": "Manila"}, {"capacity_kw": 5, "country_code": "US"}])
def test_abstains_for_unsupported_tariff_or_missing_capacity(site):
    result = project_solar_investment(site)
    assert result["available"] is False and result["reason"]


@pytest.mark.parametrize("assumptions", [{"capex_jpy_per_kw": 0}, {"grid_jpy_per_kwh": -1},
                                          {"self_consumption_fraction": 1.1}, {"discount_rate": True},
                                          {"discount_rate": float("nan")}, {"unknown": 4}])
def test_invalid_user_scenarios_are_rejected(assumptions):
    with pytest.raises(ValueError):
        project_solar_investment({"capacity_kw": 5}, assumptions)
