// Map the NASA Blue Marble geographic mosaic onto the visible hemisphere.
// Surface coordinates and lighting are cached. Rotation only shifts texture columns.
const TAU = Math.PI * 2;
let texturePromise;
function loadTexture() {
  if (!texturePromise) texturePromise = (async () => {
    const source = new Image();
    source.src = '/assets/earth-surface.jpg';
    await source.decode();
    const sheet = document.createElement('canvas');
    sheet.width = source.naturalWidth;
    sheet.height = source.naturalHeight;
    const brush = sheet.getContext('2d', {willReadFrequently: true});
    brush.drawImage(source, 0, 0);
    return {width: sheet.width, height: sheet.height, pixels: brush.getImageData(0, 0, sheet.width, sheet.height).data};
  })();
  return texturePromise;
}

export async function createGlobeSurface(size) {
  const texture = await loadTexture();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const frame = context.createImageData(size, size);
  const count = size * size;
  const columns = new Uint16Array(count), rowStarts = new Uint32Array(count);
  const diffuse = new Float32Array(count), haze = new Float32Array(count);
  const pixelRuns = [];
  let lastTilt, lastRoll, lastColumn;

  function prepare(tilt, roll) {
    const ct = Math.cos(tilt), st = Math.sin(tilt), cr = Math.cos(roll), sr = Math.sin(roll);
    pixelRuns.length = 0;
    for (let y = 0; y < size; y++) {
      const ny = 1 - 2 * (y + .5) / size;
      const extent = Math.sqrt(1 - ny * ny);
      const start = Math.ceil((1 - extent) * size / 2 - .5);
      const stop = Math.floor((1 + extent) * size / 2 - .5);
      pixelRuns.push([y * size + start, y * size + stop]);
      for (let x = start; x <= stop; x++) {
        const i = y * size + x, nx = 2 * (x + .5) / size - 1;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const east = nx * cr + ny * sr, north = -nx * sr + ny * cr;
        const lat = Math.asin(Math.min(1, Math.max(-1, north * ct + nz * st)));
        const lon = Math.atan2(east, nz * ct - north * st);
        columns[i] = Math.floor((.5 + lon / TAU) * texture.width) % texture.width;
        rowStarts[i] = Math.min(texture.height - 1, Math.floor((.5 - lat / Math.PI) * texture.height)) * texture.width;
        const incidence = -.68 * nx + .43 * ny + .59 * nz;
        diffuse[i] = .32 + .85 * Math.sqrt(Math.max(0, Math.min(1, incidence + .025)));
        haze[i] = .045 + .34 * Math.pow(1 - nz, 3.2);
        frame.data[i * 4 + 3] = Math.round(255 * Math.min(1, (1 - Math.hypot(nx, ny)) * size));
      }
    }
    lastTilt = tilt; lastRoll = roll; lastColumn = undefined;
  }

  return function render(longitude, tilt, roll = 0) {
    // Quantizing the subdegree tilt avoids rebuilding a hemisphere on every animation frame.
    const t = Math.round(tilt * 120) / 120;
    if (lastTilt !== t || lastRoll !== roll) prepare(t, roll);
    const shift = (Math.round(longitude * texture.width / TAU) % texture.width + texture.width) % texture.width;
    if (shift === lastColumn) return canvas;
    const texels = texture.pixels, rgba = frame.data;
    for (const [start, stop] of pixelRuns) for (let i = start; i <= stop; i++) {
      const source = 4 * (rowStarts[i] + (columns[i] + shift) % texture.width);
      const r = texels[source], g = texels[source + 1], b = texels[source + 2];
      const luminance = .2126 * r + .7152 * g + .0722 * b;
      const light = diffuse[i] * (1 - haze[i]), atmosphere = haze[i];
      const j = i * 4;
      rgba[j] = (r * .75 + luminance * .25) * light + 160 * atmosphere;
      rgba[j + 1] = (g * .75 + luminance * .25) * light + 197 * atmosphere;
      rgba[j + 2] = (b * .75 + luminance * .25) * light + 208 * atmosphere;
    }
    context.putImageData(frame, 0, 0);
    lastColumn = shift;
    return canvas;
  };
}
