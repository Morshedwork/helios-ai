"""HELIOS FastAPI application and compiled client hosting."""

import os
from contextlib import asynccontextmanager
from hmac import compare_digest
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import Field, SecretStr

from . import mission_report, rooftop_map
from .blender_analysis import BlenderAnalysisError, analyze_rooftop
from .hackathon import MissionRegistry
from .map_data import CATALOG, MapUnavailable, PublicMapData, Viewport
from .models import BlenderAnalysis, City, Conditions, Empty, Finance, Input, Market, NetworkConditions, Objective, Rooftop
from .planner import Planner, read_settings
from .portal import LOCAL_SESSION, SESSION_COOKIE, Portal, PortalError, Session
from .workspace import BusyError, Workspace


PROJECT = Path(__file__).resolve().parent.parent


class Credentials(Input):
    username: Annotated[str, Field(min_length=1, max_length=32)]
    password: Annotated[SecretStr, Field(min_length=1, max_length=128)]


def request_origin(url):
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        return None
    return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)


def same_origin(request, trusted_proxy):
    fetch_site = request.headers.get("sec-fetch-site")
    if fetch_site == "cross-site":
        return False
    origin = request.headers.get("origin")
    if not origin or (trusted_proxy and fetch_site == "same-origin"):
        return True
    try:
        return request_origin(origin) == request_origin(str(request.base_url))
    except ValueError:
        return False


