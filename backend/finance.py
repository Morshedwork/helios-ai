"""Illustrative rooftop cash flows and regional procurement estimates, denominated in USD."""

from .energy import EPS, hour_index, in_window, number


def _year(value, key, low=1, high=60):
    result = number(value, key, low, high)
    if result != int(result):
        raise ValueError(f"{key} must be a whole number of years")
    return int(result)


def calculate_finance(inputs, simulation, property_info=None):
    """Project a contract using an annual yield and the simulated day's disposition fractions."""
    info = property_info or {}
    region = str(info.get("region", inputs.get("region", "Manila")))
    s = simulation["inputs"]
    dispatch = simulation["optimized"]
    day = dispatch["summary"]
    capacity = number(info.get("capacity_kw", inputs.get("capacity_kw", 4)), "capacity_kw")
    yield_assumption = number(inputs.get("annual_yield_kwh_per_kw", 1400 if region.lower() == "manila" else 1150),
                              "annual_yield_kwh_per_kw")
    annual = number(info.get("annual_generation_kwh", inputs.get("annual_generation_kwh", capacity * yield_assumption)),
                    "annual_generation_kwh")
    retail = number(inputs.get("retail_price", s["retail_price"]), "retail_price")
    ppa = number(inputs.get("household_ppa_price", 0.8 * retail), "household_ppa_price")
    capex_per_kw = number(inputs.get("cost_per_kw", 725), "cost_per_kw")
    battery_unit_cost = number(inputs.get("battery_cost_per_kwh", 240), "battery_cost_per_kwh")
    battery_cost = s["battery_kwh"] * battery_unit_cost
    capex = number(inputs.get("installation_cost", capacity * capex_per_kw + battery_cost), "installation_cost")
    budget = number(inputs.get("investment_budget", 25000), "investment_budget")
    rent = number(inputs.get("annual_rent", info.get("annual_rent", 100)), "annual_rent")
    maintenance_rate = number(inputs.get("maintenance_rate", 0.012), "maintenance_rate", 0, 1)
    maintenance = number(inputs.get("annual_maintenance_cost", capex * maintenance_rate), "annual_maintenance_cost")
    discount = number(inputs.get("discount_rate", 0.06), "discount_rate", 0, 1)
    years = _year(inputs.get("lifetime_years", 20), "lifetime_years")
    fraction = number(inputs.get("loan_fraction", 0), "loan_fraction", 0, 0.99)
    interest = number(inputs.get("loan_rate", 0.055), "loan_rate", 0, 1)
    term = _year(inputs.get("loan_years", min(10, years)), "loan_years", 1, years)
    replacement_year = _year(inputs.get("battery_replacement_year", 12), "battery_replacement_year")
    replacement = number(inputs.get("battery_replacement_cost", battery_cost * 0.7), "battery_replacement_cost")
    min_return = number(inputs.get("min_return_pct", 0), "min_return_pct", 0, 1000)
    investor_region = str(inputs.get("investor_region", "Any"))

    scale = annual / day["generation"] if day["generation"] > EPS else 0
    day_served = day["direct"] + day["battery_to_house"]
    annual_household_demand = number(inputs.get("annual_household_demand_kwh", day["demand"] * 365),
                                     "annual_household_demand_kwh")
    served = min(annual_household_demand, scale * day_served)
    average_retail = day["avoided_purchases"] / day_served if day_served > EPS else retail
    home_sale = served * ppa
    home_savings = served * (average_retail - ppa)
    export_revenue = scale * day["export_revenue"]
    annual_export = scale * day["grid_export"]
    annual_wear = scale * day["battery_wear"]
    gross = home_sale + export_revenue
    opex = maintenance + rent + annual_wear + s["operating_cost_daily"] * 365
    unlevered = gross - opex
    loan = capex * fraction
    equity = capex - loan
    debt_service = loan * interest / (1 - (1 + interest) ** -term) if interest else loan / term
    flows = []
    npv = -equity
    for year in range(1, years + 1):
        service = debt_service if year <= term else 0
        replace = replacement if year == replacement_year and s["battery_kwh"] > 0 else 0
        net = unlevered - service - replace
        npv += net / (1 + discount) ** year
        flows.append(dict(year=year, investor_gross_revenue=gross, operating_expenses=opex,
                          debt_service=service, battery_replacement=replace, net_cash_flow=net))
    first_net = flows[0]["net_cash_flow"]
    roi = 100 * first_net / equity if equity > EPS else 0
    payback = equity / first_net if first_net > EPS and equity > EPS else None

    reasons = []
    if capacity <= EPS or annual <= EPS or day["generation"] <= EPS:
        reasons.append("The project needs usable roof capacity and a nonzero generation assessment.")
    if not day["feasible"]:
        reasons.append("Energy dispatch failed its operating constraints.")
    if investor_region.lower() not in ("any", "all", "all regions", region.lower()):
        reasons.append("The property is outside the investor's selected region.")
    if capex > budget + EPS:
        reasons.append("Installed project cost exceeds the investor's budget.")
    if capex <= EPS:
        reasons.append("A positive installation cost is required for capital underwriting.")
    if first_net <= EPS or npv < -EPS:
        reasons.append("Discounted project cash flows do not support this investment.")
    if roi < min_return - EPS:
        reasons.append("First-year cash return falls below the investor's hurdle.")
    if home_savings < -EPS:
        reasons.append("The proposed household tariff exceeds the value of displaced grid purchases.")
    if home_sale + export_revenue <= EPS:
        reasons.append("The model has no eligible household or export revenue.")
    return dict(region=region, currency="USD", capacity_kw=capacity, annual_generation_kwh=annual,
                annual_household_demand_kwh=annual_household_demand, annual_household_solar_kwh=served,
                annual_export_kwh=annual_export, annual_yield_kwh_per_kw=annual / capacity if capacity else 0,
                yield_basis="Assumed annual rooftop yield; dispatch fractions from the selected 24-hour scenario.",
                homeowner_savings=home_savings, homeowner_rent=rent, homeowner_total_benefit=home_savings + rent,
                household_ppa_price=ppa, investor_household_revenue=home_sale,
                investor_export_revenue=export_revenue, investor_gross_revenue=gross, annual_maintenance=maintenance,
                annual_battery_wear=annual_wear, investor_operating_expenses=opex, investor_net_cash_flow=first_net,
                installation_cost=capex, investment_budget=budget, equity_investment=equity, financed_amount=loan,
                debt_service=debt_service, loan_rate=interest, loan_years=term, discount_rate=discount,
                payback_years=payback, npv=npv, roi_pct=roi, min_return_pct=min_return, lifetime_years=years,
                battery_replacement_year=replacement_year, battery_replacement_cost=replacement if s["battery_kwh"] else 0,
                annual_cash_flows=flows, feasible=not reasons, decision="reject" if reasons else "accept",
                reasons=reasons, risk="Elevated" if reasons else "Modeled", contract_term="Simulated commitment")


