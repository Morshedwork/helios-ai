"""Read worldwide public OpenStreetMap features for one neighborhood viewport."""

import logging
import math
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from string import Formatter
from threading import Lock
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from .map_cache import CachedTile, LocalTileCache, SharedTileCache, unzip_bounded


logger = logging.getLogger(__name__)
DEFAULT_TILE_URL = "https://tiles.openfreemap.org/planet/latest/{z}/{x}/{y}.pbf"
TILE_ZOOM = 14
TILES_PER_AXIS = 2 ** TILE_ZOOM
MAX_LATITUDE = 85.0511287798
MAX_SPAN = 0.08
MAX_TILES = 12
MAX_FEATURES = 5_000
MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024
MAX_MVT_BYTES = 8 * 1024 * 1024
FRESHNESS = timedelta(days=1)

CATALOG = {
    "vectors": {
        "id": "osmFeatures",
        "name": "Public map features",
        "description": "Buildings, roads, railways and waterways from OpenStreetMap. Detail varies by location.",
        "coverage": "global",
        "minZoom": 15,
        "maxSpan": MAX_SPAN,
        "credits": [
            {"name": "OpenFreeMap", "url": "https://openfreemap.org/"},
            {"name": "© OpenMapTiles", "url": "https://openmaptiles.org/"},
            {"name": "© OpenStreetMap contributors", "url": "https://www.openstreetmap.org/copyright"},
        ],
    },
}


class MapUnavailable(Exception):
    """A requested area has no usable upstream or cached data."""


def tile_col(longitude):
    return min(TILES_PER_AXIS - 1, math.floor((longitude + 180) / 360 * TILES_PER_AXIS))


def tile_row(latitude):
    mercator = math.asinh(math.tan(math.radians(latitude)))
    return max(0, min(TILES_PER_AXIS - 1, math.floor((1 - mercator / math.pi) / 2 * TILES_PER_AXIS)))


@dataclass(frozen=True)
class Viewport:
    south: float
    west: float
    north: float
    east: float

    def __post_init__(self):
        if not (-MAX_LATITUDE <= self.south < self.north <= MAX_LATITUDE
                and -180 <= self.west <= 180 and -180 <= self.east <= 180):
            raise ValueError("Provide a valid Web Mercator viewport.")
        width = (self.east - self.west) % 360
        if not (0 < width <= MAX_SPAN + 1e-9 and self.north - self.south <= MAX_SPAN + 1e-9):
            raise ValueError("Zoom in to view public map details for a smaller area.")

    @property
    def longitude_ranges(self):
        if self.west <= self.east:
            return ((self.west, self.east),)
        return ((self.west, 180), (-180, self.east))

    def tiles(self):
        tiles = [(col, row) for west, east in self.longitude_ranges if west < east
                 for col in range(tile_col(west), tile_col(east) + 1)
                 for row in range(tile_row(self.north), tile_row(self.south) + 1)]
        if len(tiles) > MAX_TILES:
            raise ValueError("Zoom in to view public map details for a smaller area.")
        return tiles

    def intersects(self, bounds):
        west, south, east, north = bounds
        return self.south <= north and south <= self.north and any(
            west <= right and left <= east for left, right in self.longitude_ranges
        )


def tile_template(settings):
    template = settings.get("HELIOS_MAP_TILE_URL") or DEFAULT_TILE_URL
    parts = list(Formatter().parse(template))
    fields = {name for _, name, _, _ in parts if name is not None}
    if fields != {"z", "x", "y"} or any(spec or conversion for _, _, spec, conversion in parts):
        raise ValueError("HELIOS_MAP_TILE_URL requires {z}, {x}, and {y} placeholders.")
    parsed = urlsplit(template.format(z=14, x=0, y=0))
    loopback = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    secure = parsed.scheme == "https" or (parsed.scheme == "http" and loopback)
    if (not secure or not parsed.hostname or parsed.port == 0 or parsed.username is not None
            or parsed.query or parsed.fragment or any(char.isspace() for char in template)):
        raise ValueError("HELIOS_MAP_TILE_URL requires HTTPS or a loopback HTTP URL, with no credentials or query.")
    return template


def transform_points(coordinates, extent, project):
    if isinstance(coordinates[0], (int, float)):
        return project(coordinates[0] / extent, coordinates[1] / extent)
    return [transform_points(part, extent, project) for part in coordinates]


def normalize_tile(content, col, row):
    import mapbox_vector_tile
    from shapely.geometry import mapping, shape
    from shapely.ops import clip_by_rect

    def project(x, y):
        longitude = (col + x) / TILES_PER_AXIS * 360 - 180
        latitude = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (row + 1 - y) / TILES_PER_AXIS))))
        return [round(longitude, 6), round(latitude, 6)]

    decoded = mapbox_vector_tile.decode(content)
    layers = {"transportation": "highway", "waterway": "waterway", "building": "building"}
    features = []
    for layer_name, default_kind in layers.items():
        layer = decoded.get(layer_name)
        if layer is None:
            continue
        extent = layer["extent"]
        suffix = "Polygon" if default_kind == "building" else "LineString"
        for index, feature in enumerate(layer["features"]):
            geometry = feature.get("geometry")
            if not geometry or not geometry["type"].endswith(suffix):
                continue
            clipped = clip_by_rect(shape(geometry), 0, 0, extent, extent)
            if clipped.is_empty or not clipped.geom_type.endswith(suffix):
                continue

            props = feature["properties"]
            value = props.get("class", "yes")
            kind = "railway" if default_kind == "highway" and value in {"rail", "transit"} else default_kind
            name = props.get("name:en") or props.get("name_en") or props.get("name") or ""
            tile_west, tile_south, tile_east, tile_north = clipped.bounds
            west, south = project(tile_west / extent, tile_south / extent)
            east, north = project(tile_east / extent, tile_north / extent)
            features.append({
                "type": "Feature",
                "id": f"{col}-{row}-{layer_name}-{index}",
                "bbox": [west, south, east, north],
                "geometry": {"type": clipped.geom_type,
                             "coordinates": transform_points(mapping(clipped)["coordinates"], extent, project)},
                "properties": {"kind": kind, "value": str(value), "name": str(name)},
            })
    return features


