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
from collections import OrderedDict
from contextvars import ContextVar
from datetime import date
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel, Field, ValidationError

from .models import BlenderAnalysis
from .satellite import PERFORMANCE_RATIO
from .survey_roof import dot


PROJECT = Path(__file__).resolve().parent.parent
SCRIPT = PROJECT / "scripts" / "blender-rooftop.py"
TOKYO_COMPONENTS = PROJECT / "frontend" / "public" / "assets" / "nasa-power-tokyo-2024-06-15.json"
TIMEOUT_SECONDS = 90
GROUND_ALBEDO = .20
LOGGER = logging.getLogger(__name__)
MISSION_WAIT = ContextVar("mission_blender_wait", default=None)


class _TraceWorker:
    """Serialize Blender and publish the result before waking any waiting missions."""

    def __init__(self):
        self.ready = threading.Condition()
        self.busy = False
        self.waiting = 0
        self.results = OrderedDict()

    def trace(self, key):
        with self.ready:
            if key not in self.results and (self.busy or self.waiting):
                on_wait = MISSION_WAIT.get()
                if on_wait is None:
                    raise BlenderAnalysisError("A Blender analysis is already running. Retry after it finishes.", 409)
                self.waiting += 1
                try:
                    on_wait()
                    if not self.ready.wait_for(lambda: key in self.results or not self.busy, timeout=TIMEOUT_SECONDS + 15):
                        raise BlenderAnalysisError("The mission timed out waiting for the rooftop analysis worker.", 504)
                finally:
                    self.waiting -= 1
            if key in self.results:
                self.results.move_to_end(key)
                return self.results[key]
            self.busy = True
        try:
            result = _run_trace(*key)
            with self.ready:
                self.results[key] = result
                if len(self.results) > 32:
                    self.results.popitem(last=False)
            return result
        finally:
            with self.ready:
                self.busy = False
                self.ready.notify_all()


TRACE_WORKER = _TraceWorker()


class BlenderAnalysisError(RuntimeError):
    def __init__(self, message, status_code=502):
        super().__init__(message)
        self.status_code = status_code


class RayHour(BaseModel):
    primary_sunlit_fraction: float | None = Field(ge=0, le=1)
    opposite_sunlit_fraction: float | None = Field(ge=0, le=1)
    facet_sunlit_fractions: dict[str,float] | None = None


class RayReport(BaseModel):
    blender_version: str = Field(min_length=1, max_length=80)
    samples_per_face: int = Field(gt=0)
    obstruction_count: int = Field(ge=0)
    primary_area_fraction: float = Field(default=.5, ge=0, le=1)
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
    return TRACE_WORKER.trace((executable, revision, serialized, Path(runtime).resolve()))


def _run_trace(executable, revision, serialized, runtime):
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


def analyze_mission_rooftop(property_data, settings, runtime, on_wait):
    """A mission can wait for an active preview; direct HTTP previews keep their immediate busy response."""
    token = MISSION_WAIT.set(on_wait)
    try:
        return analyze_rooftop(property_data, settings, runtime)
    finally:
        MISSION_WAIT.reset(token)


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


def extraterrestrial_irradiance(day):
    angle = math.tau * (day.timetuple().tm_yday - 1) / 365
    return 1.367 * (1.00011 + .034221*math.cos(angle) + .00128*math.sin(angle)
                    + .000719*math.cos(2*angle) + .000077*math.sin(2*angle))


@lru_cache(maxsize=1)
def archived_components():
    """Read the optional NASA POWER beam and diffuse snapshot in kWh/m² per hour."""
    try:
        data = json.loads(TOKYO_COMPONENTS.read_text(encoding="utf-8"))
        if data["timeStandard"] != "LST" or data["units"] != "kWh/m² per hour":
            return None
        coordinates = data["coordinates"]
        rows = tuple((row["ghiKwhM2"], row["dniKwhM2"], row["dhiKwhM2"]) for row in data["hours"])
        if [row["hour"] for row in data["hours"]] != list(range(24)) or not all(
            math.isfinite(value) and value >= 0 for row in rows for value in row
        ):
            return None
        return data["date"], (coordinates["latitude"], coordinates["longitude"]), rows
    except (OSError, KeyError, TypeError, ValueError):
        return None


