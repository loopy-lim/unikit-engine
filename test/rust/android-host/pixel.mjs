// Prints "width height", then "#rrggbb" for every "x y" argument of an 8-bit PNG, or one
// FNV-1a checksum of the RGB bytes inside "x y w h" when "--sum" precedes the numbers.
// Usage: node pixel.mjs screenshot.png x y [x y ...]
//        node pixel.mjs screenshot.png --sum x y w h
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';

const args = process.argv.slice(2);
const [file] = args;
let points = args.slice(1);
const sum = points[0] === '--sum';
if (sum) points = points.slice(1);
if (!file || points.length === 0 || points.length % 2 || (sum && points.length !== 4)) {
  console.error('usage: node pixel.mjs image.png x y [x y ...] | image.png --sum x y w h');
  process.exit(2);
}
const png = readFileSync(file);
let offset = 8, width = 0, height = 0, channels = 0;
const idat = [];
while (offset < png.length) {
  const length = png.readUInt32BE(offset);
  const name = png.toString('latin1', offset + 4, offset + 8);
  const data = png.subarray(offset + 8, offset + 8 + length);
  if (name === 'IHDR') {
    width = data.readUInt32BE(0);
    height = data.readUInt32BE(4);
    channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
    if (data[8] !== 8 || data[12] !== 0 || !channels) throw new Error('Unsupported PNG format');
  } else if (name === 'IDAT') {
    idat.push(data);
  }
  offset += 12 + length;
}
const stride = width * channels;
const raw = inflateSync(Buffer.concat(idat));
const lines = [];
for (let y = 0; y < height; y++) {
  const filter = raw[y * (stride + 1)];
  const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
  const prior = lines[y - 1];
  for (let i = 0; i < stride; i++) {
    const a = i >= channels ? line[i - channels] : 0;
    const b = prior ? prior[i] : 0;
    const c = prior && i >= channels ? prior[i - channels] : 0;
    if (filter === 1) line[i] = (line[i] + a) & 255;
    else if (filter === 2) line[i] = (line[i] + b) & 255;
    else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 255;
    else if (filter === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
    }
  }
  lines.push(line);
}
console.log(`${width} ${height}`);
if (sum) {
  const [x, y, w, h] = points.map(Number);
  if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height)) {
    throw new Error(`region ${x},${y} ${w}x${h} outside ${width}x${height}`);
  }
  let hash = 0x811c9dc5;
  for (let row = y; row < y + h; row++) {
    for (let column = x * channels; column < (x + w) * channels; column++) {
      hash = Math.imul(hash ^ lines[row][column], 0x01000193) >>> 0;
    }
  }
  console.log(hash.toString(16).padStart(8, '0'));
  process.exit(0);
}
for (let i = 0; i < points.length; i += 2) {
  const x = Number(points[i]), y = Number(points[i + 1]);
  if (!(x >= 0 && y >= 0 && x < width && y < height)) throw new Error(`point ${x},${y} outside ${width}x${height}`);
  const pixel = lines[y].subarray(x * channels, x * channels + 3);
  console.log('#' + pixel.toString('hex'));
}
