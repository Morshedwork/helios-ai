import math
import json

import pytest
from shapely.geometry import Polygon

from .survey_roof import GAP_M, SETBACK_M, build_model, dot, minus, project_surface, surveyed_building


def test_packing_respects_concave_roof_pitch_and_edge_clearance():
    outline=[(0,0),(8,0),(8,7),(5,7),(5,3),(3,3),(3,7),(0,7)]
    roof={"kind":"roof","id":"pitched","vertices":[[x,y,4+y*.4] for x,y in outline]}
    model=build_model({"building_id":"example","origin":[35.6,139.6],"source":{"name":"Test geometry"},"surfaces":[roof]})
    face=model["surfaces"][0]
    assert face["tilt_deg"]==pytest.approx(math.degrees(math.atan(.4)),abs=.001)
    assert face["azimuth_deg"]==180
    origin,_,u,v,boundary,_=project_surface(roof["vertices"])
    placements=[]
    for module in model["panel_layout"]:
        assert module["facet_id"]=="pitched"
        assert all(z==pytest.approx(4+y*.4,abs=1e-6) for _,y,z in module["corners"])
        coords=[minus(p,origin) for p in module["corners"]]
        polygon=Polygon([(dot(p,u),dot(p,v)) for p in coords])
        assert polygon.area==pytest.approx(2,abs=2e-6)
        assert boundary.buffer(-SETBACK_M+1e-5).covers(polygon)
        assert all(polygon.distance(other)>=GAP_M-1e-5 for other in placements)
        placements.append(polygon)
    assert model["panel_count"]==len(placements)>4


def test_fitted_model_is_the_building_inside_the_osm_footprint():
    from . import rooftop_map
    model=surveyed_building()
    house=rooftop_map.detect("Tokyo",footprint_id=2364)
    assert model["building_id"]=="bldg_73fc7b41-9fa8-43fe-95e4-5215d8ed6abc"
    assert model["origin"]==pytest.approx(house["coordinates"],abs=.0001)
    assert house["roof_model"]["osm_footprint_overlap"]>.75
    assert model["source"] and model["neighbors"]
    assert model["surveyed_roof"] and len(model["neighbors"])==40
    assert model["panel_count"]==13
    assert math.isclose(model["panel_area_m2"],model["panel_count"]*2)
    assert 0<model["panel_area_m2"]<=model["usable_area_m2"]<=model["roof_area_m2"]
    assert len({s["id"] for s in model["surfaces"]})==len(model["surfaces"])
    included=0
    for facet in (s for s in model["surfaces"] if s["kind"]=="roof"):
        origin,normal,u,v,polygon,_=project_surface(facet["vertices"])
        rectangles=[]
        for panel in (p for p in model["panel_layout"] if p["facet_id"]==facet["id"]):
            rel=[minus(p,origin) for p in panel["corners"]]
            assert len(rel)==4 and all(abs(dot(p,normal))<1e-5 for p in rel)
            rect=Polygon([(dot(p,u),dot(p,v)) for p in rel])
            assert rect.area==pytest.approx(2,abs=2e-6)
            assert polygon.buffer(-SETBACK_M+1e-5).covers(rect)
            assert all(rect.distance(other)>=GAP_M-1e-5 for other in rectangles)
            rectangles.append(rect)
        assert facet["panel_count"]==len(rectangles)
        included+=len(rectangles)
    assert included==model["panel_count"]


def test_existing_house_upgrades_the_energy_profile_and_keeps_user_controls(tmp_path):
    from .workspace import Workspace
    original=Workspace(tmp_path)
    saved=original.view()
    saved["property"].pop("roof_model")
    saved["property"]["panel_count"]=99
    saved["conditions"].update(solar_kwh=57.25,export_limit_kw=1.2)
    (tmp_path/"workspace.json").write_text(json.dumps(saved),encoding="utf8")
    restored=Workspace(tmp_path).view()
    prop=restored["property"]
    assert prop["panel_count"]==len(prop["roof_model"]["panel_layout"])!=99
    assert restored["conditions"]["solar_profile"]==prop["solar_profile"]
    assert restored["conditions"]["solar_kwh"]==57.25
    assert restored["conditions"]["export_limit_kw"]==1.2
