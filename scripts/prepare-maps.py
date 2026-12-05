"""Compress downloaded OSM ways and Natural Earth boundaries for the local explorer."""
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

assets = Path(__file__).resolve().parents[1] / "frontend/public/assets"
for city in ("manila", "tokyo"):
    source = assets / (city + ".osm")
    if not source.exists():
        continue
    root = ET.parse(source).getroot()
    nodes = {n.get("id"): [round(float(n.get("lat")), 6), round(float(n.get("lon")), 6)] for n in root.findall("node")}
    ways = []
    for way in root.findall("way"):
        tags = {t.get("k"): t.get("v") for t in way.findall("tag")}
        kind = next((key for key in ("building", "highway", "railway", "waterway", "landuse", "leisure", "natural") if key in tags), None)
        if kind:
            coords = [nodes[n.get("ref")] for n in way.findall("nd") if n.get("ref") in nodes]
            if len(coords) >= 2:
                ways.append([kind, tags[kind], tags.get("name:en", tags.get("name","")), coords])
    (assets / (city + ".json")).write_text(json.dumps(ways, separators=(",",":")), encoding="utf-8")
    print(city, len(ways))
world = assets / "world.geojson"
if world.exists():
    data = json.loads(world.read_text(encoding="utf-8-sig"))
    for f in data["features"]:
        f["properties"] = {"name": f["properties"].get("ADMIN",f["properties"].get("name"))}
    world.write_text(json.dumps(data, separators=(",",":")), encoding="utf-8")