def create_app(data_dir=None):
    @asynccontextmanager
    async def lifespan(app):
        app.state.workspace = Workspace(
            data_dir or os.getenv("HELIOS_DATA_DIR") or PROJECT / "backend/runtime",
            Planner(PROJECT / ".env"),
        )
        settings = read_settings(PROJECT / ".env")
        map_settings = {name: settings.get(name) for name in (
            "HELIOS_FIREBASE_PROJECT_ID", "HELIOS_FIRESTORE_DATABASE", "HELIOS_MAP_TILE_URL",
        )}
        app.state.portal = Portal(app.state.workspace.root)
        app.state.map_data = PublicMapData(app.state.workspace.root, map_settings)
        app.state.public_map_data = PublicMapData(app.state.portal.root, {})
        app.state.hackathon = MissionRegistry(app.state.workspace.root / "hackathon")
        try:
            yield
        finally:
            app.state.map_data.close()
            app.state.public_map_data.close()
    app = FastAPI(title="HELIOS Energy Operations", version="1.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
                       allow_methods=["GET","POST"], allow_headers=["Content-Type", "X-Helios-Workspace"])

    proxy_token = os.getenv("HELIOS_SITE_PROXY_TOKEN", "").strip().encode("utf-8")
    require_session = os.getenv("HELIOS_REQUIRE_SESSION") == "1"
    if not proxy_token and os.getenv("HELIOS_REQUIRE_SITE_PROXY") == "1":
        raise RuntimeError("HELIOS_SITE_PROXY_TOKEN must be set for this deployment.")

    @app.middleware("http")
    async def guard_api(request: Request, call_next):
        path = request.url.path
        if path != "/api" and not path.startswith("/api/"):
            return await call_next(request)
        public_health = path == "/api/health" and request.method in {"GET", "HEAD"}
        trusted_proxy = False
        if proxy_token and not public_health:
            scheme, _, token = request.headers.get("authorization", "").partition(" ")
            valid_token = compare_digest(token.encode("utf-8"), proxy_token)
            if scheme.lower() != "bearer" or not valid_token:
                return JSONResponse(
                    status_code=401, content={"detail": "Sites proxy authentication required."},
                    headers={"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"},
                )
            trusted_proxy = True
        request.state.trusted_proxy = trusted_proxy
        if request.method not in {"GET", "HEAD", "OPTIONS"} and not same_origin(request, trusted_proxy):
            return JSONResponse(status_code=403, content={"detail": "This request must come from the Helios workspace."},
                                headers={"Cache-Control": "no-store"})
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(BusyError)
    async def busy_handler(request: Request, error: BusyError):
        return JSONResponse(status_code=409,content={"detail":str(error)})

    @app.exception_handler(PortalError)
    async def portal_error(request: Request, error: PortalError):
        headers = {"Retry-After": "60"} if error.status == 429 else None
        payload = {"detail": str(error)}
        if error.code:
            payload["code"] = error.code
        return JSONResponse(status_code=error.status, content=payload, headers=headers)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, error: RequestValidationError):
        if request.url.path in {"/api/session/login", "/api/session/register"}:
            return JSONResponse(status_code=422, content={"detail": "Enter a valid username and password."})
        return await request_validation_exception_handler(request, error)

    def session_for(request: Request):
        session = app.state.portal.resolve(request.cookies.get(SESSION_COOKIE))
        if session is None:
            raise PortalError(401, "Your session has expired. Start a demo or sign in again.",
                              code="workspace_session_changed")
        expected = request.headers.get("x-helios-workspace")
        if expected is not None and expected != session.scope:
            raise PortalError(409, "Your workspace session has changed. Review the active workspace before continuing.",
                              code="workspace_session_changed")
        return session

    CurrentSession = Annotated[Session, Depends(session_for)]

    def current_workspace(session: CurrentSession):
        if session.mode != "local":
            return app.state.portal.workspace(session)
        if require_session:
            raise PortalError(401, "Start a free demo to use this tool.", code="demo_required")
        return app.state.workspace

    CurrentWorkspace = Annotated[Workspace, Depends(current_workspace)]

    def workspace_state(workspace):
        return dict(workspace.view(), planner=workspace.planner.status(), focus_site=rooftop_map.FOCUS_SITE)

    def modify(workspace, call, *args, **kwargs):
        with workspace.action():
            before = workspace.view()
            try:
                call(*args, **kwargs)
            except ValueError as error:
                workspace.update(**before)
                raise HTTPException(status_code=422, detail=str(error)) from error
            return workspace_state(workspace)

    def session_response(request, session, token=None, max_age=None, *, clear=False):
        response = JSONResponse(session.public())
        secure = request.url.scheme == "https" or (request.state.trusted_proxy and
            request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https")
        if clear:
            response.delete_cookie(SESSION_COOKIE, path="/", secure=secure, httponly=True, samesite="lax")
        elif token:
            response.set_cookie(SESSION_COOKIE, token, max_age=max_age, path="/",
                                secure=secure, httponly=True, samesite="lax")
        return response

    def visitor(request):
        edge_ip = request.headers.get("cf-connecting-ip") if request.state.trusted_proxy else None
        return edge_ip or (request.client.host if request.client else "local")

    @app.post("/api/hackathon")
    def start_hackathon(request: Request, surveyed: bool = False):
        app.state.portal.throttle(visitor(request), "hackathon")
        try:
            return app.state.hackathon.start(surveyed=surveyed)
        except ValueError as error:
            raise HTTPException(409, str(error)) from error

    def mission_for(mission_id):
        mission = app.state.hackathon.get(mission_id)
        if mission is None:
            raise HTTPException(404, "This rehearsal has expired. Launch a new mission.")
        return mission

    @app.get("/api/hackathon/{mission_id}")
    def read_hackathon(mission_id: str, after: int = -1, status: str = ""):
        mission = mission_for(mission_id)
        snapshot = mission.snapshot_if_changed(after, status)
        if snapshot is None:
            return Response(status_code=204)
        return snapshot

    def mission_action(mission, action, **options):
        try:
            action(**options)
        except ValueError as error:
            raise HTTPException(409, str(error)) from error
        return mission.snapshot()

    @app.post("/api/hackathon/{mission_id}/activate")
    def activate_hackathon(mission_id: str, hold_feeder: bool = False):
        mission = mission_for(mission_id)
        return mission_action(mission, mission.activate, hold_feeder=hold_feeder)

    @app.post("/api/hackathon/{mission_id}/weather")
    def cloud_front(mission_id: str):
        mission = mission_for(mission_id)
        return mission_action(mission, mission.apply_cloud_front)

    @app.post("/api/hackathon/{mission_id}/feeder")
    def change_feeder(mission_id: str):
        mission = mission_for(mission_id)
        return mission_action(mission, mission.amend_feeder)

    @app.get("/api/session")
    def get_session(request: Request):
        session = app.state.portal.resolve(request.cookies.get(SESSION_COOKIE))
        return session_response(request, session or LOCAL_SESSION, clear=session is None)

    @app.post("/api/session/demo")
    def start_demo(request: Request):
        portal = app.state.portal
        token = request.cookies.get(SESSION_COOKIE)
        session = portal.resolve(token)
        if session and session.mode == "demo":
            return session_response(request, session)
        portal.throttle(visitor(request), "demo")
        return session_response(request, *portal.demo(token))

    @app.post("/api/session/register")
    def create_account(payload: Credentials, request: Request):
        portal = app.state.portal
        portal.throttle(visitor(request), "account")
        return session_response(request, *portal.register(payload.username, payload.password.get_secret_value(),
                                                           request.cookies.get(SESSION_COOKIE)))

    @app.post("/api/session/login")
    def sign_in(payload: Credentials, request: Request):
        portal = app.state.portal
        portal.throttle(visitor(request), "account")
        return session_response(request, *portal.login(payload.username, payload.password.get_secret_value(),
                                                        request.cookies.get(SESSION_COOKIE)))

    @app.post("/api/session/logout")
    def sign_out(request: Request):
        app.state.portal.logout(request.cookies.get(SESSION_COOKIE))
        return session_response(request, LOCAL_SESSION, clear=True)

    @app.get("/api/health")
    def health():
        return {"status":"ok","application":"HELIOS"}

    @app.get("/api/state")
    def state(workspace: CurrentWorkspace):
        return workspace_state(workspace)

    @app.get("/api/map/layers")
    def map_layers():
        return CATALOG

    @app.get("/api/map/identify-roof")
    def identify_roof(city: City, latitude: float = Query(ge=-90, le=90), longitude: float = Query(ge=-180, le=180)):
        try:
            site = rooftop_map.detect(city, latitude=latitude, longitude=longitude, require_inside=True)
        except ValueError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        model = site.get("roof_model", {})
        fit = model.get("roof_fit", {})
        return {"site_id": site["id"], "footprint_id": site["footprint_id"],
                "match_method": "point-in-polygon", "roof_outline": site["roof_outline"],
                "footprint_area_m2": site["footprint_area_m2"], "building_id": model.get("building_id"),
                "footprint_iou": model.get("footprint_iou"), "roof_facets": fit.get("facet_count"),
                "roof_returns": fit.get("roof_returns")}

    @app.get("/api/map/features")
    def map_features(south: float, west: float, north: float, east: float, session: CurrentSession):
        map_data = app.state.map_data if session.mode == "local" and not require_session else app.state.public_map_data
        try:
            return map_data.features(Viewport(south, west, north, east))
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        except MapUnavailable as error:
            raise HTTPException(status_code=503, detail=str(error)) from error

    @app.post("/api/property/analyze")
    def analyze(payload: Rooftop, workspace: CurrentWorkspace):
        return modify(workspace, workspace.analysis, payload.model_dump(mode="json",exclude_none=True))

    @app.post("/api/property/register")
    def register(payload: Rooftop, workspace: CurrentWorkspace):
        return modify(workspace, workspace.analysis, payload.model_dump(mode="json",exclude_none=True), register=True)

    @app.post("/api/property/blender-analysis")
    def blender(workspace: CurrentWorkspace, payload: BlenderAnalysis = BlenderAnalysis()):
        with workspace.guard:
            property_data = dict(workspace.state["property"])
        try:
            return analyze_rooftop(property_data, payload, workspace.root)
        except BlenderAnalysisError as error:
            raise HTTPException(status_code=error.status_code, detail=str(error)) from error

    @app.post("/api/marketplace/match")
    def match(payload: Market, workspace: CurrentWorkspace):
        return modify(workspace, workspace.match,payload.model_dump(exclude_none=True))

    @app.post("/api/finance/calculate")
    def finance(payload: Finance, workspace: CurrentWorkspace):
        return modify(workspace, workspace.finance,payload.model_dump(exclude_none=True))

    @app.post("/api/energy/optimize")
    @app.post("/api/energy/simulate")
    def simulate(payload: Conditions, workspace: CurrentWorkspace):
        return modify(workspace, workspace.update_energy,payload.model_dump(exclude_none=True))

    @app.post("/api/network/optimize")
    def optimize_neighborhood(payload: NetworkConditions, workspace: CurrentWorkspace):
        return modify(workspace, workspace.update_network, payload.model_dump(exclude_none=True))

    @app.get("/api/agents/events")
    def events(workspace: CurrentWorkspace, after: int = Query(0,ge=0)):
        with workspace.guard:
            return {"events":[e for e in workspace.state["events"] if e["id"]>after],"run":workspace.state["run"]}

    @app.post("/api/agents/run")
    def run(workspace: CurrentWorkspace, payload: Objective = Objective()):
        return workspace.start(
            payload.objective, payload.planning, payload.rooftop_physics,
            mission=payload.mission, site_id=payload.site_id, demonstrate_repair=payload.demonstrate_repair,
        )

    @app.get("/api/agents/reports")
    def report_history(workspace: CurrentWorkspace):
        return {"reports": mission_report.history(workspace.root)}

    def site_report(run_id, workspace):
        with workspace.guard:
            current = workspace.state["run"]
            if current.get("id") == run_id and current.get("status") == "running":
                raise HTTPException(409, "This mission is still running.")
            report = mission_report.read_report(workspace.root, run_id)
        if report is None:
            raise HTTPException(404, "This workspace has no saved report for that mission.")
        return report

    @app.get("/api/agents/runs/{run_id}/report")
    def completed_report(run_id: str, workspace: CurrentWorkspace):
        return site_report(run_id, workspace)

    @app.post("/api/agents/runs/{run_id}/report/scenario")
    def report_scenario(run_id: str, payload: dict, workspace: CurrentWorkspace):
        report = site_report(run_id, workspace)
        try:
            return mission_report.scenario(report, payload)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    @app.get("/api/factory/status")
    def status(workspace: CurrentWorkspace):
        with workspace.guard:
            return dict(workspace.state["factory"])

    @app.post("/api/factory/test")
    def test(workspace: CurrentWorkspace, payload: Empty = Empty()):
        return modify(workspace, workspace.test)

    @app.post("/api/factory/inject-fault")
    def inject(workspace: CurrentWorkspace, payload: Empty = Empty()):
        return modify(workspace, workspace.inject)

    @app.post("/api/factory/repair")
    def repair(workspace: CurrentWorkspace, payload: Empty = Empty()):
        return modify(workspace, workspace.repair)

    dist = next((p for p in (PROJECT / "frontend/dist",PROJECT / "dist") if (p / "index.html").is_file()), None)
    if dist:
        app.mount("/", StaticFiles(directory=dist,html=True), name="web")
    return app


app = create_app()
