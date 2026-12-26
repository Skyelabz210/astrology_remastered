// globe.jsx — the birthplace globe.
//
// A dotted orthographic Earth you can turn, zoom and tap to choose where you
// were born. Every decision about what a tap means — which place, or "several
// places are too close to tell apart, ask" — is made by src/present/globe-picker.js
// (pure, unit-tested, loaded as window.GlobePicker); the land shapes come from
// src/present/land-mask.js (window.LandMask). This file owns pixels and
// pointer plumbing only.
//
// What it replaced: one 18 px DOM button per city stacked over the canvas, so
// the browser's hit-test chose the place. 178 of ~270 visible pins sat under
// another pin — clicking Austin selected Fort Cavazos — and a fingertip that
// wobbled 4 px was discarded as a drag. Now:
//   · the nearest listed place to the pointer wins; if two are too close to
//     tell apart, a small "nearby places" list asks which one;
//   · a press that moves less than a fingertip's wobble is a tap;
//   · zoom (buttons, pinch, Ctrl/⌘ + wheel, + / −) pulls crowded places apart;
//   · the chosen place stays put — the globe only idles while nothing is chosen;
//   · a vertical swipe on a phone scrolls the page (touch-action: pan-y);
//   · keyboard: arrows turn, + / − zoom, Enter chooses what is under the
//     centre ring — no 270 tab stops. The city box above is the accessible twin.
//
// Props are unchanged: { size, selectedKey, onSelect } (hoverKey / onHoverKey
// are accepted and ignored — hover is local now, so moving the pointer over the
// globe no longer re-renders the whole landing form).

// Canvas colours (RGB triplets). The page's --ink is oklch(0.93 0.008 80).
const GLB_INK = "248,240,222";
const GLB_PIN_CHOSEN = "255,226,170";
const GLB_LAND_STYLES = Array.from({ length: 8 }, (_, b) => `rgba(${GLB_INK},${(0.22 + 0.55 * Math.pow((b + 0.5) / 8, 1.2)).toFixed(3)})`);

function glbKm(km) {
  if (!Number.isFinite(km)) return "";
  if (km < 1) return "<1 km";
  return `${Math.round(km).toLocaleString()} km`;
}

function GlbIcon({ name }) {
  const d = {
    west: "M15 6l-6 6 6 6",
    east: "M9 6l6 6-6 6",
    north: "M6 15l6-6 6 6",
    south: "M6 9l6 6 6-6",
    plus: "M12 5v14M5 12h14",
    minus: "M5 12h14",
    centre: "M12 3v4M12 17v4M3 12h4M17 12h4M12 9a3 3 0 100 6 3 3 0 000-6z",
  }[name];
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={d} /></svg>;
}

