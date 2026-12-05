"""Independent, read-only acceptance checks for candidate energy policies."""

import json
import os
from pathlib import Path

import pytest

from backend.energy import export_allocation, simulate
from backend.network import simulate_network


@pytest.fixture
def policy():
    path = os.environ.get("HELIOS_TEST_POLICY")
    return json.loads(Path(path).read_text("utf-8")) if path else {"subtract_battery_charge": True}


def test_export_deducts_charging(policy):
    actual = export_allocation(20, 8, 4, 8, policy)
    assert actual == pytest.approx(8), f"Expected 8 kWh export after charging; observed {actual} kWh."
    assert 8 + 4 + actual == pytest.approx(20)


def test_twin_uses_conserved_energy(policy):
    sim = simulate({"scenario": "fixture"}, policy)
    for row in sim["optimized"]["hours"]:
        supply = row["generation"] + row["discharge"] + row["grid_import"]
        use = row["direct"] + row["charge"] + row["grid_export"] + row["curtailed"] + row["fixed"] + row["flexible"] - row["unmet"] - row["direct"]
        assert supply == pytest.approx(use, abs=2e-4), f"Unbalanced energy at hour {row['hour']}"
    assert sim["optimized"]["summary"]["utilization_pct"] == pytest.approx(99)


def test_network_executes_candidate_policy(policy):
    twin = simulate_network({"solar_scale": 2, "export_limit_kw": 2}, policy)
    for row in twin["optimized"]["hours"]:
        supply = row["generation"] + row["discharge"] + row["grid_import"] + row["unmet"]
        uses = row["demand"] + row["charge"] + row["grid_export"] + row["curtailed"]
        assert supply == pytest.approx(uses, abs=1e-5), f"Regional AC balance failed at {row['hour']}:00"
        assert row["grid_export"] <= row["export_limit_kw"] + 1e-6

