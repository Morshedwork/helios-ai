"""Trace direct solar exposure against modeled gables and nearby buildings in Blender."""

import json
import math
import sys
from bisect import bisect_right
from itertools import accumulate
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import tessellate_polygon


GRID_SIZE = 9
SAMPLES_PER_FACE = GRID_SIZE ** 2
RIDGE_LENGTH = math.sqrt(1 / 0.84)
SLOPE_LENGTH = 1 / (2 * RIDGE_LENGTH)
UP = Vector((0, 0, 1))
ORIGIN_OFFSET = 0.00001


def add_box(vertices, polygons, x_min, x_max, y_min, y_max, z_min, z_max):
    first = len(vertices)
    for z in (z_min, z_max):
        vertices.extend(((x_min, y_min, z), (x_max, y_min, z),
                         (x_max, y_max, z), (x_min, y_max, z)))
    faces = ((3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4),
             (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))
    polygons.extend(tuple(first + index for index in face) for face in faces)


def rooftop_geometry(area_m2, tilt_deg, azimuth_deg, nearby_obstructions):
    tilt, azimuth = math.radians(tilt_deg), math.radians(azimuth_deg)
    across = Vector((math.sin(azimuth), math.cos(azimuth), 0))
    along = Vector((math.cos(azimuth), -math.sin(azimuth), 0))
    half_ridge = RIDGE_LENGTH / 2
    half_span = SLOPE_LENGTH * math.cos(tilt)
    rise = SLOPE_LENGTH * math.sin(tilt)
    ridge_start = UP * rise - along * half_ridge
    ridge_end = UP * rise + along * half_ridge
    vertices, polygons, samples_by_face = [ridge_start, ridge_end], [], []
    sample_fractions = [(index + 0.5) / GRID_SIZE for index in range(GRID_SIZE)]

    for sign in (1, -1):
        slope = sign * across * half_span - UP * rise
        normal = sign * across * math.sin(tilt) + UP * math.cos(tilt)
        first = len(vertices)
        vertices.extend((ridge_end + slope, ridge_start + slope))
        face = (0, 1, first, first + 1)
        polygons.append(face if sign > 0 else face[::-1])
        # Move each ray origin off the surface to avoid counting a self-hit.
        origins = [ridge_start + along * (u * RIDGE_LENGTH) + slope * v + normal * ORIGIN_OFFSET
                   for u in sample_fractions for v in sample_fractions]
        samples_by_face.append((normal, origins))

    obstruction_count = 0
    if nearby_obstructions:
        # Work in roof-scaled coordinates for numerical precision. For roofs below
        # one square meter, use a one-meter reference for the sample surroundings.
        meter = 1 / max(1, math.sqrt(area_m2))
        x_extent = abs(across.x) * half_span + abs(along.x) * half_ridge
        y_extent = abs(across.y) * half_span + abs(along.y) * half_ridge
        east = x_extent + 1.65 * meter
        west = -x_extent - 2.3 * meter
        south = -y_extent - 2.0 * meter
        add_box(vertices, polygons, east, east + 4.8 * meter,
                0.16 * y_extent - 4.4 * meter, 0.16 * y_extent + 4.4 * meter,
                -3.4 * meter, 5.2 * meter)
        add_box(vertices, polygons, west - 4.2 * meter, west,
                -0.30 * y_extent - 3.15 * meter, -0.30 * y_extent + 3.15 * meter,
                -3.4 * meter, 3.5 * meter)
        add_box(vertices, polygons, -0.14 * x_extent - 3.1 * meter,
                -0.14 * x_extent + 3.1 * meter, south - 4.0 * meter, south,
                -3.4 * meter, 4.0 * meter)
        obstruction_count = 3

    return BVHTree.FromPolygons(vertices, polygons), samples_by_face, obstruction_count, 0.5


def projected_ring(outline, meter):
    ring = []
    for x, y in outline:
        point = Vector((x * meter, y * meter, 0))
        if not ring or point != ring[-1]:
            ring.append(point)
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    return ring


