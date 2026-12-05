"""Twenty-year cash purchase scenario for a Tokyo household's proposed PV array."""

from collections.abc import Mapping

from .energy import number


HORIZON = 20
DEFAULTS = {
    "capex_jpy_per_kw": 255000.0,
    "maintenance_jpy_per_kw_year": 3000.0,
    "annual_specific_yield_kwh_per_kw": 1000.0,
    "self_consumption_fraction": 0.30,
    "exportable_surplus_fraction": 1.0,
    "grid_jpy_per_kwh": 27.31,
    "export_years_1_4_jpy_per_kwh": 24.0,
    "export_years_5_10_jpy_per_kwh": 8.3,
    "export_after_year_10_jpy_per_kwh": 8.5,
    "degradation_fraction": 0.005,
    "discount_rate": 0.03,
}

SOURCES = (
    ("METI procurement cost committee, FY2026 residential planning assumptions, table 30",
     "https://www.meti.go.jp/shingikai/santeii/pdf/114_02_00.pdf#page=34",
     "Installed capital and annual maintenance benchmarks, 70% exported and avoided electricity value."),
    ("METI, FY2026 residential feed-in tariff, March 2026",
     "https://www.meti.go.jp/press/2025/03/20260319004/20260319004.html",
     "Eligible new residential systems below 10 kW receive the two-stage tariff for ten years."),
    ("TEPCO Energy Partner standard post-FIT plan, accessed December 2026",
     "https://www.tepco.co.jp/ep/renewable_energy/plan/standard.html",
     "The present 8.50 JPY/kWh offer is held constant as the years 11–20 scenario."),
    ("Tokyo Metropolitan Government, 2024 household energy handbook, p. 14",
     "https://www.tokyo-co2down.jp/wp-content/uploads/2024/04/web_2024_handbook.pdf#page=14",
     "Approximate annual energy per installed kW when the selected site lacks an annual estimate."),
    ("Jordan and Kurtz, NREL photovoltaic degradation review, 2012",
     "https://www.osti.gov/biblio/1045052",
     "Reported median annual degradation informs the adjustable 0.5% scenario."),
)


def _assumption(key, value):
    fractions = {"self_consumption_fraction", "exportable_surplus_fraction", "discount_rate", "degradation_fraction"}
    upper = 1 if key in fractions else 8760 if key == "annual_specific_yield_kwh_per_kw" else 1e9
    return number(value, key, 0, upper)


