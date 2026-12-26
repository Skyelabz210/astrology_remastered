// src/present/globe-picker.js — geometry and decisions for the birthplace globe.
//
// Why this exists. The previous globe put one 18 px DOM button per listed city
// on top of the canvas and let the browser's hit-testing decide which one a
// click landed on. With 340 cities that left 178 of the ~270 pins on the
// visible hemisphere underneath another pin: clicking Austin selected Fort
// Cavazos, clicking Fort Liberty selected Durham, and nothing said so — the
// chart was then cast for the wrong coordinates and time zone. A finger tap
// was no better: any movement over 3 px counted as a drag and the tap was
// discarded.
//
// Picking is now decided here, from the same projection the canvas is drawn
// with: the listed place nearest the pointer wins, and when two or more are too
// close together to tell apart the caller is told to ask the person instead of
// guessing. Nothing in this module touches the DOM or React, so every decision
// is unit-tested (test/present/globe-picker.test.js).
//
// View model: { size, yaw, tilt, zoom }.
//   size  — canvas edge in CSS px (the disc is centred in it)
//   yaw   — degrees; the longitude at the centre of the view is -yaw
//   tilt  — degrees; the latitude at the centre of the view is tilt
//   zoom  — 1 … MAX_ZOOM; scales the disc about the view centre

const D2R = Math.PI / 180;
export const EARTH_RADIUS_KM = 6371.0088;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
export const MAX_TILT = 85;
export const RIM_PX = 14;        // gap between the disc and the canvas edge at zoom 1
export const CHOOSER_MAX = 6;    // most places listed in the "nearby places" chooser
export const PICK_MIN_Z = 0.08;  // pins this close to the limb are too foreshortened to pick

// How close a pointer has to be to a pin to count as "on" it, how much
// clearer than the runner-up the nearest pin must be before we trust it
// without asking, and how far a press may move and still be a tap. Fingers are
// bigger and shakier than mouse pointers.
const POINTER = {
  mouse: { radius: 11, gap: 9, slop: 5 },
  pen: { radius: 14, gap: 11, slop: 7 },
  touch: { radius: 22, gap: 14, slop: 12 },
};
export function pointerProfile(type) { return POINTER[type] || POINTER.mouse; }

export function globeRadius(size) { return size / 2 - RIM_PX; }
export function clampZoom(z) { return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : MIN_ZOOM)); }
export function clampTilt(t) { return Math.min(MAX_TILT, Math.max(-MAX_TILT, Number.isFinite(t) ? t : 0)); }
// Longitude wrapped into (-180, 180].
export function wrapLng(l) { const x = (((l + 180) % 360) + 360) % 360 - 180; return x === -180 ? 180 : x; }
// Smallest signed difference b - a in degrees, in (-180, 180].
export function wrapDelta(d) { return wrapLng(d); }
export function sceneRadius(view) { return globeRadius(view.size) * clampZoom(view.zoom); }

// Screen position of a place. z > 0 faces the viewer.
export function project(lat, lng, view) {
  const R = sceneRadius(view), c = view.size / 2;
  const phi = lat * D2R, rotL = (lng + view.yaw) * D2R, T = view.tilt * D2R;
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const x = cp * Math.sin(rotL);
  const z0 = cp * Math.cos(rotL);
  const cT = Math.cos(T), sT = Math.sin(T);
  return { x: c + R * x, y: c - R * (sp * cT - z0 * sT), z: sp * sT + z0 * cT };
}

// The place on Earth under a screen point, or null outside the disc.
export function unproject(px, py, view) {
  const R = sceneRadius(view), c = view.size / 2;
  const nx = (px - c) / R, ny = (c - py) / R;
  const r2 = nx * nx + ny * ny;
  if (!(r2 <= 1)) return null;
  const z = Math.sqrt(1 - r2);
  const T = view.tilt * D2R, cT = Math.cos(T), sT = Math.sin(T);
  const y0 = ny * cT + z * sT;
  const z0 = -ny * sT + z * cT;
  return {
    lat: Math.asin(Math.max(-1, Math.min(1, y0))) / D2R,
    lng: wrapLng(Math.atan2(nx, z0) / D2R - view.yaw),
  };
}

