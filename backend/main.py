"""HELIOS single-user FastAPI application and compiled client hosting."""

import os
from contextlib import asynccontextmanager
from hmac import compare_digest
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import rooftop_map
from .blender_analysis import BlenderAnalysisError, analyze_rooftop
from .map_data import CATALOG, MapUnavailable, PublicMapData, Viewport
from .models import BlenderAnalysis, City, Conditions, Empty, Finance, Market, NetworkConditions, Objective, Rooftop
from .planner import Planner, read_settings
from .workspace import BusyError, Workspace


PROJECT = Path(__file__).resolve().parent.parent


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
        app.state.map_data = PublicMapData(app.state.workspace.root, map_settings)
        try:
            yield
        finally:
            app.state.map_data.close()
    app = FastAPI(title="HELIOS Energy Operations", version="1.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
                       allow_methods=["GET","POST"], allow_headers=["Content-Type"])

    proxy_token = os.getenv("HELIOS_SITE_PROXY_TOKEN", "").strip().encode("utf-8")
    if not proxy_token and os.getenv("HELIOS_REQUIRE_SITE_PROXY") == "1":
        raise RuntimeError("HELIOS_SITE_PROXY_TOKEN must be set for this deployment.")
    if proxy_token:
        @app.middleware("http")
        async def authenticate_site_proxy(request: Request, call_next):
            path = request.url.path
            public_health = path == "/api/health" and request.method in {"GET", "HEAD"}
            if (path == "/api" or path.startswith("/api/")) and not public_health:
                scheme, _, token = request.headers.get("authorization", "").partition(" ")
                valid_token = compare_digest(token.encode("utf-8"), proxy_token)
                if scheme.lower() != "bearer" or not valid_token:
                    return JSONResponse(
                        status_code=401, content={"detail": "Sites proxy authentication required."},
                        headers={"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"},
                    )
            return await call_next(request)

    @app.exception_handler(BusyError)
    async def busy_handler(request: Request, error: BusyError):
        return JSONResponse(status_code=409,content={"detail":str(error)})

    def modify(call, *args, **kwargs):
        workspace = app.state.workspace
        with workspace.action():
            before = workspace.view()
            try:
                call(*args, **kwargs)
            except ValueError as error:
                workspace.update(**before)
                raise HTTPException(status_code=422, detail=str(error)) from error
            return state()

    @app.get("/api/health")
    def health():
        return {"status":"ok","application":"HELIOS"}

    @app.get("/api/state")
    def state():
        workspace = app.state.workspace
        return dict(workspace.view(), planner=workspace.planner.status(), focus_site=rooftop_map.FOCUS_SITE)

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
    def map_features(south: float, west: float, north: float, east: float):
        try:
            return app.state.map_data.features(Viewport(south, west, north, east))
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        except MapUnavailable as error:
            raise HTTPException(status_code=503, detail=str(error)) from error

    @app.post("/api/property/analyze")
    def analyze(payload: Rooftop):
        return modify(app.state.workspace.analysis, payload.model_dump(mode="json",exclude_none=True))

    @app.post("/api/property/register")
    def register(payload: Rooftop):
        return modify(app.state.workspace.analysis, payload.model_dump(mode="json",exclude_none=True), register=True)

    @app.post("/api/property/blender-analysis")
    def blender(payload: BlenderAnalysis = BlenderAnalysis()):
        workspace = app.state.workspace
        with workspace.guard:
            property_data = dict(workspace.state["property"])
        try:
            return analyze_rooftop(property_data, payload, workspace.root)
        except BlenderAnalysisError as error:
            raise HTTPException(status_code=error.status_code, detail=str(error)) from error

    @app.post("/api/marketplace/match")
    def match(payload: Market):
        return modify(app.state.workspace.match,payload.model_dump(exclude_none=True))

    @app.post("/api/finance/calculate")
    def finance(payload: Finance):
        return modify(app.state.workspace.finance,payload.model_dump(exclude_none=True))

    @app.post("/api/energy/optimize")
    @app.post("/api/energy/simulate")
    def simulate(payload: Conditions):
        return modify(app.state.workspace.update_energy,payload.model_dump(exclude_none=True))

    @app.post("/api/network/optimize")
    def optimize_neighborhood(payload: NetworkConditions):
        return modify(app.state.workspace.update_network, payload.model_dump(exclude_none=True))

    @app.get("/api/agents/events")
    def events(after: int = Query(0,ge=0)):
        workspace = app.state.workspace
        with workspace.guard:
            return {"events":[e for e in workspace.state["events"] if e["id"]>after],"run":workspace.state["run"]}

    @app.post("/api/agents/run")
    def run(payload: Objective = Objective()):
        return app.state.workspace.start(
            payload.objective, payload.planning, payload.rooftop_physics,
            mission=payload.mission, site_id=payload.site_id,
        )

    @app.get("/api/factory/status")
    def status():
        with app.state.workspace.guard:
            return dict(app.state.workspace.state["factory"])

    @app.post("/api/factory/test")
    def test(payload: Empty = Empty()):
        return modify(app.state.workspace.test)

    @app.post("/api/factory/inject-fault")
    def inject(payload: Empty = Empty()):
        return modify(app.state.workspace.inject)

    @app.post("/api/factory/repair")
    def repair(payload: Empty = Empty()):
        return modify(app.state.workspace.repair)

    dist = next((p for p in (PROJECT / "frontend/dist",PROJECT / "dist") if (p / "index.html").is_file()), None)
    if dist:
        app.mount("/", StaticFiles(directory=dist,html=True), name="web")
    return app


app = create_app()
