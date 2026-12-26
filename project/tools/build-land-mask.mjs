// build-land-mask.mjs — generator for src/present/land-mask.js, the land/ocean
// lookup behind the dotted birthplace globe.
//
//   npm run landmask:generate   rewrite src/present/land-mask.js
//   npm run landmask:check      exit non-zero when the committed file has drifted
//
// Why a generated mask. The globe wants to know, for roughly 10,000 dots per
// animation frame, whether each one sits on land. Shipping polygons and running
// point-in-polygon per dot per frame is wasteful and ships a 138 KB file;
// instead the polygons are rasterised ONCE, here, onto a 0.5 degree
// equirectangular grid (720 columns x 360 rows) and written out run-length
// encoded, so the runtime lookup is a single array read.
//
// Source: Natural Earth 1:110m Land, tools/data/ne_110m_land.geojson (public
// domain; see tools/data/README.md).
//
// The rasterising rule
//   * A cell is land iff its CENTRE lies inside a land polygon.
//   * Inside = even-odd rule over ALL rings of one Polygon, so a hole (the
//     Caspian Sea is one) is water; land is the union over Polygons.
//   * Boundaries are half-open — a centre exactly on a polygon's west or south
//     edge is inside, one on its east or north edge is outside — so a centre
//     that lands precisely on an edge is decided the same way on every run.
//   * Natural Earth ships its land already cut at +/-180 degrees, so every
//     polygon is worked in the plain (longitude, latitude) plane with no
//     wrapping; coordinates outside -180..180 / -90..90 are refused rather than
//     guessed at. Chukotka, Wrangel Island and Fiji therefore touch the edge
//     of the grid from both sides with no special case.
//   * Antarctica's ring runs along latitude -90 from +180 to -180. A horizontal
//     edge never crosses a row centre (the southernmost centre is -89.75), so
//     it adds nothing, and the two vertical edges at +/-180 make every row
//     below the coast land across the full width.
//
// Determinism. The output is a pure function of the source file and this file:
// no clock, no randomness, and the only arithmetic is IEEE-754 + - * / (plus
// floor, ceil and integer toString), never sin/cos/exp whose last bit differs
// between engines. Two runs, on any machine, write identical bytes — which is
// what lets `--check` and test/present/land-mask.test.js compare byte for byte.
//
// Row encoding. One string per row, north to south. A row is a series of
// two-character base-36 run lengths that alternate ocean, land, ocean, ...,
// always starting with ocean (a row that opens on land starts with "00"), and
// every row sums to 720. An all-ocean row is "k0" (k0 base 36 = 720).

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const COLS = 720;
export const ROWS = 360;
export const RESOLUTION_DEG = 0.5;
export const SOURCE_FILE = new URL('./data/ne_110m_land.geojson', import.meta.url);
export const OUTPUT_FILE = new URL('../src/present/land-mask.js', import.meta.url);

/** Longitude of the centre of column `col`; exact in binary (a multiple of 0.25). */
const centreLng = (col) => -180 + (col + 0.5) * RESOLUTION_DEG;
/** Latitude of the centre of row `row`; exact in binary (a multiple of 0.25). */
const centreLat = (row) => 90 - (row + 0.5) * RESOLUTION_DEG;

/** Yield the ring list of every Polygon in a FeatureCollection / Feature / geometry. */
function* polygonsOf(node) {
  const type = node && node.type;
  if (type === 'FeatureCollection') {
    for (const feature of node.features) yield* polygonsOf(feature);
  } else if (type === 'Feature') {
    yield* polygonsOf(node.geometry);
  } else if (type === 'Polygon') {
    yield node.coordinates;
  } else if (type === 'MultiPolygon') {
    yield* node.coordinates;
  } else {
    throw new Error(`Unsupported GeoJSON node: ${type}`);
  }
}

function checkRing(ring, where) {
  if (!Array.isArray(ring) || ring.length < 4) throw new Error(`${where}: a ring needs at least 4 positions`);
  for (const position of ring) {
    if (!Array.isArray(position) || !Number.isFinite(position[0]) || !Number.isFinite(position[1])) {
      throw new Error(`${where}: position is not [longitude, latitude]`);
    }
    const [lng, lat] = position;
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
      throw new Error(`${where}: position ${lng},${lat} is outside -180..180 / -90..90 (cut the polygon at the antimeridian first)`);
    }
  }
  const first = ring[0], last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) throw new Error(`${where}: ring is not closed`);
}

