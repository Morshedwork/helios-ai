"""Compute a one-day rooftop solar scenario using geometry traced by Blender."""

import calendar
import json
import logging
import math
import os
import shutil
import subprocess
import tempfile
import threading
from datetime import date
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

from .models import BlenderAnalysis
from .satellite import PERFORMANCE_RATIO


PROJECT = Path(__file__).resolve().parent.parent
SCRIPT = PROJECT / "scripts" / "blender-rooftop.py"
TIMEOUT_SECONDS = 90
GROUND_ALBEDO = .20
RENDER_LOCK = threading.Lock()
LOGGER = logging.getLogger(__name__)


class BlenderAnalysisError(RuntimeError):
    def __init__(self, message, status_code=502):
        super().__init__(message)
        self.status_code = status_code


class RayHour(BaseModel):
    primary_sunlit_fraction: float | None = Field(ge=0, le=1)
    opposite_sunlit_fraction: float | None = Field(ge=0, le=1)


class RayReport(BaseModel):
    blender_version: str = Field(min_length=1, max_length=80)
    samples_per_face: int = Field(gt=0)
    obstruction_count: int = Field(ge=0)
    primary_area_fraction: float = Field(default=.5, gt=0, lt=1)
    hours: list[RayHour] = Field(min_length=24, max_length=24)


def blender_executable():
    override = os.getenv("HELIOS_BLENDER_EXE", "").strip()
    if not override:
        settings = PROJECT / ".env"
        if settings.is_file():
            for line in settings.read_text(encoding="utf-8-sig").splitlines():
                key, _, value = line.partition("=")
                if key.strip() == "HELIOS_BLENDER_EXE":
                    override = value.strip().strip('"\'')
                    break
    if override:
        path = Path(override)
        if path.is_absolute() and path.is_file():
            return path
        raise BlenderAnalysisError("Set HELIOS_BLENDER_EXE to the full path of the Blender executable.", 503)

    on_path = shutil.which("blender")
    if on_path:
        return Path(on_path).resolve()
    if os.name == "nt":
        portable = PROJECT.parent / "Blender" / "blender.exe"
        if portable.is_file():
            return portable
        installations = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Blender Foundation"
        for candidate in sorted(installations.glob("Blender */blender.exe"), reverse=True):
            if candidate.is_file():
                return candidate
    raise BlenderAnalysisError("Blender is unavailable. Install Blender or set HELIOS_BLENDER_EXE, then retry.", 503)


def trace_roof(parameters, runtime):
    executable = blender_executable()
    serialized = json.dumps(parameters, sort_keys=True, allow_nan=False, separators=(",", ":"))
    revision = (executable.stat().st_mtime_ns, SCRIPT.stat().st_mtime_ns)
    return _trace_cached(executable, revision, serialized, Path(runtime).resolve())