def download_tile(template, col, row):
    request = Request(template.format(z=TILE_ZOOM, x=col, y=row), headers={
        "User-Agent": "HeliosEnergyOperations/1.0 (public map details)",
        "Accept": "application/vnd.mapbox-vector-tile, application/x-protobuf, application/octet-stream",
        "Accept-Encoding": "gzip",
    })
    try:
        with urlopen(request, timeout=5) as response:
            raw = response.read(MAX_DOWNLOAD_BYTES + 1)
        if len(raw) > MAX_DOWNLOAD_BYTES:
            raise ValueError("Map tile exceeds the download limit.")
        if raw.startswith(b"\x1f\x8b"):
            raw = unzip_bounded(raw, MAX_MVT_BYTES)
        return normalize_tile(raw, col, row) if raw else []
    except HTTPError as error:
        error.close()
        raise MapUnavailable("The public map provider could not load this area.") from error
    except Exception as error:
        logger.debug("Could not decode public map tile %s/%s/%s", TILE_ZOOM, col, row, exc_info=error)
        raise MapUnavailable("The public map provider could not load this area.") from error


class PublicMapData:
    def __init__(self, root, settings):
        self.template = tile_template(settings)
        self.namespace = "" if self.template == DEFAULT_TILE_URL else sha256(self.template.encode()).hexdigest()[:16] + "-"
        self.local = LocalTileCache(root / "public-map.sqlite3")
        self.shared = SharedTileCache(settings)
        self.workers = ThreadPoolExecutor(max_workers=4, thread_name_prefix="public-map")
        self.locks = [Lock() for _ in range(32)]

    def close(self):
        self.workers.shutdown()
        self.shared.close()

    def _read_local(self, tile_id):
        try:
            return self.local.get(tile_id)
        except sqlite3.Error:
            logger.warning("The workspace map cache could not read a tile.", exc_info=True)
            return None

    def _write_local(self, tile_id, payload, timestamp):
        try:
            self.local.put(tile_id, payload, timestamp)
        except sqlite3.Error:
            logger.warning("The workspace map cache could not save a tile.", exc_info=True)

    def _tile(self, position):
        col, row = position
        tile_id = f"{self.namespace}{TILE_ZOOM}-{col}-{row}"
        with self.locks[hash(tile_id) % len(self.locks)]:
            fresh_after = datetime.now(UTC) - FRESHNESS
            remote = self.shared.call("get", tile_id)
            local = self._read_local(tile_id)
            if remote and (local is None or remote.retrieved_at > local.retrieved_at):
                payload = remote.pack()
                if payload:
                    self._write_local(tile_id, payload, remote.retrieved_at)
            entries = [(tile, storage) for tile, storage in ((remote, "firestore"), (local, "sqlite")) if tile]
            cached, storage = max(entries, key=lambda entry: entry[0].retrieved_at, default=(None, None))
            if cached and cached.retrieved_at >= fresh_after:
                if storage == "sqlite" and self.shared.project:
                    payload = cached.pack()
                    if payload:
                        self.shared.call("put", tile_id, payload, cached.retrieved_at)
                return cached, "cached", storage
            try:
                fetched = CachedTile(download_tile(self.template, col, row), datetime.now(UTC))
            except MapUnavailable:
                return (cached, "stale", storage) if cached else None

            payload = fetched.pack()
            if payload:
                self._write_local(tile_id, payload, fetched.retrieved_at)
                self.shared.call("put", tile_id, payload, fetched.retrieved_at)
            return fetched, "live", "provider"

    def features(self, viewport):
        results = list(self.workers.map(self._tile, viewport.tiles()))
        available = [result for result in results if result]
        if not available:
            raise MapUnavailable("Public map details are temporarily unavailable for this area.")

        statuses = {status for _, status, _ in available}
        stores = {storage for _, _, storage in available}
        features = [feature for tile, _, _ in available for feature in tile.features
                    if viewport.intersects(feature["bbox"])]
        retrieved_at = min(tile.retrieved_at for tile, _, _ in available)
        status = "cached"
        if "stale" in statuses:
            status = "stale"
        elif "live" in statuses:
            status = "live"
        return {
            "type": "FeatureCollection",
            "features": features[:MAX_FEATURES],
            "status": status,
            "storage": next(iter(stores)) if len(stores) == 1 else "mixed",
            "retrievedAt": retrieved_at.isoformat(),
            "partial": len(available) < len(results) or len(features) > MAX_FEATURES,
        }