def triangulate(ring):
    for triangle in tessellate_polygon([ring]):
        # Blender releases have returned either vertex indices or vectors here.
        yield tuple(ring[index] for index in triangle) if isinstance(triangle[0], int) else triangle


def clip_at_ridge(triangle, across, ridge, sign):
    clipped = []
    previous = triangle[-1]
    previous_distance = sign * (across.dot(previous) - ridge)
    for point in triangle:
        distance = sign * (across.dot(point) - ridge)
        if (distance > 0 > previous_distance) or (previous_distance > 0 > distance):
            clipped.append(previous.lerp(point, previous_distance / (previous_distance - distance)))
        if distance >= 0:
            clipped.append(point)
        previous, previous_distance = point, distance
    return clipped


def area_sample_origins(triangles, cumulative, normal):
    # Stratify by triangle area, then spread samples through triangle interiors.
    origins = []
    for index in range(SAMPLES_PER_FACE):
        sequence = index + 0.5
        area_position = cumulative[-1] * sequence / SAMPLES_PER_FACE
        a, b, c = triangles[bisect_right(cumulative, area_position)]
        u = math.sqrt((sequence * math.sqrt(2)) % 1)
        v = (sequence * math.sqrt(3)) % 1
        origins.append((1 - u) * a + u * (1 - v) * b + u * v * c + ORIGIN_OFFSET * normal)
    return origins


def add_obstruction(vertices, polygons, ring, meter):
    first = len(vertices)
    count = len(ring)
    height = 3.4 * meter
    top = [point + UP * height for point in ring]
    vertices.extend(point - UP * height for point in ring)
    vertices.extend(top)
    for index in range(count):
        following = (index + 1) % count
        polygons.append((first + index, first + following,
                         first + count + following, first + count + index))
    for triangle in triangulate(top):
        cap_start = len(vertices)
        vertices.extend(triangle)
        polygons.append((cap_start, cap_start + 1, cap_start + 2))


def mapped_geometry(outline, obstructions, tilt_deg, azimuth_deg):
    tilt, azimuth = math.radians(tilt_deg), math.radians(azimuth_deg)
    across = Vector((math.sin(azimuth), math.cos(azimuth), 0))
    # The input already has a local east/north origin near the selected footprint.
    meter = 1 / max(1, max(math.hypot(x, y) for x, y in outline))
    ring = projected_ring(outline, meter)
    mapped_triangles = list(triangulate(ring))
    axis_positions = [across.dot(point) for point in ring]
    ridge = (max(axis_positions) + min(axis_positions)) / 2
    half_span = (max(axis_positions) - min(axis_positions)) / 2
    pitch = math.tan(tilt)
    vertices, polygons, samples_by_face, face_areas = [], [], [], []

    for sign in (1, -1):
        triangles, areas = [], []
        normal = sign * across * math.sin(tilt) + UP * math.cos(tilt)
        for triangle in mapped_triangles:
            clipped = clip_at_ridge(triangle, across, ridge, sign)
            surface = [point + UP * (half_span - abs(across.dot(point) - ridge)) * pitch
                       for point in clipped]
            for index in range(1, len(surface) - 1):
                a, b, c = surface[0], surface[index], surface[index + 1]
                cross = (b - a).cross(c - a)
                if cross.length <= 1e-12:
                    continue
                face = (a, b, c) if cross.z > 0 else (a, c, b)
                first = len(vertices)
                vertices.extend(face)
                polygons.append((first, first + 1, first + 2))
                triangles.append(face)
                areas.append(cross.length / 2)
        cumulative = list(accumulate(areas))
        if not cumulative:
            raise ValueError("The mapped building outline has no area on one roof face.")
        face_areas.append(cumulative[-1])
        samples_by_face.append((normal, area_sample_origins(triangles, cumulative, normal)))

    obstruction_count = 0
    for obstruction in obstructions:
        ring = projected_ring(obstruction, meter)
        if len(ring) >= 3:
            add_obstruction(vertices, polygons, ring, meter)
            obstruction_count += 1

    return (BVHTree.FromPolygons(vertices, polygons), samples_by_face, obstruction_count,
            face_areas[0] / sum(face_areas))