/** Smallest column whose centre longitude is >= x (COLS when none is). */
function firstColumnAtOrAfter(x) {
  // The closed form lands on the answer or a step either side of it (x + 180
  // rounds); the two loops make the result exact.
  let col = Math.min(COLS, Math.max(0, Math.ceil((x + 180) / RESOLUTION_DEG - 0.5)));
  while (col > 0 && centreLng(col - 1) >= x) col--;
  while (col < COLS && centreLng(col) < x) col++;
  return col;
}

/** Paint one Polygon (all its rings, even-odd) into `grid` by scanline. */
function fillPolygon(grid, rings) {
  const edges = [];
  let top = -Infinity, bottom = Infinity;
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
      if (y1 === y2) continue; // a horizontal edge never crosses a row centre
      edges.push([x1, y1, x2, y2]);
      top = Math.max(top, y1, y2);
      bottom = Math.min(bottom, y1, y2);
    }
  }
  for (let row = 0; row < ROWS; row++) {
    const y = centreLat(row);
    if (y > top || y < bottom) continue;
    const crossings = [];
    // (y1 > y) !== (y2 > y) counts an edge once however a vertex falls on y.
    for (const [x1, y1, x2, y2] of edges) {
      if ((y1 > y) !== (y2 > y)) crossings.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
    }
    crossings.sort((a, b) => a - b);
    // Even-odd: land lies between crossing 0 and 1, 2 and 3, ... — [west, east).
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = firstColumnAtOrAfter(crossings[i]);
      const to = firstColumnAtOrAfter(crossings[i + 1]);
      if (to > from) grid.fill(1, row * COLS + from, row * COLS + to);
    }
  }
}

/**
 * Rasterise GeoJSON land polygons to a COLS x ROWS grid, row-major from the
 * north-west corner: one byte per cell, 1 = land, 0 = ocean.
 */
export function rasterise(geojson) {
  const grid = new Uint8Array(COLS * ROWS);
  let count = 0;
  for (const rings of polygonsOf(geojson)) {
    if (!Array.isArray(rings) || rings.length === 0) throw new Error(`polygon ${count}: no rings`);
    rings.forEach((ring, i) => checkRing(ring, `polygon ${count} ring ${i}`));
    fillPolygon(grid, rings);
    count++;
  }
  if (count === 0) throw new Error('No Polygon geometry found');
  return grid;
}

const token = (run) => run.toString(36).padStart(2, '0');

/** Run-length encode a grid: one string per row (see "Row encoding" above). */
export function encodeRows(grid) {
  if (!(grid instanceof Uint8Array) || grid.length !== COLS * ROWS) throw new Error(`Expected a ${COLS * ROWS}-byte grid`);
  const rows = [];
  for (let row = 0; row < ROWS; row++) {
    let text = '', state = 0, run = 0;
    for (let col = 0; col < COLS; col++) {
      if (grid[row * COLS + col] === state) {
        run++;
      } else {
        text += token(run);
        state ^= 1;
        run = 1;
      }
    }
    rows.push(text + token(run));
  }
  return rows;
}

const SOURCE_LABEL = 'Natural Earth 1:110m Land (ne_110m_land), https://www.naturalearthdata.com/';
const LICENCE_LABEL = 'Public domain (Natural Earth terms of use)';

// The shipped module is these two chunks around the encoded rows. String.raw
// copies them verbatim, so keep them free of backslashes and backticks; the
// only substitutions are the two labels in LAND_MASK_INFO.
const MODULE_HEAD = String.raw`// Generated by npm run landmask:generate. Do not hand-edit.
//
// Land/ocean lookup for the dotted birthplace globe: a 0.5 degree
// equirectangular raster, 720 columns (longitude -180 to 180) by 360 rows
// (latitude 90 to -90). A cell is land when its centre lies inside a Natural
// Earth land polygon. Antarctica and the Arctic ice are land in the source, so
// they are land here; the Caspian Sea (a hole in the Eurasian polygon) is the
// only inland water carved out.
//
// Source:  Natural Earth 1:110m Physical Vectors, Land (ne_110m_land)
//          https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/
//          GeoJSON as mirrored at https://github.com/nvkelso/natural-earth-vector
// Licence: public domain; Natural Earth needs no permission and no credit
//          (https://www.naturalearthdata.com/about/terms-of-use/).
// Rebuilt by project/tools/build-land-mask.mjs from
// project/tools/data/ne_110m_land.geojson; npm run landmask:check fails on drift.
//
// RLE_ROWS holds one string per row, north to south. A row is a series of
// two-character base-36 run lengths alternating ocean, land, ocean, ..., always
// starting with ocean (a row that opens on land starts with "00"); each row
// sums to 720 columns.

export const LAND_MASK_INFO = Object.freeze({
  source: '${SOURCE_LABEL}',
  licence: '${LICENCE_LABEL}',
  resolutionDeg: 0.5,
  cols: 720,
  rows: 360,
});

const RLE_ROWS = [
`;