def project_solar_investment(snapshot, overrides=None):
    """Use the report's site-level investment_basis. Scenario overrides never mutate it."""
    summary = {"available": False, "currency": "JPY", "horizon_years": HORIZON}
    basis = snapshot.get("investment_basis", snapshot) if isinstance(snapshot, Mapping) else None
    if not isinstance(basis, Mapping) or basis.get("capacity_kw") is None:
        return {**summary, "reason": "The selected roof has no assessed PV capacity."}
    capacity = number(basis["capacity_kw"], "capacity_kw")
    if capacity <= 0 or capacity >= 10:
        return {**summary, "reason": "This household scenario requires a proposed system above 0 and below 10 kW."}
    country = str(basis.get("country_code") or basis.get("country") or "JP").strip().lower()
    city = str(basis.get("city") or "Tokyo").strip().lower()
    if country not in {"jp", "jpn", "japan", "日本"} or not any(key in city for key in ("tokyo", "setagaya", "東京", "世田谷")):
        return {**summary, "reason": "The available residential rates cover the modeled Tokyo site."}
    if overrides is None:
        overrides = {}
    if not isinstance(overrides, Mapping):
        raise ValueError("Investment assumptions must be an object.")
    unknown = set(overrides) - DEFAULTS.keys()
    if unknown:
        raise ValueError("Unknown investment assumption: " + ", ".join(sorted(unknown)))

    assumptions = DEFAULTS.copy()
    captured = basis.get("baseline_assumptions") or {}
    if not isinstance(captured, Mapping):
        raise ValueError("Archived investment assumptions must be an object.")
    assumptions.update({key:_assumption(key, captured[key]) for key in DEFAULTS if key in captured})
    generation_basis = "Annual specific-yield assumption from the residential planning scenario."
    if assumptions["annual_specific_yield_kwh_per_kw"] == 1000:
        generation_basis = "Tokyo household energy handbook benchmark of 1,000 kWh per installed kW per year."
    annual = basis.get("annual_generation_kwh")
    if annual is not None:
        assumptions["annual_specific_yield_kwh_per_kw"] = number(annual, "annual_generation_kwh") / capacity
        generation_basis = basis.get("annual_generation_basis") or "Annual generation estimate from the selected roof assessment."
    if "annual_specific_yield_kwh_per_kw" in overrides:
        generation_basis = "Operator annual production assumption per installed kW."

    use_basis = "METI FY2026 residential planning benchmark of 30% onsite consumption."
    if basis.get("self_consumption_fraction") is not None:
        assumptions["self_consumption_fraction"] = number(basis["self_consumption_fraction"], "self_consumption_fraction", 0, 1)
        use_basis = basis.get("self_consumption_basis") or "Selected-roof onsite consumption assumption supplied by the run."
    if "self_consumption_fraction" in overrides:
        use_basis = "Operator assumption for the fraction consumed by this household."
    export_basis = "The scenario assumes that the grid accepts all surplus remaining after household use."
    if basis.get("exportable_surplus_fraction") is not None:
        assumptions["exportable_surplus_fraction"] = number(
            basis["exportable_surplus_fraction"], "exportable_surplus_fraction", 0, 1)
        export_basis = basis.get("export_basis") or "Proportion of residual energy exported in the selected property's dispatch."
    if "exportable_surplus_fraction" in overrides:
        export_basis = "Operator assumption for the share of residual solar generation sold to the grid."
    for key, value in overrides.items():
        assumptions[key] = _assumption(key, value)
    if assumptions["capex_jpy_per_kw"] <= 0:
        raise ValueError("capex_jpy_per_kw must be positive.")

    capex = capacity * assumptions["capex_jpy_per_kw"]
    maintenance = capacity * assumptions["maintenance_jpy_per_kw_year"]
    initial_generation = capacity * assumptions["annual_specific_yield_kwh_per_kw"]
    cumulative = npv = -capex
    payback = None
    cashflows = [{
        "year": 0, "generation_kwh": 0.0, "self_consumed_kwh": 0.0, "exported_kwh": 0.0, "unmonetized_kwh": 0.0,
        "export_price_jpy_per_kwh": None, "avoided_grid_jpy": 0.0, "export_revenue_jpy": 0.0,
        "maintenance_jpy": 0.0, "capex_jpy": capex, "net_cashflow_jpy": -capex,
        "discounted_cashflow_jpy": -capex, "cumulative_cashflow_jpy": -capex,
    }]
    for year in range(1, HORIZON + 1):
        generation = initial_generation * (1 - assumptions["degradation_fraction"]) ** (year - 1)
        onsite = generation * assumptions["self_consumption_fraction"]
        surplus = generation - onsite
        exported = surplus * assumptions["exportable_surplus_fraction"]
        if year <= 4:
            export_rate = assumptions["export_years_1_4_jpy_per_kwh"]
        elif year <= 10:
            export_rate = assumptions["export_years_5_10_jpy_per_kwh"]
        else:
            export_rate = assumptions["export_after_year_10_jpy_per_kwh"]
        avoided = onsite * assumptions["grid_jpy_per_kwh"]
        revenue = exported * export_rate
        net = avoided + revenue - maintenance
        discounted = net / (1 + assumptions["discount_rate"]) ** year
        if payback is None and cumulative < 0 <= cumulative + net:
            payback = year - 1 + (-cumulative / net)
        cumulative += net
        npv += discounted
        cashflows.append({
            "year": year, "generation_kwh": generation, "self_consumed_kwh": onsite, "exported_kwh": exported,
            "unmonetized_kwh": surplus-exported,
            "export_price_jpy_per_kwh": export_rate, "avoided_grid_jpy": avoided, "export_revenue_jpy": revenue,
            "maintenance_jpy": maintenance, "capex_jpy": 0.0, "net_cashflow_jpy": net,
            "discounted_cashflow_jpy": discounted, "cumulative_cashflow_jpy": cumulative,
        })

    return {
        **summary, "available": True, "capacity_kw": capacity, "capex_jpy": capex,
        "year_one": cashflows[1].copy(), "simple_payback_years": payback, "roi_pct": 100 * cumulative / capex,
        "total_net_profit_jpy": cumulative, "npv_jpy": npv, "cashflows": cashflows, "assumptions": assumptions,
        "basis": {
            "generation": generation_basis, "self_consumption": use_basis, "export": export_basis,
            "ownership": "Owner-occupied home with a cash-funded solar-only installation. Savings and export revenue accrue to the household.",
            "tariff": "Scenario assumes FY2026 residential FIT eligibility. The post-FIT export contract renews annually.",
            "valuation": "Flat JPY prices and O&M, year-end receipts, straight-line interpolation of cumulative payback. The 3% default discount is a scenario assumption.",
            "exclusions": "Project cash flows exclude subsidies, financing, taxes, fixed connection charges, resale value and battery or GPU revenue.",
        },
        "overridden_fields": sorted(overrides),
        "sources": [{"name": name, "url": url, "applies_to": purpose} for name, url, purpose in SOURCES],
    }
