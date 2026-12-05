"""Independently check the simulated feeder amendment and its boundary cases."""

import json
import os
from pathlib import Path

import pytest

from .energy import export_allocation


@pytest.fixture
def policy():
    artifact = os.getenv("HELIOS_TEST_POLICY")
    return json.loads(Path(artifact).read_text("utf-8")) if artifact else {"subtract_battery_charge": True}


def test_amended_feeder_deducts_storage_before_export(policy):
    export = export_allocation(20, 8, 6, 7, policy)
    assert export == pytest.approx(6), f"Feeder exports {export:g} kWh. Only 6 kWh remain after household load and charging."


def test_feeder_enforces_the_new_limit_without_charging(policy):
    assert export_allocation(20, 8, 0, 7, policy) == pytest.approx(7)