function DotmatrixGlobe({ size = 440, selectedKey, onSelect }) {
  const GP = typeof window !== "undefined" ? window.GlobePicker : null;
  const hintId = React.useId ? React.useId() : "glb-hint";
  const wrapRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const firstOptRef = React.useRef(null);
  const chooserRef = React.useRef(null);

  const places = React.useMemo(() => CITIES.map((c) => ({ key: cityKey(c), name: c.name, region: c.region, lat: c.lat, lng: c.lng, tz: c.tz, off: c.off })), []);
  const selected = React.useMemo(() => {
    const c = findCity(selectedKey);
    return c ? places.find((p) => p.key === cityKey(c)) || null : null;
  }, [selectedKey, places]);

  const [hover, setHover] = React.useState(null);     // { place, others }
  const [chooser, setChooser] = React.useState(null); // { candidates, more, left, top, point }
  const [note, setNote] = React.useState("");

  // Mutable engine state — survives re-renders and size changes, never drives them.
  const engine = React.useRef(null);
  if (!engine.current) {
    engine.current = {
      cur: { yaw: selected ? -selected.lng : 0, tilt: selected ? selected.lat : 20, zoom: 1 },
      target: null,
      interacted: false, kbd: false, hover: null,
      pointers: new Map(), pinch: null, dragging: false,
      chooserOpen: false, chooserVia: "pointer", cands: null,
      api: null, noteTimer: 0,
    };
    engine.current.target = { ...engine.current.cur };
  }
  // Latest props for handlers that live inside the effect below.
  const live = React.useRef({});
  live.current = { onSelect, selected, places };

  // The chosen place was changed (from here, the city box, or a saved profile):
  // turn the globe to it and keep it there.
  React.useEffect(() => {
    const E = engine.current;
    if (!selected || !E.api) return;
    E.target = { ...E.target, yaw: -selected.lng, tilt: GP ? GP.clampTilt(selected.lat) : selected.lat };
    setNote("");
    E.api.request();
  }, [selected && selected.key]);

  React.useEffect(() => {
    if (!GP) return undefined;
    const E = engine.current;
    const el = wrapRef.current, canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    canvas.style.width = size + "px";
    canvas.style.height = size + "px";
    const reducedQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    const LM = window.LandMask;

    let raf = 0, last = 0, alive = true, visible = true;
    const view = (v) => ({ size, yaw: v.yaw, tilt: v.tilt, zoom: v.zoom });
    const curView = () => view(E.cur);
    const targetView = () => view(E.target);
    const pointOf = (e) => {
      const r = el.getBoundingClientRect();
      return { x: (e.clientX - r.left) * (size / (r.width || size)), y: (e.clientY - r.top) * (size / (r.height || size)) };
    };

    // ── drawing ──────────────────────────────────────────────────────────
    function draw() {
      const V = curView();
      const R = GP.sceneRadius(V), c = size / 2;
      // Read by tests and tooling to find where a place is on screen.
      el.dataset.view = JSON.stringify({ size, yaw: +V.yaw.toFixed(4), tilt: +V.tilt.toFixed(4), zoom: +V.zoom.toFixed(4) });
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      // rim
      const rim = ctx.createRadialGradient(c, c, Math.max(0, R - 8), c, c, R + 10);
      rim.addColorStop(0, `rgba(${GLB_INK},0)`);
      rim.addColorStop(1, `rgba(${GLB_INK},0.10)`);
      ctx.fillStyle = rim;
      ctx.beginPath(); ctx.arc(c, c, R + 10, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(${GLB_INK},0.20)`; ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.stroke();

      // graticule: parallels and meridians every 30°
      ctx.strokeStyle = `rgba(${GLB_INK},0.07)`; ctx.lineWidth = 0.6;
      const trace = (pts) => {
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i < pts.length; i++) {
          const p = GP.project(pts[i][0], pts[i][1], V);
          if (p.z < 0) { pen = false; continue; }
          if (pen) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); pen = true; }
        }
        ctx.stroke();
      };
      for (let lat = -60; lat <= 60; lat += 30) { const row = []; for (let lng = -180; lng <= 180; lng += 4) row.push([lat, lng]); trace(row); }
      for (let lng = -180; lng < 180; lng += 30) { const col = []; for (let lat = -88; lat <= 88; lat += 4) col.push([lat, lng]); trace(col); }

      // land, as dots
      const s = 1.5 + 0.3 * Math.log2(V.zoom);
      let style = -1;
      if (LM && LM.isLand) {
        GP.forEachLandDot(V, LM.isLand, (x, y, z) => {
          const b = Math.min(7, (z * 8) | 0);
          if (b !== style) { ctx.fillStyle = GLB_LAND_STYLES[b]; style = b; }
          ctx.fillRect(x - s / 2, y - s / 2, s, s);
        });
      } else {
        // The land mask did not load: a plain lattice keeps the sphere legible.
        GP.forEachLandDot(V, () => true, (x, y, z) => {
          const b = Math.min(7, (z * 8) | 0);
          if (b !== style) { ctx.fillStyle = GLB_LAND_STYLES[b]; style = b; }
          ctx.fillRect(x - s / 2, y - s / 2, s * 0.8, s * 0.8);
        });
      }

      // pins
      const pr = 1.5 + 0.55 * Math.log2(V.zoom);
      const chosen = live.current.selected;
      for (let i = 0; i < live.current.places.length; i++) {
        const pl = live.current.places[i];
        const p = GP.project(pl.lat, pl.lng, V);
        // A pin is drawn only where it can be picked (see PICK_MIN_Z): never show something a tap cannot reach.
        if (p.z < GP.PICK_MIN_Z || p.x < -8 || p.y < -8 || p.x > size + 8 || p.y > size + 8) continue;
        if (chosen && pl.key === chosen.key) continue;
        const rimFade = Math.min(1, (p.z - GP.PICK_MIN_Z) / 0.07);   // fades in over the first few degrees past the limb
        ctx.fillStyle = `rgba(${GLB_INK},${((0.34 + 0.46 * p.z) * rimFade).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, pr, 0, Math.PI * 2); ctx.fill();
      }
      if (chosen) {
        const p = GP.project(chosen.lat, chosen.lng, V);
        if (p.z > 0.02) {
          ctx.save();
          ctx.shadowColor = `rgba(${GLB_PIN_CHOSEN},0.9)`; ctx.shadowBlur = 14;
          ctx.fillStyle = `rgb(${GLB_PIN_CHOSEN})`;
          ctx.beginPath(); ctx.arc(p.x, p.y, pr + 1.4, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
          ctx.strokeStyle = `rgba(${GLB_PIN_CHOSEN},0.8)`; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(p.x, p.y, pr + 6, 0, Math.PI * 2); ctx.stroke();
        }
      }
      if (E.cands) {   // the places the open chooser is asking about
        ctx.strokeStyle = `rgba(${GLB_INK},0.55)`; ctx.lineWidth = 1;
        for (const pl of E.cands) {
          const p = GP.project(pl.lat, pl.lng, V);
          if (p.z > 0.02) { ctx.beginPath(); ctx.arc(p.x, p.y, pr + 4, 0, Math.PI * 2); ctx.stroke(); }
        }
      }
      if (E.hover) {
        const p = GP.project(E.hover.place.lat, E.hover.place.lng, V);
        if (p.z > 0.02) {
          ctx.strokeStyle = `rgba(${GLB_INK},0.95)`; ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.arc(p.x, p.y, pr + 5, 0, Math.PI * 2); ctx.stroke();
        }
      }
      if (E.kbd) {   // the ring Enter will act on
        ctx.strokeStyle = `rgba(${GLB_INK},0.8)`; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(c, c, 13, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        for (const [dx, dy] of [[-22, 0], [22, 0], [0, -22], [0, 22]]) { ctx.moveTo(c + dx * 0.55, c + dy * 0.55); ctx.lineTo(c + dx, c + dy); }
        ctx.stroke();
      }
    }

    // ── animation: only frames that change something are drawn ───────────
    function frame(now) {
      raf = 0;
      if (!alive) return;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      const reduced = !!(reducedQuery && reducedQuery.matches);
      let moving = false;
      // Idle turn — only while nothing is chosen and nobody has touched it.
      if (!live.current.selected && !E.interacted && !reduced && !document.hidden) { E.target = { ...E.target, yaw: E.target.yaw + dt * 0.0025 }; moving = true; }
      if (E.dragging || E.pinch) { E.cur = { ...E.target }; }
      else {
        const r = GP.stepView(curView(), targetView(), reduced ? 1e6 : dt);
        E.cur = { yaw: r.view.yaw, tilt: r.view.tilt, zoom: r.view.zoom };
        if (!r.done) moving = true;
      }
      draw();
      if (moving && visible) raf = requestAnimationFrame(frame);
    }
    function request() {
      if (raf || !alive) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    }

    // ── what the pointer is over ─────────────────────────────────────────
    function setHoverState(next) {
      const k = next ? next.place.key : null;
      if (k === (E.hover && E.hover.place.key) && (!next || !E.hover || next.others === E.hover.others)) return;
      E.hover = next;
      el.classList.toggle("is-over-pin", !!next);
      setHover(next);
      request();
    }
    function hoverAt(p, type) {
      const pv = GP.previewAt(live.current.places, curView(), p, type);
      setHoverState(pv);
    }
    function closeChooser(refocus) {
      if (!E.chooserOpen) return;
      E.chooserOpen = false; E.cands = null;
      setChooser(null);
      setHoverState(null);
      if (refocus && E.chooserVia === "key") el.focus({ preventScroll: true });
      request();
    }
    function say(text) {
      setNote(text);
      window.clearTimeout(E.noteTimer);
      if (text) E.noteTimer = window.setTimeout(() => setNote(""), 7000);
    }
    function choose(place) {
      closeChooser(true);
      say("");
      E.interacted = true;
      if (live.current.onSelect) live.current.onSelect(place.key);
    }
    // The chooser is rendered below the globe, never over the spot that was
    // tapped: a touch tap opens it on pointerup and the browser's follow-up
    // click would otherwise land on whichever option was under the finger.
    function openChooser(r, p, via) {
      E.chooserOpen = true; E.chooserVia = via;
      E.cands = r.candidates.map((c) => c.place);
      setChooser({ candidates: r.candidates, more: r.more, point: p });
      request();
    }
    function highlight(place) { setHoverState(place ? { place, others: 0 } : null); }
    function tap(p, type) {
      E.interacted = true;
      const r = GP.resolveTap(live.current.places, curView(), p, type);
      if (r.kind === "select") choose(r.place);
      else if (r.kind === "choose") { say(""); openChooser(r, p, "pointer"); }
      else {
        closeChooser();
        if (r.nearest) say(`No listed place right here. Nearest: ${r.nearest.place.name}, ${r.nearest.place.region} (${glbKm(r.nearest.km)}). Zoom in, or search by name above.`);
      }
    }

    // ── view changes ─────────────────────────────────────────────────────
    function nudge(dyawSign, dtiltSign) {
      E.interacted = true; closeChooser();
      const step = GP.nudgeDegrees(targetView());
      E.target = { ...E.target, yaw: E.target.yaw + dyawSign * step, tilt: GP.clampTilt(E.target.tilt + dtiltSign * step) };
      request();
    }
    function zoomBy(factor, point) {
      E.interacted = true; closeChooser();
      const z = GP.zoomAt(targetView(), factor, point);
      E.target = { yaw: z.yaw, tilt: z.tilt, zoom: z.zoom };
      request();
    }
    function recentre() {
      E.interacted = true; closeChooser();
      const sel = live.current.selected;
      if (sel) E.target = { ...E.target, yaw: -sel.lng, tilt: GP.clampTilt(sel.lat) };
      request();
    }
    E.api = { request, nudge, zoomBy, recentre, choose, closeChooser, highlight, zoomOf: () => E.target.zoom };

    // ── pointer ──────────────────────────────────────────────────────────
    const startPinch = () => {
      const [a, b] = [...E.pointers.values()];
      E.pinch = { dist0: Math.max(1, Math.hypot(a.last.x - b.last.x, a.last.y - b.last.y)), base: targetView() };
      E.dragging = false; el.classList.remove("is-dragging");
      closeChooser();
    };
    const onDown = (e) => {
      if (e.target.closest && e.target.closest(".glb-chooser")) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      closeChooser();
      E.kbd = false;
      const p = pointOf(e);
      E.pointers.set(e.pointerId, { type: e.pointerType, down: p, last: p, dragged: false });
      try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      if (E.pointers.size === 2) startPinch();
      setHoverState(null);
    };
    const onMove = (e) => {
      const rec = E.pointers.get(e.pointerId);
      const p = pointOf(e);
      if (!rec) { if (e.pointerType === "mouse" || e.pointerType === "pen") hoverAt(p, e.pointerType); return; }
      if (E.pointers.size >= 2) {
        rec.last = p;
        if (E.pinch) {
          const [a, b] = [...E.pointers.values()];
          const dist = Math.hypot(a.last.x - b.last.x, a.last.y - b.last.y);
          const mid = { x: (a.last.x + b.last.x) / 2, y: (a.last.y + b.last.y) / 2 };
          const z = GP.zoomAt(E.pinch.base, dist / E.pinch.dist0, mid);
          E.target = { yaw: z.yaw, tilt: z.tilt, zoom: z.zoom };
          E.interacted = true;
          request();
        }
        return;
      }
      if (!rec.dragged) {
        if (Math.hypot(p.x - rec.down.x, p.y - rec.down.y) <= GP.pointerProfile(rec.type).slop) return;
        rec.dragged = true; E.dragging = true; E.interacted = true;
        el.classList.add("is-dragging");
        setHoverState(null); say("");
        rec.last = rec.down;       // the surface catches up to the pointer: the grab point stays under it
      }
      const d = GP.dragDelta(p.x - rec.last.x, p.y - rec.last.y, curView());
      rec.last = p;
      E.target = { ...E.target, yaw: E.target.yaw + d.dyaw, tilt: GP.clampTilt(E.target.tilt + d.dtilt) };
      request();
    };
    const onUp = (e) => {
      const rec = E.pointers.get(e.pointerId);
      E.pointers.delete(e.pointerId);
      try { el.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      if (![...E.pointers.values()].some((r) => r.dragged)) { E.dragging = false; el.classList.remove("is-dragging"); }
      if (E.pinch) { if (E.pointers.size < 2) E.pinch = null; return; }
      if (!rec || rec.dragged) return;
      const up = pointOf(e);
      if (GP.isTap(rec.down, up, rec.type)) tap(up, rec.type);
    };
    const onCancel = (e) => {      // e.g. the browser took over a vertical swipe to scroll the page
      E.pointers.delete(e.pointerId);
      E.dragging = false; E.pinch = null; el.classList.remove("is-dragging");
    };
    const onLeave = (e) => { if (e.pointerType === "mouse") setHoverState(null); };
    const onWheel = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;     // plain scrolling stays with the page
      e.preventDefault();
      zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004), pointOf(e));
    };

    // ── keyboard ─────────────────────────────────────────────────────────
    const onKey = (e) => {
      if (e.target !== el) return;
      const k = e.key;
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
      let handled = true;
      if (arrows[k]) nudge(...arrows[k]);
      else if (k === "+" || k === "=") zoomBy(1.5);
      else if (k === "-" || k === "_") zoomBy(1 / 1.5);
      else if (k === "Home") recentre();
      else if (k === "Escape") { closeChooser(true); say(""); }
      else if (k === "Enter") {
        E.interacted = true;
        const r = GP.resolveCentre(live.current.places, curView());
        if (r.kind === "select") choose(r.place);
        else if (r.kind === "choose") { say(""); openChooser(r, { x: size / 2, y: size / 2 }, "key"); }
        else say(r.nearest ? `Nothing under the ring. Nearest listed place: ${r.nearest.place.name}, ${r.nearest.place.region} (${glbKm(r.nearest.km)}). Turn the globe, or search by name above.` : "Nothing under the ring.");
      } else handled = false;
      if (handled) { e.preventDefault(); E.kbd = true; request(); }
    };
    const onBlur = () => { E.kbd = false; request(); };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onCancel);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("keydown", onKey);
    el.addEventListener("blur", onBlur);
    const onReduced = () => request();
    if (reducedQuery && reducedQuery.addEventListener) reducedQuery.addEventListener("change", onReduced);
    let io = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver((entries) => { visible = entries[entries.length - 1].isIntersecting; if (visible) request(); });
      io.observe(el);
    }

    draw();               // first frame is synchronous so the canvas is never blank
    request();
    return () => {
      alive = false;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(E.noteTimer);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onCancel);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("blur", onBlur);
      if (reducedQuery && reducedQuery.removeEventListener) reducedQuery.removeEventListener("change", onReduced);
      if (io) io.disconnect();
      E.api = null;
    };
  }, [size]);

  // Redraw when the chosen place or the hover ring changes without the view moving.
  React.useEffect(() => { if (engine.current.api) engine.current.api.request(); }, [selected && selected.key, hover]);

  // A freshly opened chooser is brought into view and takes focus so the keyboard can pick from it.
  React.useEffect(() => {
    if (!chooser || !chooserRef.current) return;
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    chooserRef.current.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    if (firstOptRef.current) firstOptRef.current.focus({ preventScroll: true });
  }, [chooser]);

  if (!GP) {
    return (
      <div className="glb-wrap" style={{ width: size }}>
        <p className="glb-note" role="status">The globe could not load. Use the city box to choose a birthplace.</p>
      </div>
    );
  }

  const api = () => engine.current.api;
  const labelPlace = (hover && hover.place) || selected;
  const onChooserKey = (e) => {
    const opts = [...e.currentTarget.querySelectorAll("button")];
    const i = opts.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); opts[Math.min(opts.length - 1, i + 1)].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); opts[Math.max(0, i - 1)].focus(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); api().closeChooser(); wrapRef.current.focus({ preventScroll: true }); }
  };
  const tools = [
    ["west", "Turn the globe west", () => api().nudge(-1, 0)],
    ["east", "Turn the globe east", () => api().nudge(1, 0)],
    ["north", "Tilt the globe north", () => api().nudge(0, 1)],
    ["south", "Tilt the globe south", () => api().nudge(0, -1)],
    ["minus", "Zoom out", () => api().zoomBy(1 / 1.6)],
    ["plus", "Zoom in", () => api().zoomBy(1.6)],
    ["centre", "Centre on the chosen place", () => api().recentre()],
  ];

  return (
    <div className="glb-wrap" style={{ width: size }}>
      <div className="glb" ref={wrapRef} style={{ width: size, height: size }}
        role="group" aria-label="Birthplace globe. Drag to turn it, then tap a pin to choose a birthplace. The city box above does the same job."
        aria-describedby={hintId} tabIndex={0}>
        <canvas ref={canvasRef} className="glb-canvas" aria-hidden="true" role="presentation" />
      </div>
      {chooser && (
        <div className="glb-chooser" ref={chooserRef} role="dialog" aria-label="Nearby places" onKeyDown={onChooserKey}>
          <div className="glb-chooser-head">Several places here — which one?</div>
          <ul className="glb-chooser-list">
            {chooser.candidates.map((c, i) => (
              <li key={c.place.key}>
                <button type="button" className="glb-chooser-opt" ref={i === 0 ? firstOptRef : null}
                  onClick={() => api().choose(c.place)}
                  onMouseEnter={() => api().highlight(c.place)} onMouseLeave={() => api().highlight(null)}
                  onFocus={() => api().highlight(c.place)} onBlur={() => api().highlight(null)}>
                  <span className="glb-chooser-name">{c.place.name}<span className="glb-chooser-region"> · {c.place.region}</span></span>
                  <span className="glb-chooser-km" title="distance from where you tapped">{glbKm(c.km)}</span>
                </button>
              </li>
            ))}
          </ul>
          {chooser.more > 0 && <div className="glb-chooser-more">+{chooser.more} more — zoom in to see them</div>}
          <div className="glb-chooser-actions">
            {api().zoomOf() < GP.MAX_ZOOM - 0.01 && (
              <button type="button" className="glb-chooser-zoom" onClick={() => { const pt = chooser.point; api().closeChooser(); api().zoomBy(2.5, pt); }}>Zoom in here</button>
            )}
            <button type="button" className="glb-chooser-zoom" onClick={() => api().closeChooser(true)}>Cancel</button>
          </div>
        </div>
      )}
      <div className="glb-tools" role="toolbar" aria-label="Globe controls">
        {tools.map(([icon, label, run], i) => (
          <React.Fragment key={icon}>
            {i === 4 && <span className="glb-tool-sep" aria-hidden="true" />}
            <button type="button" className="glb-tool" aria-label={label} title={label} onClick={run}><GlbIcon name={icon} /></button>
          </React.Fragment>
        ))}
      </div>
      <div className="glb-readout">
        <div className="glb-readout-name">{labelPlace ? labelPlace.name : "Choose a listed birthplace"}</div>
        {labelPlace && <div className="glb-readout-meta">
          {labelPlace.region} · {Math.abs(labelPlace.lat).toFixed(2)}°{labelPlace.lat >= 0 ? "N" : "S"} ·
          {" "}{Math.abs(labelPlace.lng).toFixed(2)}°{labelPlace.lng >= 0 ? "E" : "W"} ·
          {" "}{labelPlace.tz} · standard UTC{labelPlace.off >= 0 ? "+" : ""}{labelPlace.off}
          {hover && hover.others > 0 ? ` · ${hover.others} more beside it` : ""}
        </div>}
      </div>
      {note && <p className="glb-note" role="status">{note}</p>}
      <p className="glb-hint" id={hintId}>Drag to turn · pinch or + / − to zoom · tap a pin to choose</p>
      <span className="glb-sr" role="status">{selected ? `Birthplace set to ${selected.name}, ${selected.region}.` : ""}</span>
    </div>
  );
}

Object.assign(window, { DotmatrixGlobe });
