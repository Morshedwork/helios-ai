"""Regenerate the demo building from its published Setagaya CityGML and Tokyo LAS tiles.

Run in the project directory with paths to 53393572_bldg_6697_op.gml and 09LD3519.zip.
Offline preparation uses numpy, shapely, pyproj and laspy. The app uses the resulting JSON.
"""
import argparse
import json
import math
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

import laspy
import numpy as np
from pyproj import Transformer
from shapely import contains_xy
from shapely.geometry import Point, Polygon


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "frontend" / "public" / "assets"
FOOTPRINT_ID = 2364
BUILDING_ID = "bldg_73fc7b41-9fa8-43fe-95e4-5215d8ed6abc"
PLATEAU_TILE = ("https://assets.cms.plateau.reearth.io/assets/b4/38c131-2e1e-4226-95f7-44f2b12debd7/"
                "13112_setagaya-ku_pref_2025_citygml_1_op/udx/bldg/53393572_bldg_6697_op.gml")
LAS_TILE = "https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/2024/dig/lp/09LD3519.zip"
SURVEY_URL = "https://www.geospatial.jp/ckan/dataset/tokyopc-23ku-2024"
CITY_URL = "https://www.geospatial.jp/ckan/dataset/plateau-13112-setagaya-ku-2025"
GML_ID = "{http://www.opengis.net/gml}id"
METRES = math.pi * 6371008.8 / 180


def source_frame():
    records = json.loads((ASSETS / "tokyo.json").read_text(encoding="utf-8-sig"))
    osm_ring = np.asarray(records[FOOTPRINT_ID][3], dtype=float)
    # Shift before computing the centroid to preserve sub-centimetre precision.
    ref = osm_ring[0]
    delta = Polygon(osm_ring - ref).centroid
    lat, lon = ref + [delta.x, delta.y]
    scale = np.array([METRES * math.cos(math.radians(lat)), METRES])

    def xy(latitude, longitude):
        return np.stack((longitude - lon, latitude - lat), axis=-1) * scale
    return [lat, lon], xy, Polygon(xy(osm_ring[:, 0], osm_ring[:, 1]))


def city_blocks(filename, xy, target):
    blocks = []
    for _, node in ElementTree.iterparse(filename, events=("end",)):
        if node.tag.split("}")[-1] != "Building":
            continue
        edge = node.find(".//{*}lod0RoofEdge//{*}posList")
        if edge is not None:
            outline = np.fromstring(edge.text, sep=" ").reshape(-1, 3)
            coords = xy(outline[:, 0], outline[:, 1])
            if np.min(np.linalg.norm(coords, axis=1)) < 47:
                shape = Polygon(coords)
                surfaces = []
                for poly in node.findall(".//{*}lod1Solid//{*}Polygon"):
                    ring = poly.find(".//{*}exterior//{*}posList")
                    values = np.fromstring(ring.text, sep=" ").reshape(-1, 3)
                    values = np.column_stack((xy(values[:, 0], values[:, 1]), values[:, 2]))[:-1]
                    surfaces.append((poly.get(GML_ID), values))
                if surfaces and shape.is_valid:
                    blocks.append((shape, node.get(GML_ID), float(node.findtext(".//{*}measuredHeight") or 0), surfaces))
        node.clear()
    def overlap(block):
        poly = block[0]
        return poly.intersection(target).area / poly.union(target).area
    selected = max(blocks, key=overlap)
    if selected[1] != BUILDING_ID or overlap(selected) < .85:
        raise ValueError("The CityGML footprint did not match the mapped house")
    datum = min(np.min(r[:, 2]) for _, r in selected[3])

    def envelope(block):
        footprint, ident, height, polygons = block
        base = min(np.min(r[:, 2]) for _, r in polygons)
        surfaces = []
        for i, (pid, points) in enumerate(polygons):
            if np.ptp(points[:, 2]) > .1:
                kind = "wall"
            else:
                kind = "ground" if abs(np.mean(points[:, 2]) - base) < .1 else "roof"
            ring = (points - [0, 0, datum]).round(3).tolist()
            surfaces.append({"id": pid or f"{ident}-{i}", "kind": kind, "vertices": ring})
        return {"building_id": ident, "lod": 1, "height_m": height, "surfaces": surfaces}
    neighbors = [envelope(b) for b in sorted(blocks, key=lambda b: b[0].distance(target))
                 if b[1] != BUILDING_ID]
    return envelope(selected), neighbors, selected[0], float(datum), overlap(selected)


