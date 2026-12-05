"""Store public feature tiles in Firestore and the local workspace cache."""

import gzip
import json
import logging
import os
import sqlite3
from contextlib import closing, suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from io import BytesIO
from threading import Lock
from time import monotonic
from zlib import error as CompressionError


logger = logging.getLogger(__name__)
MAX_CACHE_BYTES = 768 * 1024
MAX_DECODED_BYTES = 12 * 1024 * 1024
LOCAL_TILE_LIMIT = 256
FIRESTORE_COLLECTION = "publicMapTiles"


def unzip_bounded(payload, limit):
    with gzip.GzipFile(fileobj=BytesIO(payload)) as stream:
        content = stream.read(limit + 1)
    if len(content) > limit:
        raise ValueError("Map tile exceeds the size limit.")
    return content


@dataclass(frozen=True)
class CachedTile:
    features: list
    retrieved_at: datetime

    def pack(self):
        content = json.dumps(self.features, separators=(",", ":"), ensure_ascii=False).encode()
        if len(content) <= MAX_DECODED_BYTES:
            packed = gzip.compress(content, compresslevel=5)
            if len(packed) <= MAX_CACHE_BYTES:
                return packed
        return None

    @classmethod
    def unpack(cls, payload, retrieved_at):
        if isinstance(payload, bytes) and len(payload) <= MAX_CACHE_BYTES:
            with suppress(OSError, EOFError, ValueError, CompressionError):
                features = json.loads(unzip_bounded(payload, MAX_DECODED_BYTES))
                if isinstance(features, list) and all(
                    isinstance(feature, dict) and isinstance(feature.get("bbox"), list) and len(feature["bbox"]) == 4
                    for feature in features
                ):
                    return cls(features, retrieved_at)
        return None


class LocalTileCache:
    def __init__(self, path):
        self.path = path
        self.initialized = False
        self.guard = Lock()

    def _initialize(self):
        with self.guard:
            if not self.initialized:
                with closing(sqlite3.connect(self.path)) as connection, connection:
                    connection.execute("""
                        CREATE TABLE IF NOT EXISTS public_tiles (
                            tile_id TEXT PRIMARY KEY, retrieved_at REAL NOT NULL, features BLOB NOT NULL
                        )
                    """)
                self.initialized = True

    def get(self, tile_id):
        self._initialize()
        with closing(sqlite3.connect(self.path)) as connection:
            row = connection.execute(
                "SELECT features, retrieved_at FROM public_tiles WHERE tile_id = ?", (tile_id,)
            ).fetchone()
        if row:
            return CachedTile.unpack(row[0], datetime.fromtimestamp(row[1], UTC))
        return None

    def put(self, tile_id, payload, retrieved_at):
        self._initialize()
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute("""
                INSERT INTO public_tiles VALUES (?, ?, ?)
                ON CONFLICT(tile_id) DO UPDATE SET
                    retrieved_at = excluded.retrieved_at, features = excluded.features
                WHERE excluded.retrieved_at > public_tiles.retrieved_at
            """, (tile_id, retrieved_at.timestamp(), payload))
            connection.execute("""
                DELETE FROM public_tiles WHERE tile_id IN (
                    SELECT tile_id FROM public_tiles ORDER BY retrieved_at DESC LIMIT -1 OFFSET ?
                )
            """, (LOCAL_TILE_LIMIT,))


class FirestoreTileCache:
    def __init__(self, client):
        self.collection = client.collection(FIRESTORE_COLLECTION)

    def get(self, tile_id):
        snapshot = self.collection.document(tile_id).get(timeout=3, retry=None)
        if snapshot.exists:
            data = snapshot.to_dict()
            retrieved_at = data.get("retrievedAt")
            if isinstance(retrieved_at, datetime) and retrieved_at.tzinfo is not None:
                return CachedTile.unpack(data.get("features"), retrieved_at)
        return None

    def put(self, tile_id, payload, retrieved_at):
        self.collection.document(tile_id).set(
            {"features": payload, "retrievedAt": retrieved_at}, timeout=3, retry=None,
        )


class SharedTileCache:
    """Initialize the server SDK only when configured and a map tile is needed."""

    def __init__(self, settings):
        self.project = settings.get("HELIOS_FIREBASE_PROJECT_ID") or (
            "demo-helios" if os.getenv("FIRESTORE_EMULATOR_HOST") else None
        )
        self.database = settings.get("HELIOS_FIRESTORE_DATABASE") or "(default)"
        self.client = None
        self.cache = None
        self.retry_after = 0
        self.guard = Lock()

    def _connect(self):
        with self.guard:
            if self.cache is None:
                from google.cloud import firestore

                self.client = firestore.Client(project=self.project, database=self.database)
                self.cache = FirestoreTileCache(self.client)
        return self.cache

    def call(self, method, *args):
        if not self.project or monotonic() < self.retry_after:
            return None
        try:
            from google.api_core.exceptions import GoogleAPIError
            from google.auth.exceptions import GoogleAuthError
        except ImportError:
            self._unavailable()
            return None
        try:
            return getattr(self._connect(), method)(*args)
        except (GoogleAPIError, GoogleAuthError, ImportError, OSError):
            self._unavailable()
            return None

    def _unavailable(self):
        with self.guard:
            if monotonic() >= self.retry_after:
                logger.warning("Firestore map cache is unavailable. Using the workspace cache for map data.")
                self.retry_after = monotonic() + 30

    def close(self):
        if self.client is not None:
            self.client.close()
