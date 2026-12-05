"""Test local accounts and independent workspaces through the public API."""

from fastapi.testclient import TestClient

from .main import create_app
from .portal import SESSION_COOKIE


def test_demo_keeps_its_changes_separate_from_other_visitors_and_local_state(monkeypatch, tmp_path):
    monkeypatch.setenv("HELIOS_LLM_ROUTES", "[]")
    monkeypatch.delenv("HELIOS_REQUIRE_SESSION", raising=False)
    app = create_app(tmp_path)
    with TestClient(app) as browser:
        local = browser.get("/api/state").json()
        started = browser.post("/api/session/demo")
        session = started.json()
        assert session["mode"] == "demo" and session["user"] is None and session["scope"] != "local"
        assert "HttpOnly" in started.headers["set-cookie"]
        assert "SameSite=lax" in started.headers["set-cookie"]
        token = browser.cookies[SESSION_COOKIE]
        assert browser.get("/api/state").json()["property"]["id"] == local["focus_site"]["id"]
        stale = browser.post("/api/energy/optimize", json={"household_kwh": 5}, headers={"X-Helios-Workspace": "local"})
        assert stale.status_code == 409 and stale.json()["code"] == "workspace_session_changed"
        changed = browser.post("/api/energy/optimize", json={"household_kwh": 9.25}).json()
        assert changed["conditions"]["household_kwh"] == 9.25
        assert changed["planner"]["models"] == []
        assert browser.post("/api/session/demo").json()["mode"] == "demo"
        assert browser.cookies[SESSION_COOKIE] == token
        assert browser.get("/api/state").json()["conditions"]["household_kwh"] == 9.25
        outsider = TestClient(app)
        assert outsider.get("/api/state").json()["conditions"] == local["conditions"]
        assert outsider.post("/api/session/demo").status_code == 200
        assert outsider.get("/api/state").json()["conditions"]["household_kwh"] != 9.25


def test_account_recovers_its_workspace_and_rejects_revoked_sessions(monkeypatch, tmp_path):
    monkeypatch.setenv("HELIOS_LLM_ROUTES", "[]")
    monkeypatch.delenv("HELIOS_REQUIRE_SESSION", raising=False)
    app = create_app(tmp_path)
    with TestClient(app) as browser:
        credentials = {"username": "Tokyo.Builder", "password": "test password 44"}
        denied = browser.post("/api/session/register", json=credentials,
                              headers={"Origin": "https://another-site.example"})
        assert denied.status_code == 403
        account = browser.post("/api/session/register", json=credentials).json()
        assert account["mode"] == "account" and account["user"] == {"username": "Tokyo.Builder"}
        assert account["scope"] != "local"
        changed = browser.post("/api/energy/optimize", json={"household_kwh": 10.5}).json()
        assert changed["conditions"]["household_kwh"] == 10.5
        token = browser.cookies[SESSION_COOKIE]
        assert browser.post("/api/session/logout").json() == {"mode": "local", "scope": "local", "user": None}
        revoked = TestClient(app, cookies={SESSION_COOKIE: token})
        denied = revoked.get("/api/state")
        assert denied.status_code == 401 and denied.json()["code"] == "workspace_session_changed"
        assert revoked.get("/api/session").json() == {"mode": "local", "scope": "local", "user": None}
        assert browser.post("/api/session/login", json={**credentials, "password": "incorrect"}).status_code == 401
        assert browser.post("/api/session/login", json={**credentials, "username": "tokyo.builder"}).json() == account
        assert browser.get("/api/state").json()["conditions"]["household_kwh"] == 10.5


def test_require_session_keeps_demo_and_public_map_open(monkeypatch, tmp_path):
    monkeypatch.setenv("HELIOS_REQUIRE_SESSION", "1")
    monkeypatch.setenv("HELIOS_LLM_ROUTES", "[]")
    with TestClient(create_app(tmp_path), base_url="https://testserver") as browser:
        assert browser.get("/api/health").status_code == 200
        assert browser.get("/api/session").json() == {"mode": "local", "scope": "local", "user": None}
        assert browser.get("/api/map/layers").status_code == 200
        locked = browser.get("/api/state")
        assert locked.status_code == 401
        assert locked.json()["code"] == "demo_required"
        started = browser.post("/api/session/demo")
        assert started.status_code == 200
        assert "Secure" in started.headers["set-cookie"]
        assert browser.get("/api/state").status_code == 200