def laser_returns(filename, source_origin, xy, datum):
    to_grid = Transformer.from_crs(4326, 6677, always_xy=True)
    to_map = Transformer.from_crs(6677, 4326, always_xy=True)
    easting, northing = to_grid.transform(*reversed(source_origin))
    with ZipFile(filename) as archive:
        member = next(n for n in archive.namelist() if n.lower().endswith(".las"))
        with archive.open(member) as data, laspy.open(data) as las:
            groups = []
            for chunk in las.chunk_iterator(100000):
                east, north = np.asarray(chunk.x), np.asarray(chunk.y)
                near = (abs(east - easting) < 23) & (abs(north - northing) < 23)
                if near.any():
                    lon, lat = to_map.transform(east[near], north[near])
                    groups.append(np.column_stack((xy(lat, lon), np.asarray(chunk.z)[near] - datum,
                                                   np.asarray(chunk.classification)[near])))
    if not groups:
        raise ValueError("No Tokyo laser returns covered the building")
    return np.vstack(groups)


def fit_planes(points):
    """Find broad roof facets and validate their lower envelope on withheld laser returns."""
    random = np.random.default_rng(2364)
    order = random.permutation(len(points))
    validation, training = points[order[::5]], np.delete(points[order], np.arange(0, len(points), 5), axis=0)
    remaining = training.copy()
    planes = []
    minimum = max(70, int(.055 * len(training)))
    while len(remaining) >= minimum:
        design = np.column_stack((remaining[:, :2], np.ones(len(remaining))))
        elevations = remaining[:, 2]
        largest = 0
        for _ in range(450):
            sample = random.choice(len(design), 3, replace=False)
            try:
                candidate = np.linalg.solve(design[sample], elevations[sample])
            except np.linalg.LinAlgError:
                continue
            if np.linalg.norm(candidate[:2]) > 1.6:
                continue
            accepted = abs(design @ candidate - elevations) < .085
            count = np.count_nonzero(accepted)
            if count > largest:
                largest, best = count, accepted
        if largest < minimum:
            break
        plane = np.linalg.lstsq(design[best], elevations[best], rcond=None)[0]
        planes.append(plane)
        remaining = remaining[abs(design @ plane - elevations) > .12]
    planes = np.asarray(planes)
    if not len(planes):
        raise ValueError("No roof facet has sufficient survey support")
    design = np.column_stack((training[:, :2], np.ones(len(training))))
    for _ in range(4):
        predictions = design @ planes.T
        labels = np.argmin(predictions, axis=1)
        for index, plane in enumerate(planes):
            inliers = (labels == index) & (abs(design @ plane - training[:, 2]) < .09)
            if inliers.sum() < minimum:
                raise ValueError("Detected plane lacks contiguous roof support")
            planes[index] = np.linalg.lstsq(design[inliers], training[inliers, 2], rcond=None)[0]
    test = np.column_stack((validation[:, :2], np.ones(len(validation))))
    errors = abs(validation[:, 2] - (test @ planes.T).min(axis=1))
    if np.percentile(errors, 95) > .15:
        raise ValueError("Laser planes do not explain the withheld survey returns")
    metrics = {"roof_returns": len(points), "validation_returns": len(validation),
               "median_vertical_residual_m": round(float(np.median(errors)), 3),
               "p95_vertical_residual_m": round(float(np.percentile(errors, 95)), 3)}
    return planes, metrics


def clip_facet(vertices, difference):
    """Intersect a footprint ring with the half-plane where this facet is below its neighbor."""
    clipped = []
    for a, b in zip(vertices, vertices[1:] + vertices[:1]):
        va = a @ difference[:2] + difference[2]
        vb = b @ difference[:2] + difference[2]
        if va <= 0:
            clipped.append(a)
        if (va < 0) != (vb < 0):
            clipped.append(a + va / (va - vb) * (b - a))
    return clipped


