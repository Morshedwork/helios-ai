"""Select a building from the bundled OpenStreetMap ways and project its plan."""

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from shapely.geometry import Polygon
from shapely.ops import unary_union

from .satellite import SITES
from .survey_roof import ENVELOPE, SURVEY, surveyed_building


ASSETS = Path(__file__).resolve().parents[1] / "frontend" / "public" / "assets"
METERS_PER_DEGREE = math.pi * 6_371_008.8 / 180
SEARCH_RADIUS_M = 75
NEIGHBOR_LIMIT = 12
FOCUS_SITE = {"city": "Tokyo", "footprint_id": 2364, "id": "tokyo-footprint-2364",
              "name": "Setagaya House", "date": "2024-06-15", "osm_way_id": 1541021202}
GEOMETRY_FIELDS = ("id", "footprint_id", "roof_outline", "footprint_area_m2", "coordinates", "geometry_source",
                   "outline_xy_m", "obstruction_outlines_xy_m")


@dataclass(frozen=True)
class Footprint:
    index: int
    outline: tuple
    plane: tuple
    center: tuple
    area: float


def edges(points):
    return zip(points, points[1:] + points[:1])


def measure(points):
    twice_area = weighted_x = weighted_y = 0.0
    for (ax, ay), (bx, by) in edges(points):
        cross = ax * by - bx * ay
        twice_area += cross
        weighted_x += (ax + bx) * cross
        weighted_y += (ay + by) * cross
    area = abs(twice_area) / 2
    if area < 1:
        return None
    return area, (weighted_x / (3 * twice_area), weighted_y / (3 * twice_area))


def projected(coordinates, origin, east_scale):
    lat, lon = coordinates
    return ((lon - origin[1]) * east_scale, (lat - origin[0]) * METERS_PER_DEGREE)


@lru_cache(maxsize=len(SITES))
def footprints(city):
    origin = SITES[city]["coordinates"]
    east_scale = METERS_PER_DEGREE * math.cos(math.radians(origin[0]))
    ways = json.loads((ASSETS / f"{city.lower()}.json").read_text(encoding="utf-8-sig"))
    buildings = {}
    for index, (kind, _, _, coordinates) in enumerate(ways):
        if kind != "building" or len(coordinates) < 4 or coordinates[0] != coordinates[-1]:
            continue
        outline = tuple(tuple(point) for point in coordinates[:-1])
        plane = tuple(projected(point, origin, east_scale) for point in outline)
        result = measure(plane)
        if result is not None:
            area, center = result
            buildings[index] = Footprint(index, outline, plane, center, area)
    return origin, east_scale, buildings


def distance_squared(point, outline):
    """Return zero in a building and the squared distance to its plan edge outside."""
    x, y = point
    inside = False
    nearest = math.inf
    for (ax, ay), (bx, by) in edges(outline):
        dx, dy = bx - ax, by - ay
        if (ay > y) != (by > y) and x < ax + dx * (y - ay) / dy:
            inside = not inside
        length = dx * dx + dy * dy
        along = min(1.0, max(0.0, ((x - ax) * dx + (y - ay) * dy) / length)) if length else 0.0
        nearest = min(nearest, (x - ax - along * dx) ** 2 + (y - ay - along * dy) ** 2)
    return 0.0 if inside else nearest


def detect(city, *, footprint_id=None, latitude=None, longitude=None, require_inside=False):
    origin, east_scale, buildings = footprints(city)
    if footprint_id is not None:
        selected = buildings.get(footprint_id)
        if selected is None:
            raise ValueError("Select a mapped building footprint in the current city.")
    else:
        point = projected((latitude, longitude), origin, east_scale)
        distance, _, footprint_id = min((distance_squared(point, building.plane), building.area, index)
                                         for index, building in buildings.items())
        if require_inside and distance > 1e-8:
            raise ValueError("This point falls outside a mapped building. Select a point inside the roof outline.")
        if distance > SEARCH_RADIUS_M ** 2:
            raise ValueError(f"No mapped building footprint within {SEARCH_RADIUS_M} m of that point.")
        selected = buildings[footprint_id]

    east, north = selected.center
    coordinates = [origin[0] + north / METERS_PER_DEGREE, origin[1] + east / east_scale]

    def local_outline(footprint):
        return [[round(x - east, 3), round(y - north, 3)] for x, y in footprint.plane]

    radius = SEARCH_RADIUS_M + max(math.hypot(x - east, y - north) for x, y in selected.plane)
    neighbors = [(distance_squared(selected.center, building.plane), index)
                 for index, building in buildings.items() if index != footprint_id]
    near = [buildings[index] for distance, index in sorted(neighbors)
            if 0 < distance <= radius ** 2][:NEIGHBOR_LIMIT]
    details = {"id": f"{city.lower()}-footprint-{footprint_id}", "footprint_id": footprint_id,
            "roof_outline": [list(point) for point in (*selected.outline, selected.outline[0])],
            "footprint_area_m2": round(selected.area, 2), "coordinates": coordinates,
            "geometry_source": "OpenStreetMap building footprint with modeled roof dimensions",
            "outline_xy_m": local_outline(selected), "obstruction_outlines_xy_m": [local_outline(n) for n in near]}
    if city == "Tokyo" and footprint_id == FOCUS_SITE["footprint_id"] and (SURVEY.is_file() or ENVELOPE.is_file()):
        model = surveyed_building()
        if model["footprint_id"] != footprint_id:
            raise ValueError("The surveyed building is associated with a different map footprint.")
        shift_e, shift_n = projected(model["origin"],coordinates,east_scale)
        plans = [face for face in model["surfaces"] if face["kind"]=="ground"]
        basis = "ground outline"
        if not plans:
            plans=[face for face in model["surfaces"] if face["kind"]=="roof"]
            basis="roof projection"
        survey_plan=unary_union([Polygon([(e+shift_e,n+shift_n) for e,n,_ in face["vertices"]]) for face in plans])
        osm_plan=Polygon(details["outline_xy_m"])
        overlap=survey_plan.intersection(osm_plan).area/survey_plan.union(osm_plan).area
        if overlap<.5:
            raise ValueError("The survey and selected OpenStreetMap building footprints do not coincide.")
        model={**model,"osm_footprint_overlap":round(overlap,4),"overlap_basis":basis}
        details.update(roof_model=model, geometry_source=model.get("geometry_basis", model["source"]["name"]))
    return details


def saved_geometry(property_info):
    if property_info.get("footprint_id") is None:
        return None
    if property_info.get("id") == FOCUS_SITE["id"] and (SURVEY.is_file() or ENVELOPE.is_file()):
        return detect(FOCUS_SITE["city"], footprint_id=FOCUS_SITE["footprint_id"])
    return {key: property_info[key] for key in GEOMETRY_FIELDS}
