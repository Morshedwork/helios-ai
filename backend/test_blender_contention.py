"""A map preview and a subsequent mission can share the single Blender subprocess."""

import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from . import blender_analysis as blender


@pytest.mark.parametrize("mission_geometry,worker_count", [("selected roof", 1), ("another roof", 2)])
def test_mission_waits_for_preview_and_reuses_only_matching_geometry(monkeypatch, tmp_path, mission_geometry, worker_count):
    entered, finish, queued = threading.Event(), threading.Event(), threading.Event()
    calls = []

    def worker(executable, revision, serialized, runtime):
        calls.append(serialized)
        entered.set()
        assert finish.wait(5)
        return serialized

    def analyze(site, settings, runtime):
        return blender.trace_roof({"geometry": site}, runtime)

    monkeypatch.setattr(blender, "TRACE_WORKER", blender._TraceWorker())
    monkeypatch.setattr(blender, "blender_executable", lambda: Path(__file__))
    monkeypatch.setattr(blender, "_run_trace", worker)
    monkeypatch.setattr(blender, "analyze_rooftop", analyze)
    with ThreadPoolExecutor(max_workers=2) as pool:
        preview = pool.submit(analyze, "selected roof", {}, tmp_path)
        assert entered.wait(5)
        mission = pool.submit(blender.analyze_mission_rooftop, mission_geometry, {}, tmp_path, queued.set)
        try:
            assert queued.wait(5) and not mission.done()
            with pytest.raises(blender.BlenderAnalysisError) as conflict:
                analyze("unrelated preview", {}, tmp_path)
            assert conflict.value.status_code == 409
        finally:
            finish.set()
        assert "selected roof" in preview.result(timeout=5)
        assert mission_geometry in mission.result(timeout=5)
    assert len(calls) == worker_count