def build_roof(model, footprint, cloud):
    inside = contains_xy(footprint.buffer(-.20), cloud[:, 0], cloud[:, 1])
    points = cloud[inside & (cloud[:, 2] > model["height_m"] * .45) & (cloud[:, 3] != 2), :3]
    planes, fit = fit_planes(points)
    footprint_ring = list(np.asarray(footprint.exterior.coords)[:-1])
    surfaces = [s for s in model["surfaces"] if s["kind"] == "ground"]
    cover = 0
    def vertex(point, plane):
        return [round(float(point[0]), 3), round(float(point[1]), 3),
                round(float(point @ plane[:2] + plane[2]), 3)]
    for i, plane in enumerate(planes):
        facet = list(footprint_ring)
        for j, other in enumerate(planes):
            if i != j:
                facet = clip_facet(facet, plane - other)
        if len(facet) < 3:
            raise ValueError("Roof plane did not intersect the matched footprint")
        cover += Polygon(facet).area
        surfaces.append({"id": f"lidar-roof-{i+1}", "kind": "roof",
                         "vertices": [vertex(p, plane) for p in facet]})
        # Extend measured facade edges to the observed eave. Interior ridge edges never become walls.
        for j, (a, b) in enumerate(zip(facet, facet[1:] + facet[:1])):
            if footprint.boundary.distance(Point((a+b)/2)) > .001 or np.linalg.norm(b-a) < .005:
                continue
            top_a, top_b = vertex(a, plane), vertex(b, plane)
            surfaces.append({"id": f"lidar-eave-wall-{i+1}-{j}", "kind": "wall",
                             "vertices": [[*top_a[:2], 0], [*top_b[:2], 0], top_b, top_a]})
    if abs(cover - footprint.area) > .01:
        raise ValueError("Reconstructed roof does not cover the matched building")
    fit["facet_count"] = len(planes)
    fit["source"] = "Tokyo Metropolitan Government, Tokyo 23 wards airborne laser survey, 2024 release"
    fit["url"] = SURVEY_URL
    fit["mesh"] = "09LD3519"
    fit["points_enu_m"] = points[::max(1, len(points) // 500)].round(3).tolist()
    return surfaces, fit


def prepare(args):
    origin, xy, osm = source_frame()
    model, neighbors, footprint, datum, match = city_blocks(args.citygml, xy, osm)
    cloud = laser_returns(args.las, origin, xy, datum)
    surfaces, fit = build_roof(model, footprint, cloud)
    model.update(footprint_id=FOOTPRINT_ID, origin=origin, ground_elevation_m=round(datum, 3),
                 footprint_iou=round(match, 4), neighbors=neighbors,
                 surfaces=surfaces, roof_fit=fit, envelope_lod=1, surveyed_roof=True,
                 geometry_basis="PLATEAU building outline with roof planes fitted to Tokyo airborne laser returns",
                 source={"name": "Tokyo airborne LiDAR and MLIT Project PLATEAU", "url": SURVEY_URL,
                         "building_catalog": CITY_URL,
                         "citygml_url": PLATEAU_TILE, "license": "CC BY 4.0",
                         "lidar_url": LAS_TILE, "lidar_catalog": SURVEY_URL})
    # LoD1 describes the original CityGML envelope. The reconstructed roof is a separate survey product.
    model["surveyed_ridge_height_m"] = max(v[2] for s in surfaces for v in s["vertices"])
    print(model["building_id"], len(neighbors), "neighbors;", {k:v for k,v in fit.items() if k!="points_enu_m"})
    if args.inspect:
        np.save(args.inspect, cloud)
        print("Overlap", match, "ground", datum, "polygon", list(footprint.exterior.coords),
              "returns", len(cloud), "bounds", cloud.min(axis=0), cloud.max(axis=0))
    return model


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("citygml", type=Path)
    parser.add_argument("las", type=Path)
    parser.add_argument("--inspect", type=Path)
    parser.add_argument("--output", type=Path, default=ASSETS / "setagaya-plateau.json")
    opts = parser.parse_args()
    building = prepare(opts)
    opts.output.write_text(json.dumps(building, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
