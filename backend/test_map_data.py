"""Exercise the public map APIs, rendering geometry, and persistent cache paths."""

from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

from fastapi.testclient import TestClient

from . import map_data
from .main import create_app
from .map_cache import CachedTile, FirestoreTileCache


PARIS = {"south": 48.8579, "west": 2.3199, "north": 48.8581, "east": 2.3201}
BUILDING = {
    "type": "Feature",
    "id": "paris-example",
    "bbox": [2.31995, 48.85795, 2.32005, 48.85805],
    "geometry": {"type": "Polygon", "coordinates": [[
        [2.31995, 48.85795], [2.32005, 48.85795], [2.32005, 48.85805], [2.31995, 48.85795],
    ]]},
    "properties": {"kind": "building", "value": "yes", "name": ""},
}


def test_public_map_reuses_saved_features_after_restart(tmp_path, monkeypatch):
    monkeypatch.setenv("HELIOS_FIREBASE_PROJECT_ID", "")
    monkeypatch.delenv("FIRESTORE_EMULATOR_HOST", raising=False)
    mock_download = Mock(return_value=[BUILDING])
    monkeypatch.setattr(map_data, "download_tile", mock_download)

    app = create_app(tmp_path)
    with TestClient(app) as api:
        layers = api.get("/api/map/layers").json()["vectors"]
        assert layers["coverage"] == "global"
        assert layers["minZoom"] == 15
        assert layers["credits"][-1]["name"] == "© OpenStreetMap contributors"
        response = api.get("/api/map/features", params=PARIS)
        assert response.status_code == 200
        first = response.json()
        assert first["features"] == [BUILDING]
        assert first["type"] == "FeatureCollection"
        assert first["status"] == "live"
        assert first["storage"] == "provider"
        assert not first["partial"]
        mock_download.assert_called_once()

    mock_download.side_effect = map_data.MapUnavailable
    with TestClient(create_app(tmp_path)) as api:
        cached = api.get("/api/map/features", params=PARIS).json()
        assert cached["features"] == [BUILDING]
        assert cached["retrievedAt"] == first["retrievedAt"]
        assert cached["status"] == "cached"
        assert cached["storage"] == "sqlite"
        mock_download.assert_called_once()

        too_wide = api.get("/api/map/features", params={**PARIS, "east": 15})
        assert too_wide.status_code == 422
        uncached = api.get("/api/map/features", params={**PARIS, "west": 2.34, "east": 2.3401})
        assert uncached.status_code == 503


def test_stale_shared_cache_is_served_when_provider_fails(tmp_path, monkeypatch):
    now = datetime.now(UTC)
    stale = CachedTile([BUILDING], now - timedelta(days=2))
    mock_download = Mock(side_effect=map_data.MapUnavailable)
    monkeypatch.setattr(map_data, "download_tile", mock_download)
    app = create_app(tmp_path)
    with TestClient(app) as api:
        shared = Mock(side_effect=lambda method, *args: stale if method == "get" else None)
        monkeypatch.setattr(app.state.map_data.shared, "call", shared)
        response = api.get("/api/map/features", params=PARIS)
        assert response.status_code == 200
        result = response.json()
        assert result["features"] == [BUILDING]
        assert result["status"] == "stale"
        assert result["storage"] == "firestore"
        assert result["retrievedAt"] == stale.retrieved_at.isoformat()


def test_firestore_persists_bounded_binary_geojson():
    client = Mock()
    reference = client.collection.return_value.document.return_value
    cache = FirestoreTileCache(client)
    client.collection.assert_called_once_with("publicMapTiles")

    tile_id = "14-8297-5635"
    row = CachedTile([BUILDING], datetime.now(UTC))
    payload = row.pack()
    assert isinstance(payload, bytes)
    cache.put(tile_id, payload, row.retrieved_at)
    client.collection.return_value.document.assert_called_once_with(tile_id)
    reference.set.assert_called_once_with({"features": payload, "retrievedAt": row.retrieved_at}, timeout=3, retry=None)

    reference.get.return_value.exists = True
    reference.get.return_value.to_dict.return_value = {"features": payload, "retrievedAt": row.retrieved_at}
    assert cache.get(tile_id) == row
    reference.get.return_value.to_dict.return_value["features"] = b"invalid gzip"
    assert cache.get(tile_id) is None


def test_antimeridian_view_uses_tiles_at_both_edges():
    viewport = map_data.Viewport(-17.001, 179.999, -17.0, -179.998)
    assert {col for col, _ in viewport.tiles()} == {0, map_data.TILES_PER_AXIS - 1}
    assert viewport.intersects([179.998, -17.001, 180, -17.0005])
    assert viewport.intersects([-180, -17.001, -179.999, -17.0005])
    assert not viewport.intersects([0, -17.001, 1, -17.0005])


def test_mapbox_vector_tile_geometry_is_projected_to_geojson():
    import mapbox_vector_tile

    source = mapbox_vector_tile.encode([
        {"name": "building", "features": [{"geometry": "POLYGON ((200 200, 600 200, 600 600, 200 200))"}]},
        {"name": "transportation", "features": [
            {"geometry": "LINESTRING (100 100, 1000 1000)", "properties": {"class": "rail"}},
            {"geometry": "LINESTRING (300 300, 700 800)", "properties": {"class": "primary"}},
        ]},
        {"name": "waterway", "features": [
            {"geometry": "LINESTRING (100 100, 1000 1000)", "properties": {"class": "river", "name": "Test River"}},
        ]},
    ])
    col, row = map_data.Viewport(**PARIS).tiles()[0]
    features = map_data.normalize_tile(source, col, row)
    assert {feature["properties"]["kind"] for feature in features} == {"building", "highway", "railway", "waterway"}
    for feature in features:
        west, south, east, north = feature["bbox"]
        assert 2.29 < west < east < 2.35
        assert 48.82 < south < north < 48.88
