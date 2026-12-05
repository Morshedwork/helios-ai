import { roofFaces, roofSolarAtHour } from './survey-geometry.js';

// Keep individual triangle normals so back-facing triangles clip direct sunlight independently.
export function blockRoofFaces(rawBuilding) {
  const roof = rawBuilding?.roof;
  if (roof?.basis !== 'lidar' || !Array.isArray(roof.vertices) || !Array.isArray(roof.triangles)) return [];
  const surfaces = [];
  for (const triangle of roof.triangles) {
    if (!Array.isArray(triangle) || triangle.length !== 3) return [];
    const vertices = [];
    for (const index of triangle) {
      if (!Number.isInteger(index) || index < 0 || index >= roof.vertices.length) return [];
      const point = roof.vertices[index];
      if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) return [];
      vertices.push(point);
    }
    surfaces.push({type:'roof', vertices});
  }
  return roofFaces(surfaces);
}

// Area is the actual sloped area in m². Return incident kWh/m² for one POWER hour.
export function blockSunlightAtHour(faces, params) {
  if (!Array.isArray(faces) || !faces.length || !params) return null;
  const {latitude, longitude, resourceLongitude=longitude, date, hour, dniKwhM2, dhiKwhM2} = params;
  const longitudes = [longitude,resourceLongitude];
  if (!Number.isFinite(latitude) || Math.abs(latitude)>90 ||
      longitudes.some(v=>!Number.isFinite(v) || Math.abs(v)>180) ||
      !Number.isInteger(hour) || hour<0 || hour>23 ||
      typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      ![dniKwhM2,dhiKwhM2].every(v=>Number.isFinite(v) && v>=0)) return null;
  const day = new Date(date+'T00:00:00Z');
  if (!Number.isFinite(day.valueOf()) || day.toISOString().slice(0,10)!==date) return null;
  if (!faces.every(face=>face && Number.isFinite(face.areaM2) && face.areaM2>0 &&
      Array.isArray(face.normal) && face.normal.length===3 && face.normal.every(Number.isFinite) &&
      face.normal[2]>=0 && Math.abs(Math.hypot(...face.normal)-1)<1e-6)) return null;
  let areaM2=0, incidentKwh=0;
  for (const face of roofSolarAtHour(faces,params).faces) {
    areaM2+=face.areaM2;
    incidentKwh+=face.modeledPlaneKwhM2*face.areaM2;
  }
  const mean=incidentKwh/areaM2;
  return Number.isFinite(mean) ? mean : null;
}
