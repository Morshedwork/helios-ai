"""Fit physical PV modules inside mapped roof planes, in local east/north/up metres."""

import json
import math
import hashlib
from collections import Counter
from functools import lru_cache
from pathlib import Path

from shapely.geometry import Polygon, box


ASSETS = Path(__file__).resolve().parents[1] / "frontend/public/assets"
SURVEY = ASSETS / "setagaya-plateau.json"
ENVELOPE = ASSETS / "setagaya-plateau-3d.json"
MODULE_M = (2.0, 1.0)
MODULE_KW = .4
SETBACK_M = .25
GAP_M = .04


def dot(a, b):
    return sum(x * y for x, y in zip(a, b, strict=True))


def cross(a, b):
    return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])


def minus(a, b):
    return tuple(x-y for x, y in zip(a, b, strict=True))


def unit(v):
    return tuple(x/math.hypot(*v) for x in v)


def ring(vertices):
    points = [tuple(map(float, p)) for p in vertices]
    if points and points[0] == points[-1]:
        points.pop()
    if len(points) < 3 or any(len(p) != 3 or not all(map(math.isfinite, p)) for p in points):
        raise ValueError("A surveyed surface requires a finite, three-dimensional polygon.")
    return points


def project_surface(points):
    origin = points[0]
    pairs = list(zip(points, points[1:] + points[:1]))
    vectors = [cross(minus(a, origin), minus(b, origin)) for a, b in pairs]
    combined = tuple(map(sum, zip(*vectors)))
    if math.hypot(*combined) < .0001:
        raise ValueError("A surveyed roof polygon has zero area.")
    normal = unit(combined if combined[2] >= 0 else tuple(-v for v in combined))
    edge = max((minus(a, b) for a, b in pairs), key=lambda v: dot(v,v))
    along = unit(tuple(edge[i] - dot(edge, normal)*normal[i] for i in range(3)))
    across = cross(normal, along)
    rel = [minus(p, origin) for p in points]
    poly = Polygon([(dot(p, along), dot(p, across)) for p in rel])
    if not poly.is_valid or poly.area == 0:
        raise ValueError("A surveyed roof polygon is invalid.")
    return origin, normal, along, across, poly, max(abs(dot(p, normal)) for p in rel)


def pack(usable):
    if usable.is_empty:
        return []
    xmin, ymin, xmax, ymax = usable.bounds
    best = []
    for width, height in (MODULE_M, MODULE_M[::-1]):
        pitch_x, pitch_y = width+GAP_M, height+GAP_M
        nx = math.floor((xmax-xmin+GAP_M+1e-8)/pitch_x)
        ny = math.floor((ymax-ymin+GAP_M+1e-8)/pitch_y)
        if nx*ny <= len(best):
            continue
        for fx in (0, .5, 1):
            for fy in (0, .5, 1):
                x0 = xmin+fx*(xmax-xmin-(nx*pitch_x-GAP_M))
                y0 = ymin+fy*(ymax-ymin-(ny*pitch_y-GAP_M))
                candidate = []
                for ix in range(nx):
                    for iy in range(ny):
                        x, y = x0+ix*pitch_x, y0+iy*pitch_y
                        if usable.covers(box(x+1e-7, y+1e-7, x+width-1e-7, y+height-1e-7)):
                            candidate.append([(x,y), (x+width,y), (x+width,y+height), (x,y+height)])
                if len(candidate) > len(best):
                    best = candidate
    return best


def build_model(data):
    surfaces, layout, used_ids = [], [], set()
    area = usable_area = 0
    for entry in data["surfaces"]:
        points = ring(entry["vertices"])
        face = {**entry, "vertices": [list(p) for p in points]}
        if not entry.get("id") or entry["id"] in used_ids:
            raise ValueError("Surveyed surface IDs must be present and unique.")
        used_ids.add(entry["id"])
        surfaces.append(face)
        if entry["kind"] != "roof":
            continue
        if entry.get("holes"):
            raise ValueError("Split roof surfaces with openings into simple polygons before packing.")
        origin, normal, u, v, polygon, deviation = project_surface(points)
        tilt = math.degrees(math.acos(min(1, normal[2])))
        face.update(normal=list(normal), area_m2=round(polygon.area,4), tilt_deg=round(tilt,3),
                    azimuth_deg=round(math.degrees(math.atan2(normal[0],normal[1]))%360,3) if tilt > .001 else None)
        area += polygon.area
        if tilt > 60 or deviation > .20:
            face["usable_area_m2"] = 0
            continue
        available = polygon.buffer(-SETBACK_M,join_style="mitre")
        face["usable_area_m2"] = round(available.area,4)
        usable_area += available.area
        for panel in pack(available):
            corners = [[round(origin[i]+x*u[i]+y*v[i],6) for i in range(3)] for x,y in panel]
            layout.append({"facet_id":entry["id"], "corners":corners})
    if not area or not data.get("building_id") or len(data.get("origin",[]))!=2 or not data.get("source"):
        raise ValueError("The surveyed building needs roof area, an identifier, origin and provenance.")
    counts=Counter(p["facet_id"] for p in layout)
    for surface in surfaces:
        if surface["kind"]=="roof":
            surface["panel_count"]=counts[surface["id"]]
    return {**data, "surfaces":surfaces, "panel_layout":layout, "panel_count":len(layout),
            "roof_area_m2":round(area,3), "usable_area_m2":round(usable_area,3),
            "panel_area_m2":round(len(layout)*math.prod(MODULE_M),3), "module_dimensions_m":list(MODULE_M),
            "module_kw":MODULE_KW, "setback_m":SETBACK_M, "gap_m":GAP_M}


@lru_cache(maxsize=1)
def _read_survey(path, modified):
    raw = path.read_bytes()
    revision = hashlib.sha256(raw).hexdigest()[:16]
    data = json.loads(raw.decode("utf-8-sig"))
    if path == SURVEY:
        return {**build_model(data),"revision":revision}
    target, origin = data["target"], data["origin"]
    if origin["axes"] != ["east_m","north_m","up_m"] or target.get("osmWayId")!=1541021202:
        raise ValueError("The survey mesh does not match the Setagaya house and its local coordinate frame.")
    def faces(building):
        return [{**s, "kind":s["type"]} for s in building["surfaces"]]
    return build_model({"building_id":target["id"], "revision":revision, "footprint_id":2364, "osm_way_id":target["osmWayId"],
                        "origin":[origin["latitude"],origin["longitude"]], "source":data["source"],
                        "ground_elevation_m":origin["elevation_m"], "lod":target["lod"],
                        "height_m":target["height_m"], "footprint_overlap":target["footprintOverlap"],
                        "geometry_basis":("LoD1 building envelope. The flat top approximates the roof; the survey does not resolve its pitch."
                                          if target["lod"]==1 else "Roof planes from the surveyed building envelope."),
                        "surfaces":faces(target),
                        "neighbors":[{"id":b["id"],"lod":b["lod"],"surfaces":faces(b)} for b in data["neighbors"]]})


def surveyed_building():
    path = SURVEY if SURVEY.is_file() else ENVELOPE
    return _read_survey(path,path.stat().st_mtime_ns)
