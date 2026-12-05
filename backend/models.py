"""Request validation at the HTTP boundary."""

from datetime import date as HistoricalDate
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


City = Literal["Manila", "Tokyo"]
Region = Literal["Manila", "Tokyo", "Any"]
Quantity = Annotated[float, Field(ge=0, le=100_000_000)]
UnitRate = Annotated[float, Field(ge=0, le=1000)]
Hour = Annotated[int, Field(ge=0, le=23)]
PlanningMode = Literal["auto", "deterministic", "llm", "deep"]
DEFAULT_OBJECTIVE = "Schedule flexible GPU workloads around solar availability and respect household, battery, and feeder constraints."


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Rooftop(Input):
    city: City | None = None
    name: Annotated[str, Field(min_length=1, max_length=100)] | None = None
    area_m2: Annotated[float, Field(gt=0, le=100000)] | None = None
    household_kwh: Quantity | None = None
    retail_price: UnitRate | None = None
    annual_rent: Quantity | None = None
    battery_kwh: Quantity | None = None
    date: HistoricalDate | None = None
    footprint_id: Annotated[int, Field(ge=0)] | None = None
    latitude: Annotated[float, Field(ge=-90, le=90)] | None = None
    longitude: Annotated[float, Field(ge=-180, le=180)] | None = None

    @model_validator(mode="after")
    def validate_footprint_selection(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Provide both latitude and longitude to detect a mapped rooftop.")
        if self.footprint_id is not None and self.latitude is not None:
            raise ValueError("Select a footprint or supply a map point.")
        return self


class BlenderAnalysis(Input):
    tilt_deg: Annotated[float, Field(ge=0, le=60)] = 23.0
    azimuth_deg: Annotated[float, Field(ge=0, lt=360)] = 90.0
    nearby_obstructions: bool = True


class Market(Input):
    budget: Quantity | None = None
    region: Region | None = None
    min_return_pct: Annotated[float, Field(ge=0, le=1000)] | None = None
    commit: bool = False
    installation_cost: Quantity | None = None
    export_price: UnitRate | None = None


class Finance(Input):
    investment_budget: Quantity | None = None
    investor_region: Region | None = None
    min_return_pct: Quantity | None = None
    installation_cost: Quantity | None = None
    cost_per_kw: Quantity | None = None
    battery_cost_per_kwh: Quantity | None = None
    maintenance_rate: Annotated[float, Field(ge=0, le=1)] | None = None
    annual_rent: Quantity | None = None
    household_ppa_price: UnitRate | None = None
    export_price: UnitRate | None = None
    retail_price: UnitRate | None = None
    discount_rate: Annotated[float, Field(ge=0, le=1)] | None = None
    lifetime_years: Annotated[int, Field(ge=1, le=100)] | None = None
    loan_fraction: Annotated[float, Field(ge=0, le=1)] | None = None
    loan_rate: Annotated[float, Field(ge=0, le=1)] | None = None
    loan_years: Annotated[int, Field(ge=1, le=100)] | None = None
    battery_replacement_year: Annotated[int, Field(ge=1, le=100)] | None = None
    battery_replacement_cost: Quantity | None = None


class Conditions(Input):
    scenario: Literal["fixture", "rooftop"] | None = None
    solar_kwh: Quantity | None = None
    household_kwh: Quantity | None = None
    flexible_kwh: Quantity | None = None
    battery_kwh: Quantity | None = None
    retail_price: UnitRate | None = None
    export_price: UnitRate | None = None
    export_limit_kw: Quantity | None = None
    regional_demand_kwh: Quantity | None = None
    weather: Literal["clear", "cloudy", "overcast"] | None = None
    outage_hours: list[Hour] | None = None
    target_region: Region | None = None
    procurement_period: Literal["all", "daytime", "evening", "night"] | None = None
    max_procurement_price: UnitRate | None = None


class Objective(Input):
    objective: Annotated[str, Field(min_length=1, max_length=400)] = DEFAULT_OBJECTIVE
    planning: PlanningMode = "auto"
    rooftop_physics: bool = False
    mission: bool = False
    demonstrate_repair: Annotated[bool, Field(strict=True)] = False
    site_id: Annotated[str, Field(min_length=1, max_length=120)] | None = None

    @model_validator(mode="after")
    def validate_repair_demonstration(self):
        if self.demonstrate_repair and not self.mission:
            raise ValueError("A repair demonstration requires a site mission.")
        return self


class NetworkConditions(Input):
    weather: Literal["clear", "cloudy", "overcast"] | None = None
    solar_scale: Annotated[float, Field(ge=0, le=5)] | None = None
    household_scale: Annotated[float, Field(ge=0, le=5)] | None = None
    gpu_slots: Annotated[int, Field(ge=0, le=256)] | None = None
    gpu_power_kw: Annotated[float, Field(gt=0, le=10)] | None = None
    gpu_workload_scale: Annotated[float, Field(ge=0, le=10)] | None = None
    deadline_hour: Annotated[int, Field(ge=1, le=24)] | None = None
    import_limit_kw: Quantity | None = None
    export_limit_kw: Quantity | None = None
    battery_capacity_kwh: Quantity | None = None
    outage_hours: list[Hour] | None = None
    retail_price: UnitRate | None = None
    export_price: UnitRate | None = None


class Empty(Input):
    pass