def observed_components(prop):
    archive = archived_components()
    if archive is None or prop["source"] not in {"cached", "live"} or prop.get("time_standard") != "LST":
        return None
    day, coordinates, rows = archive
    if prop["date"] != day or tuple(prop.get("resource_coordinates", prop["coordinates"])) != coordinates:
        return None
    if len(prop["irradiation"]) != len(rows) or any(
        not math.isclose(horizontal, recorded, rel_tol=0, abs_tol=1e-6)
        for horizontal, (recorded, _, _) in zip(prop["irradiation"], rows)
    ):
        return None
    return tuple((direct, diffuse) for _, direct, diffuse in rows)


def surveyed_hours(prop, rays=None):
    """Transpose GHI to each occupied face before applying its measured ray fraction."""
    model = prop["roof_model"]
    faces = sorted((s for s in model["surfaces"] if s.get("panel_count",0)),
                   key=lambda s:-s["panel_count"])
    day = date.fromisoformat(prop["date"])
    extraterrestrial = extraterrestrial_irradiance(day)
    components = observed_components(prop)
    hours = []
    for hour, horizontal in enumerate(prop["irradiation"]):
        sun = sun_position(day, *prop["coordinates"], hour, prop["source"]=="synthetic")
        up = sun[2]
        direct, diffuse = components[hour] if components is not None else beam_and_diffuse(horizontal, up, extraterrestrial)
        unshaded = primary = others = primary_fraction = other_beam = other_exposed = 0.0
        for index, face in enumerate(faces):
            normal = face["normal"]
            incidence = max(0., dot(normal, sun)) if up>0 else 0.
            beam = direct*incidence
            sky_view = (1+normal[2])/2
            diffuse_plane = diffuse*sky_view + horizontal*GROUND_ALBEDO*(1-sky_view)
            power = face["panel_count"]*model["module_kw"]*PERFORMANCE_RATIO
            exposed = 1.
            if rays and up>0:
                coverage = rays.hours[hour].facet_sunlit_fractions or {}
                exposed = coverage.get(face["id"])
                if exposed is None or not (0 <= exposed <= 1):
                    raise BlenderAnalysisError("Blender returned incomplete panel coverage on a surveyed roof facet.")
            unshaded += (diffuse_plane+beam)*power
            actual = (diffuse_plane+beam*exposed)*power
            if index==0:
                primary = actual
                primary_fraction = exposed if incidence>0 else None
            else:
                others += actual
                other_beam += beam*power
                other_exposed += beam*power*exposed
        hours.append({"hour":hour, "sun_elevation_deg":round(math.degrees(math.asin(max(-1,min(1,up)))),2),
                      "sun_azimuth_deg":round(math.degrees(math.atan2(sun[0],sun[1]))%360,2)%360 if up>0 else None,
                      "primary_sunlit_fraction":primary_fraction if up>0 and faces else None,
                      "opposite_sunlit_fraction":other_exposed/other_beam if other_beam else None,
                      "regional_kwh":round(horizontal*prop["capacity_kw"]*PERFORMANCE_RATIO,5),
                      "unshaded_kwh":round(unshaded,5), "modeled_kwh":round(primary+others,5),
                      "primary_kwh":round(primary,5), "opposite_kwh":round(others,5)})
    return hours


def survey_profile_version(prop):
    # Earlier saved roofs used a GHI-only decomposition for this same geometry.
    return "survey-poa-v2-nasa" if observed_components(prop) is not None else "survey-poa-v2-erbs"


def fitted_estimate(prop):
    model = prop["roof_model"]
    prop.update(panel_count=model["panel_count"], capacity_kw=round(model["panel_count"]*model["module_kw"],3),
                usable_area_m2=model["usable_area_m2"], area_m2=model["roof_area_m2"])
    hours = surveyed_hours(prop)
    profile = [row["unshaded_kwh"] for row in hours]
    factor = prop["capacity_kw"]*PERFORMANCE_RATIO
    component_source = ("NASA POWER direct and diffuse irradiation" if observed_components(prop) is not None
                        else "an Erbs-derived direct and diffuse split")
    prop.update(survey_profile_version=survey_profile_version(prop),
                plane_irradiation=[round(value/factor,7) if factor else 0 for value in profile],
                regional_solar_profile=[row["regional_kwh"] for row in hours], solar_profile=profile,
                daily_generation_kwh=round(sum(profile),4),
                annual_generation_kwh=round(prop["capacity_kw"]*prop["annual_yield_kwh_kwp"],2),
                model_basis="400 W modules fitted inside mapped roof planes; 0.25 m perimeter setback, 0.04 m spacing. "
                            f"Hourly roof-plane solar irradiation uses regional GHI, {component_source}, an isotropic sky and 0.80 performance ratio. "
                            "The Blender trace separately estimates direct-beam shading.")
    return prop


