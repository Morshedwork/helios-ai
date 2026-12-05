"""Exercise the host-side access gate used by the Sites Worker."""

import pytest
from fastapi.testclient import TestClient

from .main import create_app


def test_no_proxy_configuration_preserves_local_access(monkeypatch, tmp_path):
    monkeypatch.delenv("HELIOS_SITE_PROXY_TOKEN", raising=False)
    monkeypatch.delenv("HELIOS_REQUIRE_SITE_PROXY", raising=False)
    monkeypatch.setenv("HELIOS_LLM_ROUTES", "[]")
    with TestClient(create_app(tmp_path)) as client:
        assert client.get("/api/state").status_code == 200


def test_required_proxy_token_must_be_configured(monkeypatch, tmp_path):
    monkeypatch.setenv("HELIOS_REQUIRE_SITE_PROXY", "1")
    monkeypatch.setenv("HELIOS_SITE_PROXY_TOKEN", "   ")
    with pytest.raises(RuntimeError, match="HELIOS_SITE_PROXY_TOKEN must be set"):
        create_app(tmp_path)


def test_configured_proxy_protects_api_and_leaves_health_available(monkeypatch, tmp_path):
    monkeypatch.setenv("HELIOS_REQUIRE_SITE_PROXY", "1")
    monkeypatch.setenv("HELIOS_SITE_PROXY_TOKEN", "test-proxy-key")
    monkeypatch.setenv("HELIOS_LLM_ROUTES", "[]")
    with TestClient(create_app(tmp_path)) as client:
        assert client.get("/api/health").status_code == 200
        denied = client.get("/api/state")
        assert denied.status_code == 401
        assert denied.headers["www-authenticate"] == "Bearer"
        assert denied.headers["cache-control"] == "no-store"
        assert client.get("/%61pi/state").status_code == 401
        assert client.get("/api/state", headers={"Authorization": "Basic test-proxy-key"}).status_code == 401
        assert client.get("/api/state", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert client.post("/api/property/analyze", json={"area_m2": -1}).status_code == 401

        headers = {"Authorization": "bearer test-proxy-key"}
        assert client.get("/api/state", headers=headers).status_code == 200
        assert client.post("/api/property/analyze", json={"area_m2": -1}, headers=headers).status_code == 422