const MODULE_TAIL = String.raw`];

const COLS = 720;
const ROWS = 360;
const CELLS_PER_DEGREE = 2;

// One byte per cell, 1 = land. Decoded on the first lookup, so importing this
// module costs nothing until the globe actually asks.
let cells = null;

function decode() {
  if (RLE_ROWS.length !== ROWS) throw new Error('land-mask: expected ' + ROWS + ' rows, found ' + RLE_ROWS.length);
  const out = new Uint8Array(COLS * ROWS);
  for (let row = 0; row < ROWS; row++) {
    const runs = RLE_ROWS[row];
    let col = 0;
    for (let i = 0, land = 0; i < runs.length; i += 2, land ^= 1) {
      const next = col + parseInt(runs.slice(i, i + 2), 36);
      if (land) out.fill(1, row * COLS + col, row * COLS + next);
      col = next;
    }
    if (col !== COLS) throw new Error('land-mask: row ' + row + ' covers ' + col + ' columns, expected ' + COLS);
  }
  return out;
}

// True when (lat, lng), in degrees, falls in a land cell. The cell is the one
// containing the point: closed on its north and west edges, so a point exactly
// on a cell edge belongs to the cell to its south / east. Longitude wraps (+180
// is the same meridian as -180, 540 is 180); latitude clamps to -90..90;
// anything that is not a finite number is not land. O(1) per call.
export function isLand(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (cells === null) cells = decode();
  let row = Math.floor((90 - (lat > 90 ? 90 : lat < -90 ? -90 : lat)) * CELLS_PER_DEGREE);
  if (row >= ROWS) row = ROWS - 1;
  let east = (lng + 180) % 360; // degrees east of the antimeridian, wrapped into 0..360
  if (east < 0) east += 360;
  let col = Math.floor(east * CELLS_PER_DEGREE);
  if (col >= COLS) col -= COLS;
  return cells[row * COLS + col] === 1;
}

if (typeof window !== 'undefined') window.LandMask = { isLand, LAND_MASK_INFO };
`;

/** The complete text of src/present/land-mask.js for a GeoJSON land source. */
export function buildLandMaskModule(geojson) {
  const rows = encodeRows(rasterise(geojson));
  return MODULE_HEAD + rows.map((row) => `  '${row}',\n`).join('') + MODULE_TAIL;
}

function main(args) {
  const unknown = args.filter((arg) => arg !== '--check');
  if (unknown.length) {
    process.stderr.write(`Unknown argument(s): ${unknown.join(' ')}\nUsage: node tools/build-land-mask.mjs [--check]\n`);
    return 2;
  }
  const output = buildLandMaskModule(JSON.parse(readFileSync(SOURCE_FILE, 'utf8')));
  if (args.includes('--check')) {
    let committed = null;
    try { committed = readFileSync(OUTPUT_FILE, 'utf8'); } catch { /* a missing file is drift too */ }
    if (committed !== output) {
      process.stderr.write('Land mask drift; run npm run landmask:generate.\n');
      return 1;
    }
    process.stdout.write(`land-mask.js is up to date (${COLS}x${ROWS} cells, ${output.length} bytes).\n`);
    return 0;
  }
  writeFileSync(OUTPUT_FILE, output);
  process.stdout.write(`Wrote src/present/land-mask.js (${COLS}x${ROWS} cells, ${output.length} bytes).\n`);
  return 0;
}

// Importable (the test builds the module in memory); only a direct run touches disk.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