@lru_cache(maxsize=32)
def _trace_cached(executable, revision, serialized, runtime):
    """Reuse successful ray coverage for identical geometry, sun directions and worker versions."""
    if not RENDER_LOCK.acquire(blocking=False):
        raise BlenderAnalysisError("A Blender analysis is already running. Retry after it finishes.", 409)
    try:
        with tempfile.TemporaryDirectory(prefix="blender-", dir=runtime) as scratch:
            directory = Path(scratch)
            source, destination = directory / "input.json", directory / "output.json"
            source.write_text(serialized, encoding="utf-8")
            # Pass the Blender process only its runtime environment, without provider credentials.
            names = {"PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "PROGRAMFILES", "PROGRAMDATA", "LANG", "LC_ALL"}
            environment = {key: value for key, value in os.environ.items() if key.upper() in names}
            environment.update({key: scratch for key in ("TMPDIR", "TMP", "TEMP", "BLENDER_USER_RESOURCES")})
            # BVH sampling is serial. Bound Blender's worker pool alongside the interactive 3D viewport.
            environment["OMP_NUM_THREADS"] = "1"
            cmd = [str(executable), "--background", "--factory-startup", "--disable-autoexec", "--threads", "1",
                   "--python-exit-code", "1", "--python", str(SCRIPT), "--", str(source), str(destination)]
            process = subprocess.run(cmd, cwd=directory, env=environment, capture_output=True, stdin=subprocess.DEVNULL,
                                     timeout=TIMEOUT_SECONDS,
                                     creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
            if process.returncode:
                LOGGER.warning("Blender rooftop worker exited with code %s: %s", process.returncode,
                               (process.stderr or process.stdout).decode(errors="replace")[-1200:])
                raise BlenderAnalysisError("Blender could not trace the roof geometry. Retry the analysis.")
            return RayReport.model_validate_json(destination.read_bytes())
    except subprocess.TimeoutExpired as error:
        raise BlenderAnalysisError("Blender took too long to finish. Retry the analysis.", 504) from error
    except (OSError, ValidationError) as error:
        LOGGER.warning("Blender rooftop worker did not produce a usable result: %s", error)
        raise BlenderAnalysisError("Blender did not return a usable roof analysis. Check the Blender installation and retry.") from error
    finally:
        RENDER_LOCK.release()


def sun_position(day, latitude, longitude, hour, synthetic=False):
    """Return the geometric solar direction in east, north, up at the hourly midpoint."""
    # NOAA's fractional-year approximation. NASA POWER timestamps mark the start
    # of the hour in the time zone centered on the nearest 15-degree meridian.
    sample_hour = hour + .5
    year_angle = math.tau * (day.timetuple().tm_yday - 1 + (sample_hour - 12) / 24) / (
        366 if calendar.isleap(day.year) else 365)
    s1, c1 = math.sin(year_angle), math.cos(year_angle)
    s2, c2 = math.sin(2 * year_angle), math.cos(2 * year_angle)
    declination = (.006918 - .399912 * c1 + .070257 * s1 - .006758 * c2 + .000907 * s2
                   - .002697 * math.cos(3 * year_angle) + .00148 * math.sin(3 * year_angle))
    offset = 0.0
    if not synthetic:
        central_meridian = 15 * math.floor((longitude + 7.5) / 15)
        equation_of_time = 229.18 * (.000075 + .001868 * c1 - .032077 * s1 - .014615 * c2 - .040849 * s2)
        offset = equation_of_time + 4 * (longitude - central_meridian)
    angle = math.radians(15 * (sample_hour - 12) + offset / 4)
    latitude = math.radians(latitude)
    sin_lat, cos_lat = math.sin(latitude), math.cos(latitude)
    sin_decl, cos_decl = math.sin(declination), math.cos(declination)
    return (-cos_decl * math.sin(angle), cos_lat * sin_decl - sin_lat * cos_decl * math.cos(angle),
            sin_lat * sin_decl + cos_lat * cos_decl * math.cos(angle))


def beam_and_diffuse(horizontal, up, extraterrestrial):
    """Estimate direct-normal and diffuse-horizontal irradiation for one hour (kWh/m²)."""
    if up < math.cos(math.radians(87)) or horizontal == 0:
        return 0.0, horizontal
    # Erbs hourly diffuse fraction, with a bounded direct-normal component.
    kt = min(1.0, horizontal / (extraterrestrial * max(up, .065)))
    if kt <= .22:
        fraction = 1 - .09 * kt
    elif kt <= .8:
        fraction = .9511 - .1604 * kt + 4.388 * kt**2 - 16.638 * kt**3 + 12.336 * kt**4
    else:
        fraction = .165
    direct = min(extraterrestrial, horizontal * (1 - fraction) / up)
    return direct, max(0.0, horizontal - direct * up)


def analyze_rooftop(property_data, settings: BlenderAnalysis, runtime):
    day = date.fromisoformat(property_data["date"])
    latitude, longitude = property_data["coordinates"]
    source = property_data["source"]
    sun_vectors = [sun_position(day, latitude, longitude, hour, source == "synthetic") for hour in range(24)]
    outlines = {key: property_data[key] for key in ("outline_xy_m", "obstruction_outlines_xy_m")
                if key in property_data}
    rays = trace_roof({**settings.model_dump(), **outlines, "area_m2": property_data["area_m2"],
                       "sun_vectors": [direction if direction[2] > 0 else None for direction in sun_vectors]}, runtime)

    tilt = math.radians(settings.tilt_deg)
    azimuth = math.radians(settings.azimuth_deg)
    sin_tilt, cos_tilt = math.sin(tilt), math.cos(tilt)
    sky_view, ground_view = (1 + cos_tilt) / 2, (1 - cos_tilt) / 2
    plane_east, plane_north = sin_tilt * math.sin(azimuth), sin_tilt * math.cos(azimuth)
    panels = property_data["panel_count"]
    capacity = property_data["capacity_kw"]
    primary_weight = math.floor(panels * rays.primary_area_fraction + .5) / panels if panels else 0
    opposite_weight = 1 - primary_weight
    day_angle = math.tau * (day.timetuple().tm_yday - 1) / 365
    extraterrestrial = 1.367 * (1.00011 + .034221 * math.cos(day_angle) + .00128 * math.sin(day_angle)
                                + .000719 * math.cos(2 * day_angle) + .000077 * math.sin(2 * day_angle))
    hours = []
    for hour, ((east, north, up), ray, horizontal, regional) in enumerate(zip(
            sun_vectors, rays.hours, property_data["irradiation"], property_data["solar_profile"], strict=True)):
        horizontal_projection = plane_east * east + plane_north * north
        primary_incidence = max(0.0, up * cos_tilt + horizontal_projection)
        opposite_incidence = max(0.0, up * cos_tilt - horizontal_projection)
        primary_sunlit = ray.primary_sunlit_fraction if up > 0 and primary_incidence > 1e-7 else None
        opposite_sunlit = ray.opposite_sunlit_fraction if up > 0 and opposite_incidence > 1e-7 else None
        if up > 0 and (ray.primary_sunlit_fraction is None or ray.opposite_sunlit_fraction is None):
            raise BlenderAnalysisError("Blender did not return complete daylight ray coverage. Retry the analysis.")

        direct, diffuse = beam_and_diffuse(horizontal, up, extraterrestrial)
        diffuse_on_roof = diffuse * sky_view + horizontal * GROUND_ALBEDO * ground_view
        primary_beam = direct * primary_incidence * primary_weight
        opposite_beam = direct * opposite_incidence * opposite_weight
        unshaded = (diffuse_on_roof + primary_beam + opposite_beam) * capacity * PERFORMANCE_RATIO
        modeled = (diffuse_on_roof + primary_beam * (primary_sunlit or 0.0)
                   + opposite_beam * (opposite_sunlit or 0.0)) * capacity * PERFORMANCE_RATIO
        hours.append({"hour": hour, "sun_elevation_deg": round(math.degrees(math.asin(max(-1, min(1, up)))), 2),
                      "sun_azimuth_deg": round(math.degrees(math.atan2(east, north)) % 360, 2) % 360 if up > 0 else None,
                      "primary_sunlit_fraction": primary_sunlit, "opposite_sunlit_fraction": opposite_sunlit,
                      "regional_kwh": regional, "unshaded_kwh": round(unshaded, 5), "modeled_kwh": round(modeled, 5)})

    regional, unshaded, modeled = (round(math.fsum(row[key] for row in hours), 5)
                                  for key in ("regional_kwh", "unshaded_kwh", "modeled_kwh"))
    shade_loss = round(unshaded - modeled, 5)
    footprint_area = property_data.get("footprint_area_m2")
    geometry = ("OpenStreetMap building outlines with modeled roof pitch and building heights" if footprint_area is not None
                else "Sample gable and hypothetical nearby buildings")
    roof_surface_area = round(footprint_area / cos_tilt, 2) if footprint_area is not None else property_data["area_m2"]
    return {**settings.model_dump(), "engine": "Blender", "blender_version": rays.blender_version,
            "city": property_data["city"], "date": day.isoformat(), "time_standard": property_data["time_standard"],
            "area_m2": property_data["area_m2"], "resource_source": source, "geometry_source": geometry,
            "footprint_id": property_data.get("footprint_id"), "footprint_area_m2": footprint_area,
            "modeled_roof_area_m2": roof_surface_area, "capacity_kw": capacity,
            "primary_area_fraction": rays.primary_area_fraction, "samples_per_face": rays.samples_per_face,
            "obstruction_count": rays.obstruction_count, "regional_kwh": regional, "unshaded_kwh": unshaded,
            "modeled_kwh": modeled, "shade_loss_kwh": shade_loss,
            "shade_loss_pct": round(100 * shade_loss / unshaded, 2) if unshaded > 0 else None, "hours": hours}
