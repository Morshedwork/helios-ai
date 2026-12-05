const radians = Math.PI / 180;
const dayMs = 86400000;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const azimuth = (east, north) => (Math.atan2(east, north) / radians + 360) % 360;
const clampCosine = value => Math.max(-1, Math.min(1, value));
const hasEnergy = value => Number.isFinite(value) && value >= 0;

// Half of the summed edge cross products gives the signed area vector of the ring.
// CityGML vertices are local east, north, up in meters. Rings may be open or closed.
function areaVector(ring) {
  const result = [0, 0, 0];
  for (let i = 0; i < ring.length; i++) {
    const [east, north, up] = ring[i];
    const [nextEast, nextNorth, nextUp] = ring[(i + 1) % ring.length];
    result[0] += north * nextUp - up * nextNorth;
    result[1] += up * nextEast - east * nextUp;
    result[2] += east * nextNorth - north * nextEast;
  }
  return result.map(value => value / 2);
}

export function roofFaces(surfaces) {
  const faces = [];
  for (const { id, type, sourceGeometry, vertices, holes = [] } of surfaces) {
    if (type !== 'roof' || vertices.length < 3) continue;
    const outer = areaVector(vertices);
    const outerArea = Math.hypot(...outer);
    if (outerArea < 1e-6) continue;
    const sign = outer[2] < 0 ? -1 : 1;
    const normal = outer.map(value => value * sign / outerArea);
    const cutoutArea = holes.reduce((sum, ring) => sum + Math.abs(dot(areaVector(ring), normal)), 0);
    const areaM2 = outerArea - cutoutArea;
    if (areaM2 < 1e-6) continue;
    const [east, north, up] = normal;
    faces.push({ id, sourceGeometry, areaM2, normal,
      slopeDeg: Math.acos(clampCosine(up)) / radians,
      azimuthDeg: Math.hypot(east, north) < 1e-6 ? null : azimuth(east, north) });
  }
  return faces;
}

// NOAA's fractional-year equations, evaluated at the midpoint of a POWER hour.
// POWER's LST is the 15-degree offset nearest the source point, not civil time.
function sunAtPowerHour(latitude, longitude, resourceLongitude, date, hour) {
  const midpoint = hour + 0.5;
  const year = Number(date.slice(0, 4));
  const yearStart = Date.UTC(year, 0, 1);
  const yearDays = (Date.UTC(year + 1, 0, 1) - yearStart) / dayMs;
  const yearDay = (Date.parse(`${date}T00:00:00Z`) - yearStart) / dayMs;
  const gamma = 2 * Math.PI / yearDays * (yearDay + (midpoint - 12) / 24);
  const sin = Math.sin(gamma), cos = Math.cos(gamma);
  const sin2 = Math.sin(2 * gamma), cos2 = Math.cos(2 * gamma);
  const declination = 0.006918 - 0.399912 * cos + 0.070257 * sin - 0.006758 * cos2
    + 0.000907 * sin2 - 0.002697 * Math.cos(3 * gamma) + 0.001480 * Math.sin(3 * gamma);
  const equationMinutes = 229.18 * (0.000075 + 0.001868 * cos - 0.032077 * sin - 0.014615 * cos2 - 0.040849 * sin2);
  const zoneHours = Math.round(resourceLongitude / 15);
  const trueSolarMinutes = midpoint * 60 + equationMinutes + 4 * longitude - 60 * zoneHours;
  const hourAngle = (trueSolarMinutes / 4 - 180) * radians;
  const phi = latitude * radians;
  const sinDec = Math.sin(declination), cosDec = Math.cos(declination), cosHour = Math.cos(hourAngle);
  return [
    -cosDec * Math.sin(hourAngle),
    Math.cos(phi) * sinDec - Math.sin(phi) * cosDec * cosHour,
    Math.sin(phi) * sinDec + Math.cos(phi) * cosDec * cosHour,
  ];
}

export function roofSolarAtHour(faces, { latitude, longitude, resourceLongitude = longitude, date, hour,
  ghiKwhM2, dniKwhM2, dhiKwhM2 }) {
  const sunVector = sunAtPowerHour(latitude, longitude, resourceLongitude, date, hour);
  const [east, north, up] = sunVector;
  const day = up > 0;
  const hasComponents = hasEnergy(dniKwhM2) && hasEnergy(dhiKwhM2);
  return {
    sunVector,
    sunElevationDeg: Math.asin(clampCosine(up)) / radians,
    sunAzimuthDeg: azimuth(east, north),
    ghiKwhM2: hasEnergy(ghiKwhM2) ? ghiKwhM2 : null,
    faces: faces.map(face => {
      const cosine = clampCosine(dot(face.normal, sunVector));
      const beamProjection = day ? Math.max(0, cosine) : 0;
      const skyViewFraction = (1 + face.normal[2]) / 2;
      // Use reported direct and diffuse components only. GHI alone cannot split them.
      // This first-order model assumes an unobstructed, isotropic sky and omits ground reflection.
      const modeledPlaneKwhM2 = hasComponents ? dniKwhM2 * beamProjection + dhiKwhM2 * skyViewFraction : null;
      return { ...face, incidenceDeg: day ? Math.acos(cosine) / radians : null, beamProjection, modeledPlaneKwhM2 };
    }),
  };
}
