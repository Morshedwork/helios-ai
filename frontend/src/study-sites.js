// Before workspace data arrives, the flight starts over the mapped Setagaya house.
// These are the centroid of OSM way 1541021202 and the Manila study reference.
export const defaultCity = 'Tokyo';
export const studyCoordinates = {
  Tokyo: [35.64552826849089, 139.6539613619096],
  Manila: [14.5727, 120.9915],
};

export function siteCoordinates(city, coordinates) {
  return coordinates ?? studyCoordinates[city] ?? studyCoordinates[defaultCity];
}
