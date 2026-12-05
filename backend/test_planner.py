import json

import httpx
import pytest

from . import planner
from .models import DEFAULT_OBJECTIVE


EVIDENCE = {"curtailed": 1.23456, "net_value": 1.85, "match": "rejected", "regional_feasible": True}


def response(content):
    return httpx.Response(200, json={
        "choices": [{"message": {"content": content}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 90, "completion_tokens": 4, "total_tokens": 94},
    })


def make_planner(monkeypatch, handler, settings=None):
    client = httpx.Client
    monkeypatch.setattr(planner.httpx, "Client", lambda **kwargs: client(
        transport=httpx.MockTransport(handler), **kwargs,
    ))
    monkeypatch.setattr(planner, "read_settings", lambda path: settings or {"OPENAI_API_KEY": "fake-key"})
    return planner.Planner()


@pytest.mark.parametrize(("objective", "complexity", "model", "cap"), [
    (DEFAULT_OBJECTIVE, "routine", "gpt-6-luna", 16),
    ("Compare GPU scheduling and grid export trade-offs.", "complex", "gpt-6.1-terra", 32),
    ("Run sensitivity analysis on installation cost.", "complex", "gpt-6.1-terra", 32),
])
def test_auto_complexity_selects_one_capped_request(monkeypatch, objective, complexity, model, cap):
    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        assert request.url == "https://api.openai.com/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer fake-key"
        return response("S")

    review_planner = make_planner(monkeypatch, handler)
    result = review_planner.choose_review(objective, EVIDENCE)
    assert len(calls) == 1 and calls[0]["model"] == model
    assert calls[0]["max_completion_tokens"] == cap and calls[0]["reasoning_effort"] == "none"
    assert json.loads(calls[0]["messages"][1]["content"])["curtailed"] == 1.235
    assert result["model"] == model and result["complexity"] == complexity
    assert result["tool"] == "schedule_compute"
    assert result["attempts"][0]["usage"]["total_tokens"] == 94
    assert "fake-key" not in json.dumps([result, review_planner.status()])


def test_two_attempt_limit_counts_both_billable_responses(monkeypatch):
    settings = {"OPENAI_API_KEY": "fake-key", "HELIOS_LLM_ROUTES": json.dumps([
        {"id": model, "model": model} for model in ("one", "two", "three")
    ])}
    review_planner = make_planner(monkeypatch, lambda request: response("Invalid label"), settings)
    result = review_planner.choose_review("Review curtailment.", EVIDENCE)
    assert result["mode"] == "Deterministic fallback"
    assert [attempt["model"] for attempt in result["attempts"]] == ["one", "two"]
    assert sum(attempt["usage"]["total_tokens"] for attempt in result["attempts"]) == 188


def test_quota_skips_shared_key_and_uses_configured_backup(monkeypatch):
    settings = {
        "OPENAI_API_KEY": "fake-primary",
        "BACKUP_API_KEY": "fake-backup",
        "HELIOS_LLM_ROUTES": json.dumps([
            {"id": "primary", "model": "primary"},
            {"id": "same-key", "model": "same-key"},
            {"id": "backup", "model": "backup", "base_url": "https://backup.example/v1", "key_env": "BACKUP_API_KEY"},
        ]),
    }

    def handler(request):
        if request.url.host == "api.openai.com":
            assert request.headers["Authorization"] == "Bearer fake-primary"
            return httpx.Response(429, json={"error": {"code": "insufficient_quota"}})
        assert request.url.host == "backup.example"
        assert request.headers["Authorization"] == "Bearer fake-backup"
        return response("F")

    review_planner = make_planner(monkeypatch, handler, settings)
    result = review_planner.choose_review("Review curtailment.", EVIDENCE)
    assert [attempt["status"] for attempt in result["attempts"]] == ["quota_exhausted", "selected"]
    assert result["model"] == "backup"
    assert len(review_planner.choose_review("Review curtailment.", EVIDENCE)["attempts"]) == 1


def test_local_mode_and_uncertain_response_avoid_extra_requests(monkeypatch):
    def handler(request):
        raise httpx.ReadTimeout("Request already sent")

    review_planner = make_planner(monkeypatch, handler)
    assert review_planner.choose_review("Review dispatch.", EVIDENCE, "deterministic")["attempts"] == []
    result = review_planner.choose_review("Review dispatch.", EVIDENCE)
    assert [attempt["status"] for attempt in result["attempts"]] == ["response_unknown"]
    assert result["attempts"][0]["usage"] is None
