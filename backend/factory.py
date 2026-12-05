"""Versioned executable policy candidates, independent subprocess QA and releases."""

import difflib
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

from .energy import export_allocation
from .satellite import now, write_json


PROJECT = Path(__file__).resolve().parent.parent
REQUIREMENTS = [
    {"id": "E01", "requirement": "Allocate each available kWh exactly once."},
    {"id": "E02", "requirement": "Meet fixed demand when grid-connected and schedule all flexible demand in its allowed window."},
    {"id": "E03", "requirement": "Keep battery state within bounds, account for losses, power limits and terminal inventory."},
    {"id": "E04", "requirement": "Respect grid limits and prohibit export during a non-islanding outage."},
    {"id": "E05", "requirement": "Compare after-wear economic value with the baseline on identical hardware."},
    {"id": "F01", "requirement": "Model rent as a transfer, and separate household savings from investor revenue."},
    {"id": "N01", "requirement": "Balance the neighborhood AC bus and enforce bidirectional feeder ratings each hour."},
    {"id": "C01", "requirement": "Complete flexible GPU work inside scheduling windows using available slots and delivered energy."},
]
SAFE = {"subtract_battery_charge": True}


def policy_artifact(root, version):
    if re.fullmatch(r"policy-\d{4,}", version) is None:
        raise ValueError("Invalid policy version")
    return root / "policies" / (version + ".json")


def read_policy(root, version):
    value = json.loads(policy_artifact(root, version).read_text("utf-8"))
    if set(value) != {"subtract_battery_charge"} or type(value["subtract_battery_charge"]) is not bool:
        raise ValueError("Invalid executable policy configuration")
    return value


def requirements(root, conditions, objective, network_inputs=None):
    document = {"objective": objective, "requirements": REQUIREMENTS, "scenario": conditions.get("scenario"),
                "constraints": {k: conditions.get(k) for k in ("export_limit_kw", "battery_kwh", "flexible_kwh", "outage_hours")},
                "generated_at": now()}
    if network_inputs:
        document["neighborhood_constraints"] = {
            key: network_inputs[key] for key in (
                "import_limit_kw", "export_limit_kw", "gpu_slots", "gpu_power_kw", "deadline_hour",
                "battery_capacity_kwh", "outage_hours") if key in network_inputs
        }
    write_json(root / "requirements.json", document)
    return document


def initial(root):
    version = "policy-0001"
    write_json(policy_artifact(root, version), SAFE)
    return {"status": "ready", "candidate_version": version, "deployed_version": None,
            "revision": 1, "tests": [], "diagnosis": "", "diff": "", "attempts": 0,
            "requirements": REQUIREMENTS, "preview": preview(SAFE), "last_verified": None}


def preview(policy):
    export = export_allocation(20, 8, 4, 8, policy)
    return {"generation": 20, "household": 8, "charge": 4, "grid_export": export,
            "allocated": 12 + export, "export_value": round(export * .09, 2),
            "gross_value": round(8 * .20 + export * .09, 2)}


def stage(root, original, policy, status):
    state = deepcopy(original)
    previous = read_policy(root, state["candidate_version"])
    revision = state["revision"] + 1
    version = f"policy-{revision:04d}"
    write_json(policy_artifact(root, version), policy)
    state.update(status=status, revision=revision, candidate_version=version, preview=preview(policy),
                 diff="\n".join(difflib.unified_diff(
                     json.dumps(previous, indent=2).splitlines(), json.dumps(policy, indent=2).splitlines(),
                     fromfile=original["candidate_version"], tofile=version, lineterm="")))
    return state


def run_tests(root, factory):
    version = factory["candidate_version"]
    candidate = policy_artifact(root, version).resolve()
    run_id = uuid4().hex
    run_dir = root / "qa" / run_id
    run_dir.mkdir(parents=True)
    report_path = run_dir / "tests.xml"
    env = {k: v for k, v in os.environ.items() if k.upper() in {
        "SYSTEMROOT","WINDIR","PATH","PATHEXT","VIRTUAL_ENV","SYSTEMDRIVE","LANG","LC_ALL",
        "PYTHONHOME","PYTHONPATH","LD_LIBRARY_PATH","DYLD_LIBRARY_PATH","TEMP","TMP","TMPDIR"}}
    env.update(PYTEST_DISABLE_PLUGIN_AUTOLOAD="1", PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8",
               HELIOS_TEST_POLICY=str(candidate), NO_COLOR="1")
    args = [sys.executable, "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider",
            "--color=no", "--rootdir", str(PROJECT), "--basetemp", str(run_dir / "tmp"),
            "--junitxml", str(report_path), str(PROJECT / "backend/test_policy.py"),
            str(PROJECT / "backend/test_engine.py"), str(PROJECT / "backend/test_network.py")]
    started = time.perf_counter()
    try:
        result = subprocess.run(args, cwd=PROJECT, env=env, capture_output=True, stdin=subprocess.DEVNULL, text=True,
                                encoding="utf-8", errors="replace", timeout=55)
        code, output = result.returncode, result.stdout + result.stderr
    except (OSError, subprocess.TimeoutExpired) as error:
        code, output = 2, str(error)
    failures = []
    count = 0
    if report_path.exists():
        for case in ET.parse(report_path).iter("testcase"):
            count += 1
            problem = next((c for c in case if c.tag in ("failure", "error", "skipped")), None)
            if problem is not None:
                test = case.get("name")
                record = {"test": test, "issue": problem.get("message", "")[:1000],
                          "expected": "Independent check passes", "actual": (problem.text or "")[-2000:]}
                if test == "test_export_deducts_charging":
                    record.update(expected=8, actual=preview(read_policy(root, version))["grid_export"])
                failures.append(record)
    passed = code == 0 and count > 0 and not failures
    record = {"id": run_id, "version": version, "passed": passed, "exit_code": code,
              "stdout": output[-20000:], "timestamp": now(), "duration_ms": round((time.perf_counter()-started)*1000),
              "failures": failures, "test_count": count, "passed_count": count-len(failures),
              "artifact": f"qa/{run_id}/result.json"}
    write_json(run_dir / "result.json", record)
    state = deepcopy(factory)
    state.update(tests=(state["tests"] + [record])[-8:], status="verified" if passed else "failed")
    return state, record