// Great-circle distance in km.
export function distanceKm(a, b) {
  const p1 = a.lat * D2R, p2 = b.lat * D2R;
  const dp = p2 - p1, dl = (b.lng - a.lng) * D2R;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Every place within radiusPx of a screen point, nearest first. Ties keep the
// registry's own order so the result never depends on hash or DOM order.
export function rankPlaces(places, view, point, radiusPx) {
  const out = [];
  for (let i = 0; i < places.length; i++) {
    const p = project(places[i].lat, places[i].lng, view);
    if (p.z < PICK_MIN_Z) continue;
    const d = Math.hypot(p.x - point.x, p.y - point.y);
    if (d <= radiusPx) out.push({ place: places[i], index: i, x: p.x, y: p.y, px: d });
  }
  out.sort((a, b) => a.px - b.px || a.index - b.index);
  return out;
}

// Closest listed place to a spot on Earth, however far away.
export function nearestPlace(places, geo) {
  let best = null;
  for (let i = 0; i < places.length; i++) {
    const km = distanceKm(geo, places[i]);
    if (!best || km < best.km) best = { place: places[i], km };
  }
  return best;
}

// What a tap (or the keyboard reticle) means.
//   { kind: 'select', place }                      — one place is clearly the one meant
//   { kind: 'choose', candidates, more }           — several are too close to tell apart: ask
//   { kind: 'none', geo, nearest }                 — no listed place under the pointer
// It never returns 'select' for anything but the nearest place to the pointer.
export function resolveTap(places, view, point, pointerType = 'mouse', opts = {}) {
  const prof = pointerProfile(pointerType);
  const radius = opts.radius ?? prof.radius;
  const gap = opts.gap ?? prof.gap;
  const ranked = rankPlaces(places, view, point, radius);
  const geo = unproject(point.x, point.y, view);
  if (!ranked.length) {
    return { kind: 'none', geo, nearest: geo ? nearestPlace(places, geo) : null };
  }
  if (ranked.length === 1 || ranked[1].px - ranked[0].px >= gap) {
    return { kind: 'select', place: ranked[0].place, px: ranked[0].px };
  }
  const candidates = ranked.slice(0, CHOOSER_MAX).map((r) => ({
    ...r,
    km: geo ? distanceKm(geo, r.place) : null,
  }));
  return { kind: 'choose', candidates, more: Math.max(0, ranked.length - candidates.length), geo };
}

// What the pointer is currently "on", for the hover readout and ring. An
// ambiguous cluster previews its nearest place and says how many others hide
// beside it, so a click that opens the chooser is never a surprise.
export function previewAt(places, view, point, pointerType = 'mouse') {
  const r = resolveTap(places, view, point, pointerType);
  if (r.kind === 'select') return { place: r.place, others: 0 };
  if (r.kind === 'choose') return { place: r.candidates[0].place, others: r.candidates.length - 1 + r.more };
  return null;
}

// Keyboard equivalent of a tap: what sits under the reticle at the view centre.
export function resolveCentre(places, view, opts = {}) {
  const c = view.size / 2;
  return resolveTap(places, view, { x: c, y: c }, 'touch', { radius: 40, gap: 16, ...opts });
}

// Did a press that ended at `up` count as a tap? Measured from where it began,
// not move-by-move, so a slow drift still counts as a drag and finger jitter
// still counts as a tap.
export function isTap(down, up, pointerType = 'mouse') {
  return Math.hypot(up.x - down.x, up.y - down.y) <= pointerProfile(pointerType).slop;
}

// Drag → rotation, so the surface follows the pointer at the centre of the
// view whatever the zoom (a zoomed-in globe turns proportionally slower).
export function dragDelta(dx, dy, view) {
  const R = sceneRadius(view);
  const cosLat = Math.max(0.25, Math.cos(view.tilt * D2R));
  return { dyaw: dx / (R * cosLat) / D2R, dtilt: dy / R / D2R };
}

// Degrees one keyboard / button nudge turns the globe — finer when zoomed in.
export function nudgeDegrees(view) { return Math.max(3, Math.min(30, 24 / clampZoom(view.zoom))); }

export function centreOn(view, place) {
  return { ...view, yaw: -place.lng, tilt: clampTilt(place.lat) };
}

// Zoom by `factor`, keeping the spot under `point` (if given) under it.
export function zoomAt(view, factor, point) {
  const zoom = clampZoom(view.zoom * factor);
  let next = { ...view, zoom };
  if (zoom === view.zoom || !point) return next;
  const geo = unproject(point.x, point.y, view);
  if (!geo) return next;
  for (let i = 0; i < 12; i++) {
    const now = unproject(point.x, point.y, next);
    if (!now) return { ...view, zoom };
    const dLng = wrapDelta(now.lng - geo.lng), dLat = geo.lat - now.lat;
    if (Math.abs(dLng) < 1e-6 && Math.abs(dLat) < 1e-6) break;
    next = { ...next, yaw: next.yaw + dLng, tilt: clampTilt(next.tilt + dLat) };
  }
  const back = project(geo.lat, geo.lng, next);
  if (Math.hypot(back.x - point.x, back.y - point.y) > 0.75) return { ...view, zoom };
  return next;
}

// Ease `current` toward `target` independent of frame rate. Yaw takes the short
// way round. Returns the new view and whether it has arrived.
export function stepView(current, target, dtMs, tauMs = 110) {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
  const dYaw = wrapDelta(target.yaw - current.yaw);
  const next = {
    ...current,
    yaw: current.yaw + dYaw * k,
    tilt: current.tilt + (target.tilt - current.tilt) * k,
    zoom: current.zoom + (target.zoom - current.zoom) * k,
  };
  const done = Math.abs(wrapDelta(target.yaw - next.yaw)) < 0.01 && Math.abs(target.tilt - next.tilt) < 0.01 && Math.abs(target.zoom - next.zoom) < 0.002;
  return done ? { view: { ...next, yaw: current.yaw + dYaw, tilt: target.tilt, zoom: target.zoom }, done: true } : { view: next, done: false };
}

// ── dotted land ─────────────────────────────────────────────────────────────

const LATTICE_STEPS = [0.5, 1, 1.5, 2, 3, 4];
// Lattice spacing in degrees that puts neighbouring dots ~targetPx apart.
export function latticeStepDeg(view, targetPx = 6.5) {
  const want = targetPx / (sceneRadius(view) * D2R);
  for (const s of LATTICE_STEPS) if (s >= want) return s;
  return LATTICE_STEPS[LATTICE_STEPS.length - 1];
}

// Latitude / longitude window that can be on screen, so a zoomed-in globe
// never walks the whole lattice.
export function visibleWindow(view) {
  const R = sceneRadius(view);
  const v = (view.size / 2) * Math.SQRT2 / R;
  const rho = v >= 1 ? 90 : Math.asin(v) / D2R;
  const latC = view.tilt, lngC = wrapLng(-view.yaw);
  const latMin = Math.max(-90, latC - rho), latMax = Math.min(90, latC + rho);
  let half = 180;
  if (rho < 90 && latMin > -90 && latMax < 90) {
    const ratio = Math.sin(rho * D2R) / Math.max(1e-6, Math.cos(latC * D2R));
    if (ratio < 1) half = Math.asin(ratio) / D2R;
  }
  return { latMin, latMax, lngC, lngHalf: Math.min(180, half) };
}

// Calls cb(x, y, z) once for every lattice dot that is on land, facing the
// viewer and inside the visible window. Rows are equal-spaced in latitude and
// each row's longitude spacing widens toward the poles so dots stay evenly
// spread; alternate rows are staggered half a step. isLand(lat, lng) → bool.
export function forEachLandDot(view, isLand, cb) {
  const step = latticeStepDeg(view);
  const win = visibleWindow(view);
  const R = sceneRadius(view), c = view.size / 2;
  const T = view.tilt * D2R, cT = Math.cos(T), sT = Math.sin(T);
  const rows = Math.round(180 / step);
  const k0 = Math.max(0, Math.floor((win.latMin + 90) / step) - 1);
  const k1 = Math.min(rows - 1, Math.ceil((win.latMax + 90) / step) + 1);
  for (let k = k0; k <= k1; k++) {
    const lat = -90 + step * (k + 0.5);
    const phi = lat * D2R, cp = Math.cos(phi), sp = Math.sin(phi);
    const lngStep = Math.min(180, Math.max(step, Math.round((step / Math.max(0.12, cp)) * 2) / 2));
    const n = Math.max(1, Math.round(360 / lngStep));
    const stagger = (k & 1) ? lngStep / 2 : 0;
    let j0 = 0, j1 = n - 1;
    if (win.lngHalf < 180) {
      j0 = Math.floor((win.lngC - win.lngHalf + 180 - stagger) / lngStep) - 1;
      j1 = Math.ceil((win.lngC + win.lngHalf + 180 - stagger) / lngStep) + 1;
    }
    for (let j = j0; j <= j1; j++) {
      const lng = wrapLng(-180 + stagger + (j + 0.5) * lngStep);
      if (!isLand(lat, lng)) continue;
      const rotL = (lng + view.yaw) * D2R;
      const z0 = cp * Math.cos(rotL);
      const z = sp * sT + z0 * cT;
      if (z < 0.02) continue;
      cb(c + R * cp * Math.sin(rotL), c - R * (sp * cT - z0 * sT), z);
    }
  }
}

export const GlobePicker = {
  EARTH_RADIUS_KM, MIN_ZOOM, MAX_ZOOM, MAX_TILT, CHOOSER_MAX, PICK_MIN_Z,
  pointerProfile, globeRadius, clampZoom, clampTilt, wrapLng, wrapDelta, sceneRadius,
  project, unproject, distanceKm, rankPlaces, nearestPlace, resolveTap, previewAt, resolveCentre,
  isTap, dragDelta, nudgeDegrees, centreOn, zoomAt, stepView,
  latticeStepDeg, visibleWindow, forEachLandDot,
};
if (typeof window !== 'undefined') window.GlobePicker = GlobePicker;