def analyze_rooftop(property_data, settings: BlenderAnalysis, runtime):
    day = date.fromisoformat(property_data["date"])
    latitude, longitude = property_data["coordinates"]
    source = property_data["source"]
    sun_vectors = [sun_position(day, latitude, longitude, hour, source == "synthetic") for hour in range(24)]
    if "roof_model" in property_data:
        model = property_data["roof_model"]
        geometry = {"surfaces":model["surfaces"], "panel_layout":model["panel_layout"],
                    "neighbors":model.get("neighbors",[]) if settings.nearby_obstructions else []}
        rays = trace_roof({"survey_geometry":geometry,"nearby_obstructions":settings.nearby_obstructions,
                           "sun_vectors":[v if v[2]>0 else None for v in sun_vectors]}, runtime)
        hours = surveyed_hours(property_data, rays)
        totals = {key:round(sum(row[key] for row in hours),5) for key in ("regional_kwh","unshaded_kwh","modeled_kwh")}
        loss = round(totals["unshaded_kwh"]-totals["modeled_kwh"],5)
        roofs = [s for s in model["surfaces"] if s["kind"]=="roof"]
        primary = max(roofs,key=lambda s:s["panel_count"])
        return {**totals,"engine":"Blender","blender_version":rays.blender_version,"city":property_data["city"],
                "date":day.isoformat(),"time_standard":property_data["time_standard"],"resource_source":source,
                "geometry_source":property_data["geometry_source"],"building_id":model["building_id"],
                "orientation_basis":"Mapped roof planes; first group is the facet with the most fitted panels",
                "tilt_deg":primary["tilt_deg"],"azimuth_deg":primary["azimuth_deg"],
                "nearby_obstructions":settings.nearby_obstructions,"obstruction_count":rays.obstruction_count,
                "area_m2":model["roof_area_m2"],"modeled_roof_area_m2":model["roof_area_m2"],
                "footprint_id":property_data["footprint_id"],"footprint_area_m2":property_data["footprint_area_m2"],
                "capacity_kw":property_data["capacity_kw"],"primary_area_fraction":primary["area_m2"]/sum(s["area_m2"] for s in roofs),
                "modeled_primary_panels":primary["panel_count"],"modeled_opposite_panels":model["panel_count"]-primary["panel_count"],
                "samples_per_face":rays.samples_per_face,"samples_per_panel":9,"shade_loss_kwh":loss,
                "shade_loss_pct":round(100*loss/totals["unshaded_kwh"],2) if totals["unshaded_kwh"] else None,"hours":hours}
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
    extraterrestrial = extraterrestrial_irradiance(day)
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
        primary_yield = (diffuse_on_roof * primary_weight + primary_beam * (primary_sunlit or 0.0)) * capacity * PERFORMANCE_RATIO
        opposite_yield = (diffuse_on_roof * opposite_weight + opposite_beam * (opposite_sunlit or 0.0)) * capacity * PERFORMANCE_RATIO
        modeled = primary_yield + opposite_yield
        hours.append({"hour": hour, "sun_elevation_deg": round(math.degrees(math.asin(max(-1, min(1, up)))), 2),
                      "sun_azimuth_deg": round(math.degrees(math.atan2(east, north)) % 360, 2) % 360 if up > 0 else None,
                      "primary_sunlit_fraction": primary_sunlit, "opposite_sunlit_fraction": opposite_sunlit,
                      "regional_kwh": regional, "unshaded_kwh": round(unshaded, 5), "modeled_kwh": round(modeled, 5),
                      "primary_kwh": round(primary_yield, 5), "opposite_kwh": round(opposite_yield, 5)})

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
            "modeled_primary_panels": round(panels * primary_weight), "modeled_opposite_panels": round(panels * opposite_weight),
            "obstruction_count": rays.obstruction_count, "regional_kwh": regional, "unshaded_kwh": unshaded,
            "modeled_kwh": modeled, "shade_loss_kwh": shade_loss,
            "shade_loss_pct": round(100 * shade_loss / unshaded, 2) if unshaded > 0 else None, "hours": hours}