def exposure(tree, samples, direction):
    if direction is None:
        return None
    normal, origins = samples
    if normal.dot(direction) <= 0:
        return 0.0
    clear_samples = sum(tree.ray_cast(origin, direction)[2] is None for origin in origins)
    return clear_samples / len(origins)


def trace_survey(survey, sun_vectors):
    vertices, polygons = [], []
    def append_surfaces(surfaces):
        for surface in surfaces:
            ring = [Vector(p) for p in surface["vertices"]]
            if ring[0] == ring[-1]:
                ring.pop()
            if len(ring) < 3:
                continue
            first = len(vertices)
            vertices.extend(ring)
            polygons.append(tuple(range(first,first+len(ring))))
    append_surfaces(survey["surfaces"])
    for building in survey["neighbors"]:
        append_surfaces(building["surfaces"])
    tree = BVHTree.FromPolygons(vertices,polygons)
    normals = {s["id"]:Vector(s["normal"]) for s in survey["surfaces"] if s.get("panel_count",0)}
    origins = {face:[] for face in normals}
    for panel in survey["panel_layout"]:
        a,b,_,d = [Vector(p) for p in panel["corners"]]
        face = panel["facet_id"]
        for u in (1/6, .5, 5/6):
            for v in (1/6, .5, 5/6):
                origins[face].append(a+(b-a)*u+(d-a)*v+normals[face]*.001)
    ordered = sorted(origins,key=lambda key:-len(origins[key]))
    hours = []
    for vector in sun_vectors:
        direction = Vector(vector) if vector else None
        coverage = ({face:exposure(tree,(normals[face],origins[face]),direction) for face in ordered}
                    if direction is not None else None)
        hours.append({"primary_sunlit_fraction":coverage[ordered[0]] if coverage and ordered else None,
                      "opposite_sunlit_fraction":None,"facet_sunlit_fractions":coverage})
    return {"blender_version":bpy.app.version_string, "samples_per_face":max(map(len,origins.values()),default=1),
            "obstruction_count":len(survey["neighbors"]),"hours":hours}


def analyze(parameters):
    if "survey_geometry" in parameters:
        return trace_survey(parameters["survey_geometry"],parameters["sun_vectors"])
    tilt, azimuth = parameters["tilt_deg"], parameters["azimuth_deg"]
    include_obstructions = parameters["nearby_obstructions"]
    if "outline_xy_m" in parameters:
        obstructions = parameters.get("obstruction_outlines_xy_m", []) if include_obstructions else []
        geometry = mapped_geometry(parameters["outline_xy_m"], obstructions, tilt, azimuth)
    else:
        geometry = rooftop_geometry(parameters["area_m2"], tilt, azimuth, include_obstructions)
    tree, (primary, opposite), obstruction_count, primary_area_fraction = geometry
    hours = []
    for vector in parameters["sun_vectors"]:
        direction = None if vector is None else Vector(vector)
        hours.append({
            "primary_sunlit_fraction": exposure(tree, primary, direction),
            "opposite_sunlit_fraction": exposure(tree, opposite, direction),
        })
    return {"blender_version": bpy.app.version_string, "samples_per_face": SAMPLES_PER_FACE,
            "obstruction_count": obstruction_count, "primary_area_fraction": primary_area_fraction,
            "hours": hours}


if __name__ == "__main__":
    source, destination = map(Path, sys.argv[sys.argv.index("--") + 1:])
    parameters = json.loads(source.read_text(encoding="utf-8"))
    destination.write_text(json.dumps(analyze(parameters), allow_nan=False), encoding="utf-8")
