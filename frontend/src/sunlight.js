// Hourly sun directions in scene coordinates: +x east, +y up, −z north.
// Use the same NOAA fractional-year model and NASA POWER hour convention as the shading worker.
export function siteSunlight(isoDate, [latitude, longitude], synthetic = false) {
  const day = new Date((isoDate || '2024-06-15') + 'T00:00:00Z');
  const year = day.getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const yearLength = (Date.UTC(year + 1, 0, 1) - yearStart) / 86400000;
  const dayIndex = (day.getTime() - yearStart) / 86400000;
  const radians = Math.PI / 180;
  const lat = latitude * radians;
  const meridian = 15 * Math.floor((longitude + 7.5) / 15);
  return Array.from({length: 24}, (_, hour) => {
    const midpoint = hour + .5;
    const gamma = 2 * Math.PI * (dayIndex + (midpoint - 12) / 24) / yearLength;
    const sin = Math.sin(gamma), cos = Math.cos(gamma);
    const sin2 = Math.sin(2 * gamma), cos2 = Math.cos(2 * gamma);
    const declination = .006918 - .399912 * cos + .070257 * sin - .006758 * cos2 +
      .000907 * sin2 - .002697 * Math.cos(3 * gamma) + .00148 * Math.sin(3 * gamma);
    const equation = 229.18 * (.000075 + .001868 * cos - .032077 * sin - .014615 * cos2 - .040849 * sin2);
    const correction = synthetic ? 0 : equation + 4 * (longitude - meridian);
    const hourAngle = (15 * (midpoint - 12) + correction / 4) * radians;
    const cosDecl = Math.cos(declination), sinDecl = Math.sin(declination);
    const noon = cosDecl * Math.cos(hourAngle);
    return {
      x: -cosDecl * Math.sin(hourAngle),
      y: Math.sin(lat) * sinDecl + Math.cos(lat) * noon,
      z: Math.sin(lat) * noon - Math.cos(lat) * sinDecl
    };
  });
}
