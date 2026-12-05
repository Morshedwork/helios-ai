const gibs = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const nasa = {name: 'NASA EOSDIS GIBS', url: 'https://nasa-gibs.github.io/gibs-api-docs/'};

export const blueMarbleAsset = '/assets/nasa-blue-marble-mercator.jpg';
export const blueMarbleCredit = {
  name: 'NASA Earth Observatory',
  url: 'https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/',
};
export const osmCredit = {name: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright'};
export const naturalEarthCredit = {name: 'Natural Earth', url: 'https://www.naturalearthdata.com/about/terms-of-use/'};
export const maxMapLatitude = 85.0511287798;

export const mapLayers = {
  streets: {
    name: 'OpenStreetMap streets',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxNativeZoom: 19,
    maxZoom: 21,
    credits: [osmCredit],
    fallback: 'Street tiles unavailable. Showing Natural Earth boundaries and local OpenStreetMap extracts where available.',
  },
  blueMarble: {
    name: 'NASA Blue Marble',
    url: `${gibs}/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg`,
    maxNativeZoom: 8,
    maxZoom: 9,
    credits: [nasa, blueMarbleCredit],
    description: 'August 2004 global composite with terrain and seafloor relief',
    fallback: 'Showing the bundled Blue Marble mosaic where NASA tiles are unavailable.',
  },
  viirs: {
    name: 'NASA / NOAA daily imagery',
    url: `${gibs}/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/{date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpeg`,
    maxNativeZoom: 9,
    maxZoom: 10,
    credits: [nasa, {name: 'NOAA-20 VIIRS', url: 'https://worldview.earthdata.nasa.gov/?l=VIIRS_NOAA20_CorrectedReflectance_TrueColor'}],
    description: 'NOAA-20 VIIRS true color. Clouds and gaps vary by date.',
    fallback: 'Showing the bundled Blue Marble mosaic where daily imagery is unavailable.',
  },
  sentinel: {
    name: 'Copernicus Sentinel-2',
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
    maxNativeZoom: 14,
    maxZoom: 15,
    credits: [{name: 'EOxCloudless by EOX IT Services GmbH', url: 'https://cloudless.eox.at/'}, {name: 'Contains modified Copernicus Sentinel data 2016', url: 'https://cloudless.eox.at/documentation/faq'}],
    description: '2016 cloudless Sentinel-2 mosaic with 10 m source imagery',
    fallback: 'Showing the bundled Blue Marble mosaic where Sentinel-2 tiles are unavailable.',
  },
  gsi: {
    name: 'Japan aerial imagery',
    url: 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg',
    minZoom: 14,
    maxNativeZoom: 18,
    maxZoom: 21,
    bounds: [[24, 122], [46, 146]],
    credits: [{name: 'Geospatial Information Authority of Japan (GSI)', url: 'https://maps.gsi.go.jp/development/ichiran.html'}],
    description: 'Japanese aerial and orthorectified imagery. Acquisition dates vary by area.',
    fallback: 'Showing the bundled Blue Marble mosaic and local map data where aerial tiles are unavailable.',
  },
};

export const publicFeaturesLayer = {
  name: 'Public map features',
  minZoom: 15,
  maxSpan: .08,
  credits: [
    {name: 'OpenFreeMap', url: 'https://openfreemap.org/'},
    {name: '© OpenMapTiles', url: 'https://openmaptiles.org/'},
    osmCredit,
  ],
};

export async function loadPublicFeaturesLayer(signal) {
  const response = await fetch('/api/map/layers', {signal});
  if (!response.ok) throw Error('Map layer catalog unavailable.');
  const {vectors} = await response.json();
  return {...publicFeaturesLayer, ...vectors};
}

export function featureQuery(bounds, maxSpan) {
  const precision = 10000;
  const latitudeLimit = maxMapLatitude * precision;
  const roundDown = coordinate => Math.floor(coordinate * precision + 1e-8);
  const roundUp = coordinate => Math.ceil(coordinate * precision - 1e-8);
  const south = Math.max(-latitudeLimit, roundDown(bounds.getSouth()));
  const north = Math.min(latitudeLimit, roundUp(bounds.getNorth()));
  const west = roundDown(bounds.getWest());
  const east = roundUp(bounds.getEast());
  const limit = maxSpan * precision;
  if (!(north > south && east > west && north - south <= limit && east - west <= limit)) return null;

  const degrees = coordinate => (coordinate / precision).toFixed(4);
  const latitude = coordinate => Math.abs(coordinate) === latitudeLimit
    ? String(Math.sign(coordinate) * maxMapLatitude) : degrees(coordinate);
  const wrap = (longitude, antimeridian) => {
    const turn = 360 * precision;
    const half = turn / 2;
    const normalized = ((longitude + half) % turn + turn) % turn - half;
    return degrees(normalized === -half ? antimeridian * precision : normalized);
  };
  return new URLSearchParams({south: latitude(south), west: wrap(west, -180), north: latitude(north), east: wrap(east, 180)}).toString();
}

export function utcDate(daysAgo = 0) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}
