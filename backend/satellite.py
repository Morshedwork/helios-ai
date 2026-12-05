"""One-day historical regional observations and transparent rooftop estimates."""

import json
import math
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


ENDPOINT = "https://power.larc.nasa.gov/api/temporal/hourly/point"
ARCHIVE = Path(__file__).resolve().parent / "data" / "observations"
PERFORMANCE_RATIO = .80
SITES = {
    "Manila": {"country": "Philippines", "neighborhood": "Malate",
               "coordinates": [14.5727, 120.9915], "name": "Malate Residence",
               "annual_yield_kwh_kwp": 1450, "area_m2": 84},
    "Tokyo": {"country": "Japan", "neighborhood": "Setagaya",
              "coordinates": [35.6464, 139.6532], "name": "Setagaya Residence",
              "annual_yield_kwh_kwp": 1150, "area_m2": 68},
}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent,
                                     prefix=path.name, delete=False) as handle:
        temp = Path(handle.name)
        try:
            json.dump(data, handle, ensure_ascii=False, allow_nan=False)
        except Exception:
            handle.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def decode_nasa(payload, day):
    keys = [day.replace("-", "") + f"{h:02}" for h in range(24)]
    values = payload["properties"]["parameter"]
    metadata = payload["parameters"]
    units = {key: metadata[key]["units"] for key in ("ALLSKY_SFC_SW_DWN", "T2M")}
    header = payload["header"]
    standard = header.get("time_standard", header.get("time-standard", ""))
    if str(standard).upper() != "LST":
        raise ValueError("Observation time standard was not local solar time")
    fill = float(header.get("fill_value", -999))
    irrad = [float(values["ALLSKY_SFC_SW_DWN"][k]) for k in keys]
    temp = [float(values["T2M"][k]) for k in keys]
    if any(not math.isfinite(v) or v == fill for v in irrad + temp):
        raise ValueError("Some hourly observations were missing")
    if min(irrad) < 0:
        raise ValueError("Negative insolation value")
    normalized = units["ALLSKY_SFC_SW_DWN"].lower().replace(" ", "").replace("²", "^2")
    # Each reported sample is a one-hour integral or an hourly average flux.
    if normalized in {"wh/m^2", "wh/m2", "w/m^2", "w/m2", "w-hr/m^2", "w-hr/m2"}:
        factor = 0.001
    elif normalized in {"kw-hr/m^2", "kwh/m^2", "kwh/m2", "kw/m^2", "kw/m2"}:
        factor = 1
    elif normalized in {"mj/m^2", "mj/m2"}:
        factor = 1 / 3.6
    else:
        raise ValueError("Unknown solar resource unit: " + normalized)
    if units["T2M"].lower().strip() not in {"c", "°c", "degc", "celsius"}:
        raise ValueError("Unknown temperature unit")
    return {"irradiation": [v * factor for v in irrad], "temperatures": temp,
            "units": units, "time_standard": "LST", "retrieved_at": now(),
            "source_name": "NASA POWER hourly regional grid", "source": "live",
            "parameter_metadata": {k: metadata[k] for k in units}}


def synthetic(city, reason):
    amplitude = 0.83 if city == "Manila" else 0.74
    sun = [max(0, math.sin((h - 6) * math.pi / 12)) if 6 <= h <= 18 else 0 for h in range(24)]
    return {"irradiation": [round(amplitude * x, 4) for x in sun],
            "temperatures": [round((25 if city == "Manila" else 18) + 6 * x, 1) for x in sun],
            "source": "synthetic", "source_name": "Synthetic clear-sky profile",
            "units": {"ALLSKY_SFC_SW_DWN": "kWh/m² per hour", "T2M": "°C"},
            "time_standard": "LST", "retrieved_at": None, "fallback_reason": reason}


def resource(city, day, cache, fetch):
    lat, lon = SITES[city]["coordinates"]
    url = ENDPOINT + "?" + urlencode({"community": "RE", "parameters": "ALLSKY_SFC_SW_DWN,T2M",
        "longitude": lon, "latitude": lat, "start": day.replace("-", ""), "end": day.replace("-", ""),
        "format": "JSON", "time-standard": "LST"})
    local = Path(cache) / f"{city}-{day}.json"
    for snapshot in (local, ARCHIVE / local.name):
        if not snapshot.is_file():
            continue
        try:
            saved = json.loads(snapshot.read_text(encoding="utf-8-sig"))
            result = decode_nasa(saved["payload"], day)
            return dict(result, source="cached", retrieved_at=saved["retrieved_at"],
                        request_url=saved.get("request_url", url))
        except (KeyError, TypeError, ValueError, OSError):
            pass
    reason = "Historical observations have not been requested."
    if fetch:
        try:
            request = Request(url, headers={"User-Agent": "Helios-Solar-Research/1.0"})
            with urlopen(request, timeout=6) as response:
                payload = json.loads(response.read(1024 * 1024))
            result = decode_nasa(payload, day)
            write_json(local, {"retrieved_at": result["retrieved_at"], "request_url": url, "payload": payload})
            return dict(result, request_url=url)
        except (OSError, TimeoutError, KeyError, TypeError, ValueError, URLError) as error:
            reason = f"NASA POWER unavailable or incomplete ({str(error)[:160]})."
    return dict(synthetic(city, reason), request_url=url)


def assess(data, cache, fetch=True):
    city = data.get("city", "Manila")
    site = SITES[city]
    day = str(data.get("date", "2024-06-15"))
    res = resource(city, day, cache, fetch)
    area = data.get("area_m2", site["area_m2"])
    usable = round(area * 0.75, 2)
    panels = math.floor(usable / 2)
    capacity = round(panels * .40, 2)
    profile = [round(i * capacity * PERFORMANCE_RATIO, 5) for i in res["irradiation"]]
    return {**site, **res, "id": city.lower() + "-01", "city": city, "region": city,
            "name": data.get("name", site["name"]), "date": day, "measurement_date": day,
            "area_m2": area, "usable_area_m2": usable, "panel_count": panels,
            "capacity_kw": capacity, "annual_generation_kwh": round(capacity * site["annual_yield_kwh_kwp"], 2),
            "daily_generation_kwh": round(sum(profile), 4), "solar_profile": profile,
            "household_kwh": data.get("household_kwh", 22), "annual_rent": data.get("annual_rent", 120),
            "retail_price": data.get("retail_price", .24), "battery_kwh": data.get("battery_kwh", 4),
            "annual_basis": "Assumed annual specific yield, independent of the selected day",
            "geometry_source": "Sample building footprint; roof area is a user or demo input",
            "model_basis": "75% usable area; 2 m² per 400 W panel; performance ratio 0.80. Regional horizontal resource; shading, slope and roof orientation unresolved."}
