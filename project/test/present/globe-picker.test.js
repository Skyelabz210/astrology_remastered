// test/present/globe-picker.test.js — how the birthplace globe decides which
// place a click, tap or key press means.
//
// The bug this suite exists for: the old globe let the browser hit-test 340
// overlapping 18 px buttons, so clicking Austin selected Fort Cavazos and
// clicking Fort Liberty selected Durham — silently. Everything below is about
// making that impossible: the nearest listed place wins, and a spot where the
// choice cannot be told apart from pixels alone is reported as a question
// ("choose"), never answered with a guess.

import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as GP from "../../src/present/globe-picker.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

function loadCities() {
  const sb = { window: {} };
  vm.createContext(sb);
  vm.runInContext(readFileSync(join(ROOT, "cities.jsx"), "utf8"), sb, { filename: "cities.jsx" });
  const { CITIES, cityKey } = vm.runInContext("({ CITIES, cityKey })", sb);
  return CITIES.map((c) => ({ key: cityKey(c), name: c.name, region: c.region, lat: c.lat, lng: c.lng }));
}

const near = (a, b, eps) => Math.abs(a - b) <= eps;

export async function run() {
  const rows = [];
  const t = (name, ok, detail = "") => rows.push({ name, ok: !!ok, detail });
  const places = loadCities();
  const find = (name, region) => places.find((p) => p.name === name && p.region === region);
  t("sanity: the registry is loaded", places.length > 300, `${places.length} places`);

  const SIZE = 500;
  const viewOn = (place, zoom = 1, size = SIZE) => GP.centreOn({ size, yaw: 0, tilt: 0, zoom }, place);

  // ── projection ────────────────────────────────────────────────────────
  {
    const v = { size: SIZE, yaw: 79, tilt: 35, zoom: 1 };
    const c = GP.project(35, -79, v);
    t("the view centre (lat = tilt, lng = -yaw) projects to the middle of the canvas",
      near(c.x, SIZE / 2, 1e-9) && near(c.y, SIZE / 2, 1e-9) && near(c.z, 1, 1e-9), JSON.stringify(c));
    let worst = 0, n = 0;
    for (let yaw = -170; yaw <= 170; yaw += 55) for (let tilt = -80; tilt <= 80; tilt += 40) for (const zoom of [1, 2.5, 6]) {
      const view = { size: SIZE, yaw, tilt, zoom };
      for (let lat = -80; lat <= 80; lat += 20) for (let lng = -180; lng < 180; lng += 30) {
        const p = GP.project(lat, lng, view);
        if (p.z < 0.05) continue;
        const u = GP.unproject(p.x, p.y, view);
        if (!u) { worst = Infinity; continue; }
        const dl = Math.abs(GP.wrapDelta(u.lng - lng)) * Math.cos(lat * Math.PI / 180);
        worst = Math.max(worst, Math.abs(u.lat - lat), dl); n++;
      }
    }
    t("unproject inverts project on every visible point, at every zoom and tilt", worst < 1e-6 && n > 500, `worst error ${worst}° over ${n} points`);
    t("a point outside the disc has no place under it", GP.unproject(2, 2, v) === null);
    t("the far side of the globe is not pickable (z < 0)", GP.project(-35, 101, v).z < 0);
  }

  // ── distance / wrap ───────────────────────────────────────────────────
  {
    const d = GP.distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 90 });
    t("a quarter of the equator is ~10,008 km", near(d, 10007.54, 1), `${d}`);
    t("distance across the antimeridian takes the short way",
      GP.distanceKm({ lat: 10, lng: 179 }, { lat: 10, lng: -179 }) < 250);
    t("wrapLng maps into (-180, 180]", GP.wrapLng(190) === -170 && GP.wrapLng(-190) === 170 && GP.wrapLng(180) === 180 && GP.wrapLng(-180) === 180 && GP.wrapLng(540) === 180);
  }

  // ── THE regression: a tap on a place never selects a different place ───
  {
    // The measured bug at the app's opening view (Fort Liberty centred, zoom 1).
    const start = viewOn(find("Fort Liberty (Bragg)", "NC"));
    const cases = [["Austin", "TX"], ["San Antonio", "TX"], ["Dallas", "TX"], ["Houston", "TX"], ["Durham", "NC"], ["Raleigh", "NC"], ["Fort Liberty (Bragg)", "NC"], ["Nashville", "TN"]];
    for (const [name, region] of cases) {
      const target = find(name, region);
      const view = viewOn(target);            // bring it to the middle so it is surely on the visible side
      const p = GP.project(target.lat, target.lng, view);
      for (const type of ["mouse", "touch"]) {
        const r = GP.resolveTap(places, view, { x: p.x, y: p.y }, type);
        const ok = (r.kind === "select" && r.place.key === target.key) || (r.kind === "choose" && r.candidates[0].place.key === target.key);
        t(`${type} tap dead-centre on ${name}, ${region}: selects it, or lists it first when it is ambiguous`, ok, JSON.stringify({ kind: r.kind, got: r.place && r.place.key, first: r.candidates && r.candidates[0].place.key }));
      }
    }
    t("sanity: the opening view really is crowded (many pins within a fingertip of another)",
      places.filter((pl) => { const v = start; const p = GP.project(pl.lat, pl.lng, v); return p.z > 0.2 && GP.rankPlaces(places, v, p, 11).length > 1; }).length > 40);
  }

  // Exhaustive: for EVERY place, in several views, a tap exactly on it must
  // never come back as a different place being chosen outright.
  {
    let checked = 0, wrongSelect = 0, notFirst = 0, ambiguous = 0, firstWrong = "";
    for (const zoom of [1, 2, 4]) {
      for (const target of places) {
        const view = viewOn(target, zoom);
        const p = GP.project(target.lat, target.lng, view);
        const r = GP.resolveTap(places, view, { x: p.x, y: p.y }, "mouse");
        checked++;
        if (r.kind === "select" && r.place.key !== target.key) { wrongSelect++; firstWrong ||= `${target.key} → ${r.place.key}`; }
        else if (r.kind === "choose") { ambiguous++; if (r.candidates[0].place.key !== target.key) { notFirst++; firstWrong ||= `${target.key} listed after ${r.candidates[0].place.key}`; } }
        else if (r.kind === "none") { wrongSelect++; firstWrong ||= `${target.key} → none`; }
      }
    }
    t(`all ${checked} place × zoom taps: none selects a different place or misses`, wrongSelect === 0, `${wrongSelect} wrong; first: ${firstWrong}`);
    t("…and in every ambiguous case the tapped place is the first one offered", notFirst === 0, `${notFirst} not first of ${ambiguous} ambiguous; ${firstWrong}`);
  }

  // Zooming in separates what zoom 1 cannot: Austin and San Antonio are 1.5° apart.
  {
    const austin = find("Austin", "TX"), sa = find("San Antonio", "TX");
    const mid = { lat: (austin.lat + sa.lat) / 2, lng: (austin.lng + sa.lng) / 2 };
    const at = (zoom, pl) => { const v = viewOn(mid, zoom); const p = GP.project(pl.lat, pl.lng, v); return GP.resolveTap(places, v, { x: p.x, y: p.y }, "mouse"); };
    const lo = at(1, austin), hi = at(5, austin);
    t("at zoom 1 a tap on Austin is a question, not a guess", lo.kind === "choose", lo.kind);
    t("at zoom 5 the same tap selects Austin outright", hi.kind === "select" && hi.place.key === austin.key, JSON.stringify(hi.kind));
    const hi2 = at(5, sa);
    t("…and San Antonio just as cleanly", hi2.kind === "select" && hi2.place.key === sa.key, JSON.stringify(hi2.kind));
  }

  // Places that are the same spot for practical purposes (a base and its town) always ask.
  {
    const hood = find("Fort Cavazos (Hood)", "TX"), killeen = find("Killeen", "TX");
    const view = viewOn(hood, GP.MAX_ZOOM);
    const p = GP.project(hood.lat, hood.lng, view);
    const r = GP.resolveTap(places, view, { x: p.x, y: p.y }, "mouse");
    const keys = r.kind === "choose" ? r.candidates.map((c) => c.place.key) : [];
    t("Fort Cavazos and Killeen (~5 km apart) are offered together even at maximum zoom", r.kind === "choose" && keys.includes(hood.key) && keys.includes(killeen.key), JSON.stringify(keys));
    t("the chooser reports a distance for each candidate", r.kind === "choose" && r.candidates.every((c) => Number.isFinite(c.km)));
    t("the chooser never lists more than CHOOSER_MAX", r.kind !== "choose" || r.candidates.length <= GP.CHOOSER_MAX);
  }

  // ── empty spots ───────────────────────────────────────────────────────
  {
    const view = { size: SIZE, yaw: 150, tilt: 0, zoom: 1 };             // mid-Pacific
    const r = GP.resolveTap(places, view, { x: SIZE / 2, y: SIZE / 2 }, "touch");
    t("a tap on open ocean selects nothing", r.kind === "none");
    t("…but reports where the nearest listed place is", r.nearest && r.nearest.place && r.nearest.km > 1000, JSON.stringify(r.nearest && r.nearest.km));
    const out = GP.resolveTap(places, view, { x: 3, y: 3 }, "mouse");
    t("a tap outside the disc selects nothing and has no location", out.kind === "none" && out.geo === null && out.nearest === null);
  }

  // ── tap vs drag ───────────────────────────────────────────────────────
  {
    t("a mouse that moves 3 px is still a tap", GP.isTap({ x: 10, y: 10 }, { x: 12, y: 12 }, "mouse"));
    t("a mouse that moves 9 px is a drag", !GP.isTap({ x: 10, y: 10 }, { x: 16, y: 17 }, "mouse"));
    t("a fingertip that wobbles 9 px is still a tap (the old 3 px rule threw these away)", GP.isTap({ x: 10, y: 10 }, { x: 16, y: 16 }, "touch"));
    t("a finger that moves 20 px is a drag", !GP.isTap({ x: 10, y: 10 }, { x: 10, y: 30 }, "touch"));
    t("unknown pointer types fall back to the mouse profile", GP.pointerProfile("???").slop === GP.pointerProfile("mouse").slop);
    t("fingers get a larger target than mice", GP.pointerProfile("touch").radius > GP.pointerProfile("mouse").radius);
  }

  // ── drag → rotation keeps the surface under the pointer ──────────────
  {
    for (const zoom of [1, 3]) for (const tilt of [0, 40]) {
      const view = { size: SIZE, yaw: 20, tilt, zoom };
      const geo = GP.unproject(SIZE / 2, SIZE / 2, view);
      const { dyaw, dtilt } = GP.dragDelta(30, 0, view);
      const moved = { ...view, yaw: view.yaw + dyaw, tilt: GP.clampTilt(view.tilt + dtilt) };
      const p = GP.project(geo.lat, geo.lng, moved);
      t(`a 30 px horizontal drag at the centre moves the surface ~30 px (zoom ${zoom}, tilt ${tilt}°)`, near(p.x - SIZE / 2, 30, 1.0) && near(p.y - SIZE / 2, 0, 2.5), `moved ${p.x - SIZE / 2}, ${p.y - SIZE / 2}`);
    }
    const v = { size: SIZE, yaw: 0, tilt: 0, zoom: 1 };
    const d = GP.dragDelta(0, 40, v);
    t("dragging down shows more of the north (tilt increases)", d.dtilt > 0 && d.dyaw === 0);
    t("zooming in slows the turn (finer control)", GP.dragDelta(50, 0, { ...v, zoom: 4 }).dyaw < GP.dragDelta(50, 0, v).dyaw / 3);
  }

  // ── zoom ──────────────────────────────────────────────────────────────
  {
    const v = { size: SIZE, yaw: 90, tilt: 30, zoom: 1 };
    t("zoom is clamped to [MIN_ZOOM, MAX_ZOOM]", GP.zoomAt(v, 100).zoom === GP.MAX_ZOOM && GP.zoomAt(v, 0.001).zoom === GP.MIN_ZOOM);
    t("non-finite zoom falls back to 1", GP.clampZoom(NaN) === 1 && GP.clampZoom(undefined) === 1);
    let worst = 0, n = 0;
    for (const pt of [{ x: 250, y: 250 }, { x: 330, y: 200 }, { x: 180, y: 300 }, { x: 260, y: 140 }]) {
      const before = GP.unproject(pt.x, pt.y, v);
      for (const f of [1.5, 2.5, 4]) {
        const z = GP.zoomAt(v, f, pt);
        const back = GP.project(before.lat, before.lng, z);
        worst = Math.max(worst, Math.hypot(back.x - pt.x, back.y - pt.y)); n++;
      }
    }
    t("zooming at a point keeps the place under the pointer under the pointer (< 1 px)", worst < 1, `worst ${worst}px over ${n}`);
    const out = GP.zoomAt(v, 2, { x: 2, y: 2 });
    t("zooming at a point outside the disc zooms about the centre instead", out.zoom === 2 && out.yaw === v.yaw && out.tilt === v.tilt);
  }

  // ── easing ────────────────────────────────────────────────────────────
  {
    let cur = { size: SIZE, yaw: 170, tilt: 0, zoom: 1 };
    const target = { ...cur, yaw: -170, tilt: 40, zoom: 3 };
    let steps = 0, done = false;
    const path = [];
    while (!done && steps < 600) { const r = GP.stepView(cur, target, 16); cur = r.view; done = r.done; path.push(cur.yaw); steps++; }
    t("easing arrives at the target view", done && cur.yaw === 170 + GP.wrapDelta(-170 - 170) && cur.tilt === 40 && cur.zoom === 3, JSON.stringify(cur));
    t("easing takes the short way round the antimeridian", path.every((y) => y >= 170 - 1e-9), `min yaw ${Math.min(...path)}`);
    t("easing is frame-rate independent", (() => {
      const a = GP.stepView({ size: SIZE, yaw: 0, tilt: 0, zoom: 1 }, { size: SIZE, yaw: 40, tilt: 0, zoom: 1 }, 32).view.yaw;
      let b = { size: SIZE, yaw: 0, tilt: 0, zoom: 1 };
      for (let i = 0; i < 2; i++) b = GP.stepView(b, { size: SIZE, yaw: 40, tilt: 0, zoom: 1 }, 16).view;
      return near(a, b.yaw, 1e-9);
    })());
  }

  // ── keyboard reticle ──────────────────────────────────────────────────
  {
    const target = find("Houston", "TX");
    const view = viewOn(target, 4);
    const r = GP.resolveCentre(places, view);
    t("the keyboard reticle at the view centre finds the place centred there", (r.kind === "select" && r.place.key === target.key) || (r.kind === "choose" && r.candidates[0].place.key === target.key), JSON.stringify(r.kind));
    const empty = GP.resolveCentre(places, { size: SIZE, yaw: 150, tilt: 0, zoom: 1 });
    t("…and reports nothing over open ocean", empty.kind === "none");
    t("nudges are finer when zoomed in", GP.nudgeDegrees({ size: SIZE, yaw: 0, tilt: 0, zoom: 6 }) < GP.nudgeDegrees({ size: SIZE, yaw: 0, tilt: 0, zoom: 1 }));
  }

  // ── preview ───────────────────────────────────────────────────────────
  {
    const hood = find("Fort Cavazos (Hood)", "TX");
    const view = viewOn(hood, 1);
    const p = GP.project(hood.lat, hood.lng, view);
    const pv = GP.previewAt(places, view, p, "mouse");
    t("hovering a crowded spot previews the nearest place and says others are beside it", pv && pv.place.key && pv.others > 0, JSON.stringify(pv && pv.others));
    t("hovering open ocean previews nothing", GP.previewAt(places, { size: SIZE, yaw: 150, tilt: 0, zoom: 1 }, { x: 250, y: 250 }, "mouse") === null);
  }

  // ── poles and the antimeridian do not produce NaN ─────────────────────
  {
    let bad = 0;
    for (const tilt of [-85, 85]) for (const zoom of [1, 6]) {
      const view = { size: SIZE, yaw: 0, tilt, zoom };
      for (const pl of places) { const p = GP.project(pl.lat, pl.lng, view); if (![p.x, p.y, p.z].every(Number.isFinite)) bad++; }
      const w = GP.visibleWindow(view);
      if (![w.latMin, w.latMax, w.lngC, w.lngHalf].every(Number.isFinite)) bad++;
    }
    t("no NaN anywhere at the poles, at any zoom", bad === 0, `${bad} bad`);
    const a = find("Honolulu", "HI");
    const view = { size: SIZE, yaw: -a.lng, tilt: a.lat, zoom: 1 };
    const p = GP.project(a.lat, a.lng, view);
    t("a place on the far side of the date line centres correctly", near(p.x, SIZE / 2, 1e-6) && near(p.y, SIZE / 2, 1e-6));
  }

  // ── dotted land ───────────────────────────────────────────────────────
  {
    // A stand-in mask: everything between 20°N and 50°N, 120°W and 60°W is "land".
    const box = (lat, lng) => lat >= 20 && lat <= 50 && lng >= -120 && lng <= -60;
    const view = { size: SIZE, yaw: 90, tilt: 35, zoom: 1 };
    const pts = [];
    GP.forEachLandDot(view, box, (x, y, z) => pts.push([x, y, z]));
    t("land dots are produced for land that faces the viewer", pts.length > 50, `${pts.length}`);
    t("every land dot faces the viewer and lies inside the disc", pts.every(([x, y, z]) => z >= 0.02 && Math.hypot(x - SIZE / 2, y - SIZE / 2) <= GP.sceneRadius(view) + 1e-6));
    const behind = [];
    GP.forEachLandDot({ ...view, yaw: -90 }, box, (x, y, z) => behind.push(z));
    t("no dots are drawn for land on the far side", behind.length === 0, `${behind.length}`);
    // Spacing: each dot's nearest neighbour is a readable distance away at every zoom.
    for (const zoom of [1, 3, 6]) {
      const v = { size: SIZE, yaw: 90, tilt: 35, zoom };
      const all = [];
      GP.forEachLandDot(v, () => true, (x, y) => all.push([x, y]));
      const centre = all.filter(([x, y]) => Math.hypot(x - SIZE / 2, y - SIZE / 2) < 70);
      const nn = centre.map(([x, y]) => Math.min(...all.filter(([a, b]) => a !== x || b !== y).map(([a, b]) => Math.hypot(a - x, b - y)))).sort((a, b) => a - b);
      const med = nn[Math.floor(nn.length / 2)];
      t(`dot spacing stays readable at zoom ${zoom} (median nearest-neighbour ${med && med.toFixed(1)} px)`, centre.length > 10 && med >= 3 && med <= 14, `${centre.length} dots, median ${med}`);
    }
    let count = 0;
    GP.forEachLandDot({ size: SIZE, yaw: 90, tilt: 35, zoom: 6 }, () => true, () => { count++; });
    t("a zoomed-in view only walks the visible window (bounded work per frame)", count < 20000, `${count} dots`);
    count = 0;
    GP.forEachLandDot({ size: SIZE, yaw: 0, tilt: 0, zoom: 1 }, () => true, () => { count++; });
    t("a full-globe view stays under 12,000 dots per frame", count < 12000, `${count} dots`);
    t("lattice step shrinks as zoom grows", GP.latticeStepDeg({ size: SIZE, yaw: 0, tilt: 0, zoom: 6 }) < GP.latticeStepDeg({ size: SIZE, yaw: 0, tilt: 0, zoom: 1 }));
  }

  // ── characterisation: the globe this replaced ─────────────────────────
  //
  // The old globe was one 18 px <button> per city, laid over each other in the
  // order of the CITIES table. The browser gives a click to the topmost box under
  // the cursor, and with equal z-index that is the LAST one in DOM order. This is
  // that behaviour, written down with the old projection verbatim (R = size/2 - 14,
  // centre = middle of the canvas, hit box 18 px, pointer-events only for z > 0),
  // so the failure the redesign fixes stays on record — and so the comparison
  // below is made at the very view people were given (Fort Liberty selected).
  {
    const oldProject = (c, yaw, tilt, size) => {
      const R = size / 2 - 14, cx = size / 2, cy = size / 2;
      const rotL = ((c.lng + yaw) * Math.PI) / 180, phi = (c.lat * Math.PI) / 180;
      const cosT = Math.cos((tilt * Math.PI) / 180), sinT = Math.sin((tilt * Math.PI) / 180);
      const x = Math.cos(phi) * Math.sin(rotL), y0 = Math.sin(phi), z0 = Math.cos(phi) * Math.cos(rotL);
      return { x: cx + R * x, y: cy - R * (y0 * cosT - z0 * sinT), z: y0 * sinT + z0 * cosT };
    };
    const oldClick = (yaw, tilt, size, px, py) => {
      let hit = null;
      for (const c of places) {
        const p = oldProject(c, yaw, tilt, size);
        if (p.z > 0 && Math.abs(px - p.x) <= 9 && Math.abs(py - p.y) <= 9) hit = c;
      }
      return hit;
    };
    const home = find("Fort Liberty (Bragg)", "NC");
    for (const size of [440, 500]) {
      const yaw = -home.lng, tilt = home.lat;
      let visible = 0, visibleNew = 0, oldWrong = 0, newWrong = 0, newMissing = 0;
      const examples = [];
      const view = { size, yaw, tilt, zoom: 1 };
      for (const c of places) {
        const p = oldProject(c, yaw, tilt, size);
        if (p.z <= 0.05) continue;
        visible++; visibleNew++;
        const hit = oldClick(yaw, tilt, size, p.x, p.y);
        if (hit !== c) { oldWrong++; if (examples.length < 3) examples.push(`${c.name} -> ${hit ? hit.name : "nothing"}`); }
        // The new resolver, tapped at exactly the same pixel. (A pin this close to the
        // limb is not drawn by the new globe, so it is not offered as something to tap.)
        const q = GP.project(c.lat, c.lng, view);
        if (q.z < GP.PICK_MIN_Z) { visibleNew--; continue; }
        const r = GP.resolveTap(places, view, { x: q.x, y: q.y }, "mouse");
        if (r.kind === "select" && r.place.key !== c.key) newWrong++;
        if (r.kind === "choose" && !r.candidates.some((k) => k.place.key === c.key)) newMissing++;
        if (r.kind === "none") newMissing++;
      }
      t(`old globe at size ${size}: most visible pins answered a click on their own centre with a different city`,
        visible > 200 && oldWrong / visible > 0.5, `${oldWrong} of ${visible} (${examples.join("; ")})`);
      t(`old globe at size ${size}: Austin, San Antonio and Dallas were all mis-selected (the reported bug)`,
        ["Austin", "San Antonio", "Dallas"].every((n) => { const c = find(n, "TX"); const p = oldProject(c, yaw, tilt, size); return oldClick(yaw, tilt, size, p.x, p.y) !== c; }));
      t(`new globe at the same view: no click on a pin ever selects a different place (${visibleNew} drawn pins)`, newWrong === 0, `${newWrong} wrong`);
      t(`new globe at the same view: every pin is reachable — selected outright or offered in the list (${visibleNew} drawn pins)`, newMissing === 0, `${newMissing} unreachable`);
    }
  }

  // ── published global ──────────────────────────────────────────────────
  t("the module exposes the same API as the browser global", ["project", "unproject", "resolveTap", "isTap", "zoomAt", "forEachLandDot"].every((k) => typeof GP.GlobePicker[k] === "function"));

  return rows;
}