def regional_scaling(inputs, simulation, capacity_kw):
    """Cap eligible hourly deliveries by one buyer's regional demand at each scale."""
    capacity_kw = number(capacity_kw, "capacity_kw")
    hours = simulation["optimized"]["hours"]
    period = inputs.get("procurement_period", "all")
    windows = {"all": (0, 23), "daytime": (8, 17), "evening": (18, 22), "night": (22, 6)}
    if period not in windows:
        raise ValueError("procurement_period must be all, daytime, evening or night")
    start, end = windows[period]
    start = hour_index(inputs.get("procurement_start_hour", start), "procurement_start_hour")
    end = hour_index(inputs.get("procurement_end_hour", end), "procurement_end_hour")
    limit = number(inputs.get("max_procurement_price", 1), "max_procurement_price")
    region = str(inputs.get("region", "Manila"))
    target = str(inputs.get("target_region", region))
    match = target.lower() in ("all", "any", region.lower())
    buyer_demand = number(inputs.get("regional_demand_kwh", sum(r["regional_demand"] for r in hours)), "regional_demand_kwh")
    total_weight = sum(r["regional_demand"] for r in hours)
    demand = [buyer_demand * r["regional_demand"] / total_weight if total_weight else buyer_demand / 24 for r in hours]
    rows = []
    for count in (1, 100, 1000, 10000):
        eligible = sum(min(r["grid_export"] * count, demand[r["hour"]]) for r in hours
                       if match and in_window(r["hour"], start, end) and r["export_price"] <= limit)
        rows.append(dict(rooftops=count, capacity_kw=count * capacity_kw, generation_kwh=count * sum(r["generation"] for r in hours),
                         eligible_kwh=eligible, regional_demand_kwh=buyer_demand,
                         coverage_pct=100 * eligible / buyer_demand if buyer_demand else 0))
    return dict(rows=rows, target_region=target, procurement_period=period, max_procurement_price=limit,
                procurement_start_hour=start, procurement_end_hour=end, region_match=match,
                basis="Simulated regional procurement eligibility, subject to grid connection and agreement.")
