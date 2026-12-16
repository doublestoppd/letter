/*
 * Letterworks — rendering, input and UI.
 * All game state lives in a LetterSim.Sim; this file only draws it and turns
 * taps into `sim.act(id)` calls.
 */
(function () {
  'use strict';
  const { Sim, C } = window.LetterSim;
  const LEVELS = window.LetterLevels;
  const $ = (id) => document.getElementById(id);
  const canvas = $('c'), ctx = canvas.getContext('2d');
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const COL = {
    bg0: '#1d2024', bg1: '#141518',
    wallA: '#69717c', wallB: '#474d56', wallEdge: 'rgba(255,255,255,.10)',
    slot: '#0f1012', slotLine: '#727a85',
    ivoryA: '#fbf5e6', ivoryB: '#e7dcc3', ivoryEdge: '#bdb193', glyph: '#2a2723',
    amber: '#f5a524', amberHi: '#ffd27a', amberLo: '#a86a08',
    green: '#7ed492', red: '#e8776b',
    // parts the letters move (never the player): cool steel-teal
    auto: '#62b6c6', autoHi: '#a9e3ee', autoLo: '#2f6f7d',
  };

  const G = {
    li: 0, sim: null, moves: 0, hintStage: 0, hintId: null, hintUntil: 0,
    over: null, hover: null, press: null, particles: [], winAt: 0, acc: 0, last: 0, scale: 1,
  };

  // ---- level lifecycle ----------------------------------------------------

  function load(i) {
    G.li = (i + LEVELS.length) % LEVELS.length;
    G.hintStage = 0;
    restart();
    $('lvl').textContent = (G.li + 1) + ' / ' + LEVELS.length;
    $('tip').textContent = LEVELS[G.li].tip || '';
    try { history.replaceState(null, '', '#' + (G.li + 1)); } catch (e) { /* file:// etc. */ }
  }

  function restart() {
    setSim(new Sim(LEVELS[G.li]));
  }

  function setSim(sim) {
    G.sim = sim; G.over = null; G.hintId = null; G.particles = []; G.winAt = 0;
    $('panel').hidden = true;
    $('hint').classList.remove('armed');
    syncHud();
  }

  function syncHud() {
    const n = G.sim.history.length;
    $('moves').textContent = n;
    $('undo').disabled = n === 0;
  }

  function act(id) {
    if (G.over === 'win' || !G.sim.act(id)) return;
    if (G.over) { G.over = null; $('panel').hidden = true; }
    G.hintId = null;
    syncHud();
  }

  function undo() {
    const h = G.sim.history;
    if (!h.length) return;
    const last = h[h.length - 1];
    setSim(Sim.replay(LEVELS[G.li], h.slice(0, -1), last.tick));
  }

  function hint() {
    const level = LEVELS[G.li], done = G.sim.history.map((h) => h.id);
    if (G.over === 'win') return;
    if (G.hintStage === 0) {
      G.hintStage = 1;
      toast('The word is revealed in the slots. Tap Hint again for the next move.');
      return;
    }
    const sol = level.solution || [];
    const onPath = done.every((id, i) => sol[i] === id) && done.length < sol.length;
    if (!onPath) { toast('This line of play has left the known solution — undo a few moves or reset.'); return; }
    G.hintId = sol[done.length];
    G.hintUntil = performance.now() + 4000;
    $('hint').classList.add('armed');
  }

  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  function showPanel(kind, title, sub, buttons) {
    const p = $('panel');
    p.className = kind; $('panel-title').textContent = title; $('panel-sub').textContent = sub;
    const box = $('panel-btns'); box.textContent = '';
    buttons.forEach(([label, fn, primary]) => {
      const b = document.createElement('button');
      b.textContent = label; if (primary) b.className = 'primary';
      b.addEventListener('click', fn); box.appendChild(b);
    });
    p.hidden = false;
  }

  function checkOutcome() {
    const sim = G.sim;
    if (G.over || !sim.settled) return;
    const st = sim.status();
    if (st.solved) {
      G.over = 'win'; G.winAt = performance.now();
      spawnConfetti();
      const last = G.li === LEVELS.length - 1;
      const m = sim.history.length;
      setTimeout(() => {
        if (G.over !== 'win') return;
        showPanel('win', sim.level.word, 'Solved in ' + m + ' move' + (m === 1 ? '' : 's') + '.',
          [['Replay', restart], [last ? 'Back to level 1' : 'Next level', () => load(G.li + 1), true]]);
      }, reduceMotion ? 0 : 900);
    } else if (st.complete) {
      G.over = 'fail';
      showPanel('fail', st.spelled, 'Every slot is full, but that is not the word.',
        [['Undo', undo], ['Reset', restart, true]]);
    }
  }

  // ---- input --------------------------------------------------------------

  function toWorld(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * C.W / r.width, y: (e.clientY - r.top) * C.H / r.height };
  }

  function knobPos(c) {
    const d = c.horiz ? c.w / 2 + 9 : c.h / 2 + 9;
    if (c.knob === 'l') return { x: c.x - d, y: c.y };
    if (c.knob === 'r') return { x: c.x + d, y: c.y };
    if (c.knob === 'u') return { x: c.x, y: c.y - d };
    return { x: c.x, y: c.y + d };
  }

  function distToComp(c, p) {
    const a = c.a || 0, dx = p.x - c.x, dy = p.y - c.y;
    const lx = dx * Math.cos(a) + dy * Math.sin(a), ly = -dx * Math.sin(a) + dy * Math.cos(a);
    const ex = Math.max(Math.abs(lx) - c.w / 2, 0), ey = Math.max(Math.abs(ly) - c.h / 2, 0);
    let d = Math.hypot(ex, ey);
    if (c.type === 'wbtn') return Math.hypot(dx, dy) - 17;
    if (c.type === 'gate' && c.shapes.length > 1) {
      // a lift can be tapped anywhere on its deck or its column
      for (const q of c.shapes) {
        const qx = Math.max(Math.abs(p.x - c.x - q.dx) - q.w / 2, 0), qy = Math.max(Math.abs(p.y - c.y - q.dy) - q.h / 2, 0);
        d = Math.min(d, Math.hypot(qx, qy));
      }
    }
    if (c.type === 'pin') { const k = knobPos(c); d = Math.min(d, Math.hypot(p.x - k.x, p.y - k.y) - 8); }
    if (c.type === 'rotor') d = Math.min(d, Math.hypot(p.x - c.px, p.y - c.py) - 8);
    return d;
  }

  function pick(p, reach) {
    let best = null, bd = reach;
    for (const c of G.sim.comps) {
      if (!G.sim.canAct(c.id)) continue;
      const d = distToComp(c, p);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const c = pick(toWorld(e), e.pointerType === 'mouse' ? 14 : 24);
    G.press = c ? c.id : null;
    if (c) act(c.id);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const c = G.over === 'win' ? null : pick(toWorld(e), 14);
    G.hover = c ? c.id : null;
    canvas.style.cursor = c ? 'pointer' : 'default';
  });
  canvas.addEventListener('pointerleave', () => { G.hover = null; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  $('undo').addEventListener('click', undo);
  $('reset').addEventListener('click', restart);
  $('hint').addEventListener('click', hint);
  $('prev').addEventListener('click', () => load(G.li - 1));
  $('next').addEventListener('click', () => load(G.li + 1));
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'z' || k === 'u') undo();
    else if (k === 'r') restart();
    else if (k === 'h') hint();
    else if (k === 'g') G.grid = !G.grid;          // level-design overlay
    else if (k === 'arrowright') load(G.li + 1);
    else if (k === 'arrowleft') load(G.li - 1);
  });

  // ---- layout -------------------------------------------------------------

  function resize() {
    const stage = $('stage');
    const s = Math.min(stage.clientWidth / C.W, (stage.clientHeight - 6) / C.H);
    const w = Math.floor(C.W * s), h = Math.floor(C.H * s);
    if (w < 1 || canvas.style.width === w + 'px') return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    G.scale = canvas.width / C.W;
  }
  window.addEventListener('resize', resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe($('stage'));

  // ---- drawing ------------------------------------------------------------

  function rr(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function boxPath(b, grow, r) {
    // path of an oriented box in its own frame (caller has translated/rotated)
    rr(-b.w / 2 - grow, -b.h / 2 - grow, b.w + grow * 2, b.h + grow * 2, r);
  }
  function withBox(b, fn) {
    ctx.save(); ctx.translate(b.x, b.y); if (b.a) ctx.rotate(b.a); fn(); ctx.restore();
  }

  function drawBackground() {
    const g = ctx.createRadialGradient(C.W / 2, C.H * 0.35, 60, C.W / 2, C.H * 0.45, C.H * 0.75);
    g.addColorStop(0, COL.bg0); g.addColorStop(1, COL.bg1);
    ctx.fillStyle = g; ctx.fillRect(0, 0, C.W, C.H);
  }

  // Level-design overlay: the 30 px grid the levels are laid out on.
  function drawGrid() {
    const u = C.U;
    ctx.lineWidth = 1; ctx.font = '600 8px ui-sans-serif, system-ui, sans-serif'; ctx.textBaseline = 'top';
    for (let i = 0; i * u <= C.W; i++) {
      ctx.strokeStyle = i % 2 ? 'rgba(120,200,255,.10)' : 'rgba(120,200,255,.24)';
      ctx.beginPath(); ctx.moveTo(i * u, 0); ctx.lineTo(i * u, C.H); ctx.stroke();
      if (i % 2 === 0) { ctx.fillStyle = 'rgba(160,215,255,.8)'; ctx.textAlign = 'center'; ctx.fillText(String(i), i * u, 3); }
    }
    for (let j = 0; j * u <= C.H; j++) {
      ctx.strokeStyle = j % 2 ? 'rgba(120,200,255,.10)' : 'rgba(120,200,255,.24)';
      ctx.beginPath(); ctx.moveTo(0, j * u); ctx.lineTo(C.W, j * u); ctx.stroke();
      if (j % 2 === 0 && j) { ctx.fillStyle = 'rgba(160,215,255,.8)'; ctx.textAlign = 'left'; ctx.fillText(String(j), 3, j * u + 2); }
    }
  }

  function drawZones(level) {
    (level.zones || []).forEach((z) => {
      ctx.save();
      rr(z.x, z.y, z.w, z.h, 6); ctx.clip();
      ctx.fillStyle = 'rgba(245,165,36,.05)'; ctx.fillRect(z.x, z.y, z.w, z.h);
      ctx.strokeStyle = 'rgba(245,165,36,.09)'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (let k = -z.h; k < z.w; k += 10) { ctx.moveTo(z.x + k, z.y + z.h); ctx.lineTo(z.x + k + z.h, z.y); }
      ctx.stroke();
      ctx.restore();
      if (z.label) {
        ctx.fillStyle = 'rgba(245,165,36,.5)'; ctx.font = '700 8.5px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(z.label, z.x + z.w / 2, z.ly != null ? z.ly : z.y + 9);
      }
    });
  }

  function drawWalls(sim) {
    const walls = sim.walls.filter((w) => w.kind !== 'frame');
    ctx.fillStyle = 'rgba(0,0,0,.33)';
    walls.forEach((w) => withBox({ x: w.x + 2, y: w.y + 4, a: w.a }, () => { boxPath(w, 0, 2.5); ctx.fill(); }));
    ctx.fillStyle = wallFill();
    // the fill is defined in board space so overlapping blocks merge seamlessly
    walls.forEach((w) => {
      const c = Math.cos(w.a), s = Math.sin(w.a), hw = w.w / 2, hh = w.h / 2;
      ctx.beginPath();
      [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].forEach(([px, py], i) => {
        const x = w.x + px * c - py * s, y = w.y + px * s + py * c;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      });
      ctx.closePath(); ctx.fill();
    });
  }

  function wallFill() {
    const g = ctx.createLinearGradient(0, 0, C.W, C.H);
    g.addColorStop(0, COL.wallA); g.addColorStop(1, COL.wallB);
    return g;
  }

  // U-shaped cup that hugs a seated ball
  function cupPath(s, inset) {
    const r = C.SLOT_W / 2 - inset;
    ctx.beginPath();
    ctx.moveTo(s.cx - r, s.y0 + inset);
    ctx.lineTo(s.cx - r, s.cy);
    ctx.arc(s.cx, s.cy, r, Math.PI, 0, true);
    ctx.lineTo(s.cx + r, s.y0 + inset);
  }

  function drawTray(sim, now) {
    const level = sim.level;
    const reveal = G.hintStage > 0 || G.over;
    sim.slots.forEach((s, i) => {
      // solid block, then the cup carved out of it
      ctx.fillStyle = wallFill();
      ctx.fillRect(s.x0 - 1, s.y0, s.x1 - s.x0 + 2, s.y1 - s.y0 + 1);
      cupPath(s, 0); ctx.closePath(); ctx.fillStyle = COL.slot; ctx.fill();
      const sh = ctx.createLinearGradient(0, s.y0, 0, s.y0 + 16);
      sh.addColorStop(0, 'rgba(0,0,0,.55)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh; ctx.fill();
      let line = COL.slotLine, lw = 1.5, dash = [5, 4];
      if (s.tile && reveal) { line = s.tile.ch === level.word[i] ? COL.green : COL.red; dash = []; lw = 2; }
      if (G.over === 'win') {
        const k = Math.max(0, Math.min(1, (now - G.winAt - i * 90) / 260));
        ctx.shadowColor = COL.green; ctx.shadowBlur = 16 * k;
      }
      ctx.strokeStyle = line; ctx.lineWidth = lw; ctx.setLineDash(dash);
      cupPath(s, 1); ctx.stroke();
      ctx.setLineDash([]); ctx.shadowBlur = 0;
      if (!s.tile && G.hintStage > 0) {
        ctx.fillStyle = 'rgba(244,236,217,.22)'; ctx.font = '800 24px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(level.word[i], s.cx, s.cy + 1);
      }
    });
  }

  // lids snap shut over a seated ball so later balls can roll across
  function drawLids(sim) {
    sim.slots.forEach((s) => {
      if (!s.lid) return;
      const k = Math.min(1, (sim.tick - s.lidTick) / 10), w = (C.SLOT_W / 2 + 2) * k;
      const g = ctx.createLinearGradient(0, s.y0, 0, s.y0 + C.LID);
      g.addColorStop(0, '#aab2bd'); g.addColorStop(1, '#6f7782');
      ctx.fillStyle = g;
      rr(s.x0 - 2, s.y0, w, C.LID, 1.5); ctx.fill();
      rr(s.x1 + 2 - w, s.y0, w, C.LID, 1.5); ctx.fill();
    });
  }

  function drawTrayMarks(sim) {
    // drawn over the metalwork: slot numbers and flow chevrons on the ledges
    ctx.fillStyle = 'rgba(255,255,255,.42)'; ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    sim.slots.forEach((s, i) => ctx.fillText(String(i + 1), s.cx, s.y1 + 9.5));
    // flow chevrons on the two entry ledges
    const t = sim.tray, y = t.top + 24;
    ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let k = 0; k < 3; k++) {
      const xl = t.left - 44 + k * 13, xr = t.right + 44 - k * 13;
      ctx.beginPath(); ctx.moveTo(xl, y - 5); ctx.lineTo(xl + 5, y); ctx.lineTo(xl, y + 5); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(xr, y - 5); ctx.lineTo(xr - 5, y); ctx.lineTo(xr, y + 5); ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  function glow(c, now) {
    // 0..1 emphasis for an interactive part
    let g = 0.5 + 0.5 * Math.sin(now / 420 + c.x * 0.02);
    g = 0.18 + g * 0.22;
    if (G.hover === c.id) g = 0.85;
    if (G.hintId === c.id) g = 0.6 + 0.4 * Math.sin(now / 110);
    return reduceMotion && G.hover !== c.id && G.hintId !== c.id ? 0.3 : g;
  }

  function amberFill(y0, y1) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, COL.amberHi); g.addColorStop(0.45, COL.amber); g.addColorStop(1, COL.amberLo);
    return g;
  }

  function drawHintRing(c, now) {
    if (G.hintId !== c.id) return;
    const k = (now % 1000) / 1000;
    const p = c.type === 'pin' ? knobPos(c) : c.type === 'rotor' ? { x: c.px, y: c.py } : c;
    ctx.strokeStyle = 'rgba(255,210,122,' + (1 - k) + ')'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, 12 + k * 22, 0, Math.PI * 2); ctx.stroke();
  }

  function autoFill(y0, y1) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, COL.autoHi); g.addColorStop(0.45, COL.auto); g.addColorStop(1, COL.autoLo);
    return g;
  }

  // Counterweighted arm: drawn from the live rigid body.
  function drawSeesaw(c) {
    const b = c.body, [a0, a1] = c.arm, wt = c.weight;
    ctx.save();
    ctx.translate(c.px, c.py); ctx.rotate(b.angle);
    ctx.fillStyle = 'rgba(0,0,0,.3)';
    rr(a0 + 2, -c.th / 2 + 4, a1 - a0, c.th, 4); ctx.fill();
    ctx.fillStyle = autoFill(-c.th / 2, c.th / 2);
    rr(a0, -c.th / 2, a1 - a0, c.th, 4); ctx.fill();
    // counterweight block
    const wy = (wt.dy || 0) - wt.h / 2;
    ctx.fillStyle = '#2b3036'; rr(wt.at - wt.w / 2, wy, wt.w, wt.h, 5); ctx.fill();
    ctx.strokeStyle = COL.auto; ctx.lineWidth = 2; ctx.stroke();
    ctx.strokeStyle = 'rgba(98,182,198,.55)'; ctx.lineWidth = 1.5;
    for (let k = -1; k <= 1; k++) { ctx.beginPath(); ctx.moveTo(wt.at - 8, wy + wt.h / 2 + k * 6); ctx.lineTo(wt.at + 8, wy + wt.h / 2 + k * 6); ctx.stroke(); }
    ctx.restore();
    ctx.fillStyle = '#23262b'; ctx.beginPath(); ctx.arc(c.px, c.py, 8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = COL.auto; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = COL.autoHi; ctx.beginPath(); ctx.arc(c.px, c.py, 2.4, 0, Math.PI * 2); ctx.fill();
  }

  function drawWheel(c) {
    ctx.save();
    ctx.translate(c.x, c.y); ctx.rotate(c.body.angle);
    ctx.shadowColor = 'rgba(245,165,36,.3)'; ctx.shadowBlur = 8;
    for (let k = 0; k < 4; k++) {
      ctx.save(); ctx.rotate(Math.PI / 4 + k * Math.PI / 2);
      ctx.fillStyle = amberFill(-4, 4);
      rr(0, -4, c.r, 8, 3); ctx.fill();
      ctx.restore();
    }
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#23262b'; ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = COL.amber; ctx.lineWidth = 3; ctx.stroke();
    // index mark so a quarter turn can be read at a glance
    ctx.fillStyle = COL.amberHi; ctx.beginPath(); ctx.arc(0, -5, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawWheelButton(c, now) {
    const g = glow(c, now);
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.shadowColor = 'rgba(245,165,36,' + g + ')'; ctx.shadowBlur = 6 + g * 14;
    ctx.fillStyle = '#23262b'; ctx.beginPath(); ctx.arc(0, 0, 15, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = COL.amber; ctx.lineWidth = 3; ctx.stroke();
    ctx.shadowBlur = 0;
    // curved arrow showing the turn direction
    ctx.scale(c.dir, 1);
    ctx.strokeStyle = COL.amberHi; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(0, 1, 7, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    ctx.fillStyle = COL.amberHi;
    ctx.beginPath(); ctx.moveTo(9.5, 3.5); ctx.lineTo(3.2, -0.8); ctx.lineTo(10, -4.5); ctx.closePath(); ctx.fill();
    ctx.restore();
    drawHintRing(c, now);
  }

  // Pressure plate / tripwire and the wire to whatever it drives.
  function drawPlate(sim, c, now) {
    const on = c.mode === 'hold' ? c.pressed : c.fired;
    const [x0, y0, x1, y1] = c.seg, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const col = on ? COL.autoHi : COL.auto;
    c.targets.forEach((id) => {
      const t = sim.byId[id];
      if (t.type === 'pin' && t.removed && sim.tick - t.removedTick > C.PIN_TICKS) return;
      const tp = t.type === 'pin' ? knobPos(t) : t;
      ctx.strokeStyle = on ? 'rgba(169,227,238,.75)' : 'rgba(98,182,198,.4)'; ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 5]); ctx.lineDashOffset = on && !reduceMotion ? -now / 40 : 0;
      ctx.beginPath(); ctx.moveTo(mx, my + 6); ctx.lineTo(mx, my + 14); ctx.lineTo(tp.x, my + 14 > tp.y ? tp.y : my + 14); ctx.lineTo(tp.x, tp.y);
      ctx.stroke(); ctx.setLineDash([]); ctx.lineDashOffset = 0;
    });
    ctx.save();
    ctx.shadowColor = on ? 'rgba(169,227,238,.9)' : 'rgba(98,182,198,.35)'; ctx.shadowBlur = on ? 12 : 5;
    ctx.strokeStyle = col; ctx.lineWidth = on ? 3 : 4.5; ctx.lineCap = 'round';
    const lift = on ? 0 : -2.5;                    // sits proud until weighted
    ctx.beginPath(); ctx.moveTo(x0, y0 + lift); ctx.lineTo(x1, y1 + lift); ctx.stroke();
    ctx.restore();
  }

  // The rod joining mechanically linked gates.
  function drawLinks(sim) {
    const groups = {};
    for (const c of sim.comps) if (c.type === 'gate' && c.group) (groups[c.group] = groups[c.group] || []).push(c);
    Object.values(groups).forEach((gs) => {
      const top = Math.min(...gs.map((c) => Math.min(c.y0, c.y0 + c.slide[1]) - c.h / 2)) - 12;
      ctx.strokeStyle = 'rgba(245,165,36,.6)'; ctx.lineWidth = 2;
      ctx.beginPath();
      gs.forEach((c) => { ctx.moveTo(c.x, c.y - c.h / 2); ctx.lineTo(c.x, top); });
      ctx.moveTo(Math.min(...gs.map((c) => c.x)), top); ctx.lineTo(Math.max(...gs.map((c) => c.x)), top);
      ctx.stroke();
      ctx.fillStyle = COL.amber;
      gs.forEach((c) => { ctx.beginPath(); ctx.arc(c.x, top, 3, 0, Math.PI * 2); ctx.fill(); });
    });
  }

  function drawLift(c, now) {
    const g = glow(c, now);
    const ex = c.x0 + c.slide[0], ey = c.y0 + c.slide[1];
    ctx.strokeStyle = 'rgba(245,165,36,.28)'; ctx.lineWidth = 2; ctx.setLineDash([2, 5]);
    ctx.beginPath(); ctx.moveTo(c.x0, c.y0); ctx.lineTo(ex, ey); ctx.stroke(); ctx.setLineDash([]);
    ctx.save();
    ctx.translate(c.x, c.y);
    c.shapes.slice(1).forEach((q) => {             // the column under the deck
      ctx.fillStyle = '#2b2a26'; rr(q.dx - q.w / 2, q.dy - q.h / 2, q.w, q.h, 4); ctx.fill();
      ctx.strokeStyle = 'rgba(245,165,36,.55)'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.save(); ctx.clip();
      ctx.strokeStyle = 'rgba(245,165,36,.16)'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (let y = q.dy - q.h / 2 - q.w; y < q.dy + q.h / 2; y += 12) { ctx.moveTo(q.dx - q.w / 2, y + q.w); ctx.lineTo(q.dx + q.w / 2, y); }
      ctx.stroke(); ctx.restore();
    });
    // up/down chevron on the column
    const q = c.shapes[1];
    if (q) {
      const cy = Math.min(q.dy, q.dy - q.h / 2 + 26), up = !c.open;
      ctx.strokeStyle = COL.amberHi; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (q.h > 30) { ctx.beginPath(); ctx.moveTo(q.dx - 7, cy + (up ? 4 : -4)); ctx.lineTo(q.dx, cy + (up ? -4 : 4)); ctx.lineTo(q.dx + 7, cy + (up ? 4 : -4)); ctx.stroke(); }
    }
    ctx.rotate(c.a);
    ctx.shadowColor = 'rgba(245,165,36,' + g + ')'; ctx.shadowBlur = 6 + g * 14;
    ctx.fillStyle = amberFill(-c.h / 2, c.h / 2);
    rr(-c.w / 2, -c.h / 2, c.w, c.h, 3); ctx.fill();
    ctx.restore();
    drawHintRing(c, now);
  }

  function drawPin(sim, c, now) {
    if (c.locked) return drawLockedPin(sim, c);
    let slide = 0, alpha = 1;
    if (c.removed) {
      const k = (sim.tick - c.removedTick) / C.PIN_TICKS;
      if (k >= 1) return;
      slide = k * (c.horiz ? c.w : c.h) * 0.9; alpha = 1 - k;
    }
    const dir = { l: [-1, 0], r: [1, 0], u: [0, -1], d: [0, 1] }[c.knob];
    const g = c.removed ? 0.6 : glow(c, now);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(dir[0] * slide, dir[1] * slide);
    ctx.shadowColor = 'rgba(245,165,36,' + g + ')'; ctx.shadowBlur = 6 + g * 14;
    ctx.fillStyle = amberFill(c.y - c.h / 2, c.y + c.h / 2);
    rr(c.x - c.w / 2, c.y - c.h / 2, c.w, c.h, 3.5); ctx.fill();
    const k = knobPos(c);
    ctx.lineWidth = 4.5; ctx.strokeStyle = COL.amber;
    ctx.beginPath(); ctx.arc(k.x, k.y, 8, 0, Math.PI * 2); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255,236,190,.8)';
    ctx.beginPath(); ctx.arc(k.x, k.y, 9.6, Math.PI * 1.1, Math.PI * 1.7); ctx.stroke();
    ctx.restore();
    if (!c.removed) drawHintRing(c, now);
  }

  // A pin only a letter can pull (through a tripwire).
  function drawLockedPin(sim, c) {
    let slide = 0, alpha = 1;
    if (c.removed) {
      const k = (sim.tick - c.removedTick) / C.PIN_TICKS;
      if (k >= 1) return;
      slide = k * (c.horiz ? c.w : c.h) * 0.9; alpha = 1 - k;
    }
    const dir = { l: [-1, 0], r: [1, 0], u: [0, -1], d: [0, 1] }[c.knob];
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(dir[0] * slide, dir[1] * slide);
    ctx.fillStyle = autoFill(c.y - c.h / 2, c.y + c.h / 2);
    rr(c.x - c.w / 2, c.y - c.h / 2, c.w, c.h, 3.5); ctx.fill();
    const k = knobPos(c);
    ctx.fillStyle = '#23262b'; rr(k.x - 7, k.y - 7, 14, 14, 3); ctx.fill();
    ctx.strokeStyle = COL.auto; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.restore();
  }

  function drawGate(c, now) {
    if (c.look === 'lift') return drawLift(c, now);
    if (!c.ctrl) {
      // driven by a pressure plate, not by the player
      const ex = c.x0 + c.slide[0], ey = c.y0 + c.slide[1];
      ctx.strokeStyle = 'rgba(98,182,198,.3)'; ctx.lineWidth = 2; ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.moveTo(c.x0, c.y0); ctx.lineTo(ex, ey); ctx.stroke(); ctx.setLineDash([]);
      withBox(c, () => { ctx.fillStyle = autoFill(-c.h / 2, c.h / 2); boxPath(c, 0, 3); ctx.fill(); });
      return;
    }
    const g = glow(c, now);
    // guide track showing the gate's travel
    const ex = c.x0 + c.slide[0], ey = c.y0 + c.slide[1];
    ctx.strokeStyle = 'rgba(245,165,36,.28)'; ctx.lineWidth = 2; ctx.setLineDash([2, 5]);
    ctx.beginPath(); ctx.moveTo(c.x0, c.y0); ctx.lineTo(ex, ey); ctx.stroke(); ctx.setLineDash([]);
    withBox(c, () => {
      ctx.shadowColor = 'rgba(245,165,36,' + g + ')'; ctx.shadowBlur = 6 + g * 14;
      ctx.fillStyle = amberFill(-c.h / 2, c.h / 2);
      boxPath(c, 0, 3); ctx.fill();
      ctx.shadowBlur = 0;
      // grip notches
      ctx.fillStyle = 'rgba(60,38,4,.55)';
      const along = c.w >= c.h;
      for (let k = -1; k <= 1; k++) {
        if (along) ctx.fillRect(k * 7 - 1, -c.h / 2 + 2.5, 2, c.h - 5);
        else ctx.fillRect(-c.w / 2 + 2.5, k * 7 - 1, c.w - 5, 2);
      }
    });
    drawHintRing(c, now);
  }

  function drawRotor(c, now) {
    const g = glow(c, now);
    // ghost of the other position
    const other = c.angles[c.state ? 0 : 1], d = (0.5 - c.off) * c.len;
    ctx.save();
    ctx.translate(c.px + Math.cos(other) * d, c.py + Math.sin(other) * d); ctx.rotate(other);
    ctx.strokeStyle = 'rgba(245,165,36,.22)'; ctx.lineWidth = 1.2; ctx.setLineDash([3, 4]);
    rr(-c.w / 2, -c.h / 2, c.w, c.h, 4); ctx.stroke();
    ctx.restore(); ctx.setLineDash([]);
    withBox(c, () => {
      ctx.shadowColor = 'rgba(245,165,36,' + g + ')'; ctx.shadowBlur = 6 + g * 14;
      ctx.fillStyle = amberFill(-c.h / 2, c.h / 2);
      boxPath(c, 0, 4); ctx.fill();
      ctx.shadowBlur = 0;
    });
    ctx.fillStyle = '#23262b'; ctx.beginPath(); ctx.arc(c.px, c.py, 9, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = COL.amber; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = COL.amberHi; ctx.beginPath(); ctx.arc(c.px, c.py, 2.6, 0, Math.PI * 2); ctx.fill();
    drawHintRing(c, now);
  }

  function drawTile(t, now) {
    const b = t.body, r = C.TILE / 2;
    ctx.save();
    ctx.translate(b.position.x, b.position.y);
    ctx.fillStyle = 'rgba(0,0,0,.36)'; ctx.beginPath(); ctx.arc(1.5, 3.5, r, 0, Math.PI * 2); ctx.fill();
    // lighting stays fixed while the ball turns underneath it
    const g = ctx.createRadialGradient(-7, -9, 2, 0, 0, r);
    g.addColorStop(0, '#fffdf6'); g.addColorStop(0.55, COL.ivoryA); g.addColorStop(1, COL.ivoryB);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = COL.ivoryEdge; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(0, 0, r - 0.5, 0, Math.PI * 2); ctx.stroke();
    ctx.rotate(b.angle);
    // the letter, an engraved ring and the brass weight all spin with the ball
    ctx.strokeStyle = 'rgba(120,108,82,.28)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, r - 4.5, Math.PI * 0.62, Math.PI * 2.38); ctx.stroke();
    ctx.fillStyle = COL.amberLo; ctx.beginPath(); ctx.arc(0, r - 4.5, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = COL.glyph; ctx.font = '800 25px ui-sans-serif, system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(t.ch, 0, 0.5);
    if (G.over === 'win' && t.slot >= 0) {
      const k = Math.max(0, Math.min(1, (now - G.winAt - t.slot * 90) / 260));
      ctx.strokeStyle = 'rgba(126,212,146,' + k * 0.9 + ')'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(0, 0, r - 1, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  function spawnConfetti() {
    if (reduceMotion) return;
    G.sim.slots.forEach((s, i) => {
      for (let k = 0; k < 16; k++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.5, v = 3 + Math.random() * 6;
        G.particles.push({
          x: s.cx, y: s.y0, vx: Math.cos(a) * v, vy: Math.sin(a) * v, born: i * 90,
          life: 900 + Math.random() * 700, r: 1.5 + Math.random() * 2.5,
          col: [COL.amber, COL.ivoryA, COL.green, COL.amberHi][k % 4],
        });
      }
    });
  }
  function drawParticles(now, dt) {
    if (!G.particles.length) return;
    const age = now - G.winAt;
    G.particles = G.particles.filter((p) => age - p.born < p.life);
    for (const p of G.particles) {
      const a = age - p.born; if (a < 0) continue;
      p.vy += 0.16 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      ctx.globalAlpha = Math.max(0, 1 - a / p.life); ctx.fillStyle = p.col;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function draw(now, dt) {
    const sim = G.sim;
    ctx.setTransform(G.scale, 0, 0, G.scale, 0, 0);
    drawBackground();
    drawZones(sim.level);
    drawWalls(sim);
    drawTray(sim, now);
    drawTrayMarks(sim);
    for (const c of sim.plates) drawPlate(sim, c, now);
    drawLinks(sim);
    for (const c of sim.comps) if (c.type === 'gate') drawGate(c, now);
    for (const c of sim.seesaws) drawSeesaw(c);
    for (const t of sim.tiles) drawTile(t, now);
    drawLids(sim);
    for (const c of sim.wheels) drawWheel(c);
    for (const c of sim.comps) {
      if (c.type === 'pin') drawPin(sim, c, now);
      else if (c.type === 'rotor') drawRotor(c, now);
      else if (c.type === 'wbtn') drawWheelButton(c, now);
    }
    if (G.grid) drawGrid();
    drawParticles(now, dt);
  }

  // ---- main loop (fixed timestep) -----------------------------------------

  const STEP = 1000 / 60;
  function frame(now) {
    const dtMs = Math.min(100, now - (G.last || now));
    G.last = now; G.acc += dtMs;
    let n = 0;
    while (G.acc >= STEP && n < 5) { G.sim.step(); G.acc -= STEP; n++; }
    if (G.acc > STEP * 5) G.acc = 0;
    if (G.hintId && now > G.hintUntil) { G.hintId = null; $('hint').classList.remove('armed'); }
    checkOutcome();
    draw(now, dtMs / STEP);
    requestAnimationFrame(frame);
  }

  // test / debugging hook
  window.__game = { G, load, act, undo, restart, hint };

  const start = parseInt((location.hash || '').slice(1), 10);
  resize();
  if (/grid/.test(location.hash)) G.grid = true;
  load(start >= 1 && start <= LEVELS.length ? start - 1 : 0);
  requestAnimationFrame(frame);
})();
