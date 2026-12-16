/*
 * Letterworks — simulation core.
 *
 * A small purpose-built rigid-body simulator. The game only ever has two
 * kinds of free body - identical letter balls, and arms on a single hinge -
 * plus parts that are fixed or driven along a set path, so this replaces a
 * general physics engine with exactly that: circles against boxes, circles
 * against circles, and one-degree-of-freedom hinges, solved with sequential
 * impulses. Gravity, momentum, rolling, friction and stacking are all real;
 * nothing is tweened or scripted.
 *
 * No DOM access, so the same code runs in the browser and in the headless
 * verifier (tools/verify.js).
 *
 * Determinism: the stepping code uses only + - * / and Math.sqrt (exactly
 * specified by IEEE 754) with its own sin/cos, so every JavaScript engine
 * produces bit-identical results. Every Sim is built from scratch from level
 * data, stepped with a fixed timestep, and only ever changed through
 * `act(id)`. The action log (tick + component id) is therefore enough to
 * reproduce any state exactly, which is how undo works (see Sim.replay).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LetterSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const U = 30;                 // one grid unit in board pixels
  const C = {
    W: 540, H: 900, U,          // 18 x 30 grid units
    TILE: 44,                   // ball diameter
    WALL: 12,                   // standard wall thickness: a 2-unit channel leaves 48 px for a 44 px ball
    SLOT_W: 48, DIV: 12, PITCH: 60, SLOT_D: 54,
    LID: 5, SEAT: 28,           // cup lid thickness; depth of a seated ball's centre below the rim
    ROW_TOP: 810,               // grid row 27
    LEDGE: 48, LEDGE_DROP: 12,
    SUB: 8,                     // physics substeps per 1/60 s tick
    ITER: 10,                   // impulse iterations per substep
    GRAVITY: 0.39,              // px per tick^2
    FRICTION: 0.5,              // ball against machine parts (ball against ball is frictionless)
    ROLL_RES: 0.02,             // rolling resistance, as a fraction of gravity
    TRAY_VX: 4.4,               // sideways speed limit inside the felt-lined tray (px per tick)
    VMAX: 12,                   // ball speed cap (px per tick)
    SETTLE_TICKS: 24,
    IDLE_LIMIT: 60 * 45,        // freeze the clock if nothing was touched for 45 s
    GATE_TICKS: 16, ROTOR_TICKS: 20, PIN_TICKS: 10, WHEEL_TICKS: 44,
  };
  const BALL_R = C.TILE / 2;
  const BALL_M = 0.002 * 3.141592653589793 * BALL_R * BALL_R;   // same mass scale the arms are sized in
  const BALL_I = 0.5 * BALL_M * BALL_R * BALL_R;

  // ---- portable maths ------------------------------------------------------

  const PI = 3.141592653589793, TAU = 2 * PI;
  /** sin from arithmetic only (Math.sin may differ in the last bit between engines). */
  function sin(x) {
    x = x - TAU * Math.floor((x + PI) / TAU);
    if (x > PI / 2) x = PI - x; else if (x < -PI / 2) x = -PI - x;
    const q = x * x;
    return x * (1 + q * (-1 / 6 + q * (1 / 120 + q * (-1 / 5040 + q * (1 / 362880 + q * (-1 / 39916800 + q * (1 / 6227020800 + q * (-1 / 1307674368000))))))));
  }
  function cos(x) { return sin(x + PI / 2); }
  function hyp(x, y) { return Math.sqrt(x * x + y * y); }
  /** Angle of a unit vector, by Newton steps on the sin/cos above. */
  function angleOf(ux, uy) {
    const ax = ux < 0 ? -ux : ux, ay = uy < 0 ? -uy : uy;
    let a = ax >= ay ? (ux > 0 ? uy / ux : PI + uy / ux) : (uy > 0 ? PI / 2 - ux / uy : -PI / 2 - ux / uy);
    for (let i = 0; i < 6; i++) a += uy * cos(a) - ux * sin(a);
    return a;
  }
  const DEG = PI / 180;

  // ---- geometry helpers (shared with level definitions) -------------------
  // A box is { x, y, w, h, ux, uy } : centre, size, unit vector of its long
  // (w) axis. `a` is carried along for drawing only.

  function box(x, y, w, h, a) { return { x, y, w, h, a: a || 0, ux: cos(a || 0), uy: sin(a || 0) }; }

  /** Axis-aligned block from its top-left corner (pixels). */
  function R(x, y, w, h) { return { x: x + w / 2, y: y + h / 2, w, h, a: 0, ux: 1, uy: 0 }; }

  /** Box whose centre-line runs between two points (pixels). */
  function seg(x1, y1, x2, y2, t, cap) {
    const dx = x2 - x1, dy = y2 - y1, len = hyp(dx, dy), ux = dx / len, uy = dy / len;
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2, w: len + 2 * (cap || 0), h: t, ux, uy, a: angleOf(ux, uy) };
  }

  /**
   * Slab whose working surface runs from (x1,y1) to (x2,y2) in pixels; the
   * thickness extends below a left-to-right line.
   */
  function S(x1, y1, x2, y2, t) {
    t = t || C.WALL;
    const b = seg(x1, y1, x2, y2, t);
    b.x += -b.uy * t / 2; b.y += b.ux * t / 2;
    return b;
  }

  /**
   * Wall along a grid line, in GRID UNITS: the centre-line runs from (x1,y1)
   * to (x2,y2) and the ends are squared off half a thickness beyond them, so
   * walls that meet at a grid point join cleanly.
   */
  function W(x1, y1, x2, y2, t) {
    t = t || C.WALL;
    return seg(x1 * U, y1 * U, x2 * U, y2 * U, t, t / 2);
  }

  /**
   * Circular housing of inner radius r (pixels) made of straight segments.
   * `gaps` is a list of [fromDeg, toDeg] openings (0 = east, 90 = down).
   */
  function ring(cx, cy, r, gaps, t) {
    t = t || 10;
    const n = 36, out = [], inGap = (d) => (gaps || []).some(([a, b]) => {
      const x = ((d - a) % 360 + 360) % 360; return x <= ((b - a) % 360 + 360) % 360;
    });
    const half = (r + t) * sin(PI / n) / cos(PI / n);
    for (let i = 0; i < n; i++) {
      const d = (i + 0.5) * 360 / n;
      if (inGap(d)) continue;
      const a = d * DEG, rc = r + t / 2;
      out.push(box(cx + cos(a) * rc, cy + sin(a) * rc, t, 2 * half + 1, a));
    }
    return out;
  }

  /**
   * Layout of the destination tray for an N-letter word. Cup dividers and the
   * two drop shafts sit on grid lines: `shaftL` / `shaftR` are the 2-unit
   * columns directly above the two ledges (x0/x1 are their wall centre-lines
   * in pixels, gx0/gx1 the same in grid units).
   */
  function tray(n) {
    const left = C.W / 2 - n * C.PITCH / 2, right = left + n * C.PITCH;   // outer divider centre-lines
    const top = C.ROW_TOP, bot = top + C.SLOT_D, hd = C.DIV / 2;
    const slots = [];
    for (let i = 0; i < n; i++) {
      const x0 = left + hd + i * C.PITCH;
      slots.push({ x0, x1: x0 + C.SLOT_W, cx: x0 + C.SLOT_W / 2, cy: top + C.SEAT, y0: top, y1: bot });
    }
    const lx = left - 2 * U, rx = right + 2 * U;                          // shaft outer wall centre-lines
    const walls = [];
    for (let i = 0; i <= n; i++) walls.push(R(left - hd + i * C.PITCH, top, C.DIV, C.SLOT_D));
    // each cup has two 45-degree shoulders so a ball always seats dead centre
    const d = (BALL_R + 6) * Math.SQRT1_2;
    slots.forEach((s) => {
      walls.push(Object.assign(box(s.cx - d, s.cy + d, 12, 26, -PI / 4), { hidden: true }));
      walls.push(Object.assign(box(s.cx + d, s.cy + d, 12, 26, PI / 4), { hidden: true }));
    });
    walls.push(R(lx - hd, bot, rx - lx + C.DIV, 18));                     // floor
    walls.push(S(lx + hd, top - C.LEDGE_DROP, left - hd, top, 24));       // left ledge
    walls.push(S(right + hd, top, rx - hd, top - C.LEDGE_DROP, 24));      // right ledge
    walls.push(R(lx + hd, top + 6, C.LEDGE, C.SLOT_D - 6));               // ledge fill
    walls.push(R(right + hd, top + 6, C.LEDGE, C.SLOT_D - 6));
    walls.push(R(lx - hd, top - 4 * U, C.DIV, 4 * U + C.SLOT_D));         // end walls (4 units tall)
    walls.push(R(rx - hd, top - 4 * U, C.DIV, 4 * U + C.SLOT_D));
    return {
      n, left, right, top, bot, slots, walls, ledgeY: top - C.LEDGE_DROP,
      shaftL: { x0: lx, x1: left, cx: lx + U, gx0: lx / U, gx1: left / U, gcx: lx / U + 1 },
      shaftR: { x0: right, x1: rx, cx: rx - U, gx0: right / U, gx1: rx / U, gcx: rx / U - 1 },
      gtop: (top - 4 * U) / U,                                            // grid row where the end walls start
    };
  }

  // ---- simulation ---------------------------------------------------------

  /**
   * A mover is a rigid group of shapes with an origin, an angle and a
   * velocity. Kinematic movers (gates, lifts, rotors, wheels) are driven
   * along their path; dynamic ones (seesaw arms) are hinged at the origin and
   * respond to the balls.
   */
  function Mover(x, y) {
    this.x = x; this.y = y; this.a = 0; this.c = 1; this.s = 0;
    this.vx = 0; this.vy = 0; this.w = 0;
    this.invI = 0;                 // 0 = kinematic
    this.shapes = [];
  }
  Mover.prototype.add = function (lx, ly, w, h, la, mu) {
    const sh = {
      own: this, lx, ly, hw: w / 2, hh: h / 2, lux: cos(la || 0), luy: sin(la || 0),
      x: 0, y: 0, ux: 1, uy: 0, br: hyp(w / 2, h / 2), r: 0, mu, on: true,
    };
    this.shapes.push(sh);
    return sh;
  };
  Mover.prototype.addCircle = function (lx, ly, r, mu) {
    const sh = { own: this, lx, ly, hw: 0, hh: 0, lux: 1, luy: 0, x: 0, y: 0, ux: 1, uy: 0, br: r, r, mu, on: true };
    this.shapes.push(sh);
    return sh;
  };
  Mover.prototype.place = function () {
    const c = this.c = cos(this.a), s = this.s = sin(this.a);
    for (const sh of this.shapes) {
      sh.x = this.x + sh.lx * c - sh.ly * s; sh.y = this.y + sh.lx * s + sh.ly * c;
      sh.ux = sh.lux * c - sh.luy * s; sh.uy = sh.lux * s + sh.luy * c;
    }
  };
  Object.defineProperty(Mover.prototype, 'angle', { get() { return this.a; } });   // for the renderer

  function Sim(level) {
    this.level = level;
    this.tick = 0;
    this.history = [];
    this.lastActTick = 0;
    this.calm = 0;
    this.settled = false;
    this.frozen = false;

    this.tray = tray(level.word.length);
    this.shapes = [];            // everything a ball can touch
    this.walls = [];             // drawing list for the static ones
    const addShape = (sh) => { this.shapes.push(sh); return sh; };
    const fixed = (w, mu) => addShape({
      own: null, x: w.x, y: w.y, hw: w.w / 2, hh: w.h / 2, ux: w.ux, uy: w.uy,
      br: hyp(w.w / 2, w.h / 2), r: 0, mu, on: true,
    });
    const addWall = (w, kind) => {
      // the tray is polished: balls coast across it without losing speed
      fixed(w, kind === 'tray' ? 0 : C.FRICTION);
      this.walls.push({ x: w.x, y: w.y, w: w.w, h: w.h, a: w.a || 0, kind: w.hidden ? 'frame' : kind });
    };
    this._fixed = fixed;
    this.tray.walls.forEach((w) => addWall(w, 'tray'));
    // invisible frame so nothing can ever leave the board
    [R(-40, -200, 40, C.H + 400), R(C.W, -200, 40, C.H + 400), R(-40, C.H, C.W + 80, 40)]
      .forEach((w) => addWall(w, 'frame'));
    (level.walls || []).forEach((w) => addWall(w, 'wall'));

    this.comps = [];
    this.byId = {};
    this.movers = [];
    const addComp = (c) => { this.comps.push(c); this.byId[c.id] = c; };
    const addMover = (m) => { m.place(); this.movers.push(m); m.shapes.forEach(addShape); return m; };

    (level.pins || []).forEach((p) => {
      const horiz = p.dir !== 'v';
      const w = horiz ? p.len : 8, h = horiz ? 8 : p.len;
      addComp({
        type: 'pin', id: p.id, x: p.x, y: p.y, w, h, a: 0, horiz, knob: p.knob || (horiz ? 'r' : 'u'),
        removed: false, removedTick: -1, locked: !!p.locked,
        shape: fixed(R(p.x - w / 2, p.y - h / 2, w, h), C.FRICTION),
      });
    });

    (level.gates || []).forEach((g) => {
      // A gate is a bar that slides between two positions. Variants:
      //   ctrl:false  not tappable - driven by a pressure plate or trigger
      //   group       mechanically linked: one tap moves every gate in the group
      //   parts       extra rigid pieces that travel with it (a lift's column)
      //   ticks       travel time (lifts move slowly enough to carry a ball)
      const shapes = [{ dx: 0, dy: 0, w: g.w, h: g.h, a: g.a || 0 }].concat(g.parts || []);
      const m = new Mover(g.x, g.y);
      shapes.forEach((q) => m.add(q.dx, q.dy, q.w, q.h, q.a || 0, C.FRICTION));
      const c = {
        type: 'gate', id: g.id, x0: g.x, y0: g.y, x: g.x, y: g.y, w: g.w, h: g.h, a: g.a || 0,
        slide: g.slide, open: !!g.open, base: !!g.open, p: g.open ? 1 : 0,
        ctrl: g.ctrl !== false, group: g.group || null, look: g.look || 'gate', shapes,
        ticks: g.ticks || C.GATE_TICKS, mover: m,
      };
      placeGate(c); m.vx = 0; m.vy = 0;
      addMover(m);
      addComp(c);
    });

    (level.rotors || []).forEach((r) => {
      // bar of length `len`, pivoting at `pivot`; `off` is where the pivot sits
      // along the bar (0 = one end, 0.5 = centre).
      const off = r.off == null ? 0.5 : r.off, m = new Mover(r.pivot[0], r.pivot[1]);
      m.add((0.5 - off) * r.len, 0, r.len, r.thick || 10, 0, C.FRICTION);
      const c = {
        type: 'rotor', id: r.id, px: r.pivot[0], py: r.pivot[1], len: r.len, w: r.len, h: r.thick || 10,
        off, angles: r.angles.map((d) => d * DEG), state: r.state || 0, p: r.state ? 1 : 0, mover: m,
      };
      placeRotor(c); m.w = 0;
      addMover(m);
      addComp(c);
    });

    // Counterweighted seesaws: a real dynamic arm on a hinge. `arm` gives the
    // bar's extent either side of the pivot, `weight` the counterweight block.
    // The hinge has end stops at `min`/`max` degrees.
    this.seesaws = (level.seesaws || []).map((q) => {
      const [px, py] = q.pivot, [a0, a1] = q.arm, th = q.thick || 10, wt = q.weight;
      const m = new Mover(px, py);
      m.add((a0 + a1) / 2, 0, a1 - a0, th, 0, C.FRICTION);
      m.add(wt.at, wt.dy || 0, wt.w, wt.h, 0, C.FRICTION);
      // mass, centre of mass and moment of inertia about the hinge
      const parts = [
        { m: 0.001 * (a1 - a0) * th, x: (a0 + a1) / 2, y: 0, w: a1 - a0, h: th },
        { m: wt.density * wt.w * wt.h, x: wt.at, y: wt.dy || 0, w: wt.w, h: wt.h },
      ];
      let M = 0, mx = 0, my = 0, I = 0;
      parts.forEach((p) => { M += p.m; mx += p.m * p.x; my += p.m * p.y; I += p.m * ((p.w * p.w + p.h * p.h) / 12 + p.x * p.x + p.y * p.y); });
      m.invI = 1 / I;
      const c = {
        type: 'seesaw', id: q.id, px, py, arm: q.arm, th, weight: wt, mover: m, body: m /* drawn from m.angle */,
        min: q.min * DEG, max: q.max * DEG, M, cx: mx / M, cy: my / M, stopMin: 0, stopMax: 0, lastA: 0,
      };
      // the closed position's stop, drawn under the counterweight (the hinge limit does the work)
      this.walls.push(Object.assign(R(px + wt.at - 8, py + (wt.dy || 0) + wt.h / 2, 16, 8), { kind: 'wall' }));
      addMover(m);
      this.byId[c.id] = c;
      return c;
    });

    // Wheels: four paddles turning inside a housing (built from level walls).
    // Each tap of one of its two buttons indexes it a quarter turn.
    this.wheels = (level.wheels || []).map((q) => {
      const m = new Mover(q.x, q.y);
      m.addCircle(0, 0, 9, C.FRICTION);
      for (let k = 0; k < 4; k++) {
        const a = PI / 4 + k * PI / 2;
        m.add(cos(a) * q.r / 2, sin(a) * q.r / 2, q.r, 8, a, C.FRICTION);
      }
      const c = { type: 'wheel', id: q.id, x: q.x, y: q.y, r: q.r, mover: m, body: m, steps: 0, a: 0 };
      addMover(m);
      this.byId[c.id] = c;
      [['<', -1], ['>', 1]].forEach(([suffix, dir]) => {
        const btn = { type: 'wbtn', id: q.id + suffix, wheel: c, dir, x: q.x + dir * (q.bx || q.r + 34), y: q.y + (q.by || 0), w: 30, h: 30, a: 0 };
        this.comps.push(btn); this.byId[btn.id] = btn;
      });
      return c;
    });

    // Pressure plates / tripwires: a zone that senses a ball resting on (or
    // crossing) it. mode 'hold' keeps its targets switched while weighted;
    // mode 'latch' fires its targets once, the first time a ball arrives.
    this.plates = (level.plates || []).map((q) => {
      const c = { type: 'plate', id: q.id, seg: q.seg, zone: q.zone, targets: q.targets, mode: q.mode || 'hold', pressed: false, fired: false, firedTick: -1 };
      this.byId[c.id] = c;
      return c;
    });

    this.tiles = (level.tiles || []).map((t, i) => ({
      ch: t.ch, index: i, seated: false, slot: -1, touch: false,
      // (named `body` for the renderer: position, angle, and velocity per substep)
      body: { position: { x: t.x, y: t.y }, velocity: { x: 0, y: 0 }, angle: 0, angularVelocity: 0 },
      last: { x: t.x, y: t.y, a: 0 },
    }));

    this.slots = this.tray.slots.map((s) => Object.assign({ tile: null, lid: null, lidTick: -1 }, s));
    this._contacts = [];
    this._tmp = { nx: 0, ny: 0, sep: 0, cx: 0, cy: 0 };
    this._capture();
  }

  function placeGate(c) {
    const m = c.mover, x = c.x0 + c.slide[0] * c.p, y = c.y0 + c.slide[1] * c.p;
    m.vx = x - m.x; m.vy = y - m.y; m.x = x; m.y = y;
    c.x = x; c.y = y;
  }
  function rotorAngle(c) {
    // smoothstep keeps the start and stop of the swing gentle
    const s = c.p * c.p * (3 - 2 * c.p);
    return c.angles[0] + (c.angles[1] - c.angles[0]) * s;
  }
  function placeRotor(c) {
    const m = c.mover, a = rotorAngle(c), d = (0.5 - c.off) * c.len;
    m.w = a - m.a; m.a = a;
    c.a = a; c.x = c.px + cos(a) * d; c.y = c.py + sin(a) * d;
  }

  Sim.prototype.canAct = function (id) {
    const c = this.byId[id];
    if (!c) return false;
    if (c.type === 'pin') return !c.removed && !c.locked;
    if (c.type === 'gate') return c.ctrl;
    return c.type === 'rotor' || c.type === 'wbtn';
  };

  /** Operate a component (used by both the player and by triggers). */
  Sim.prototype._operate = function (c) {
    if (c.type === 'pin') {
      if (c.removed) return;
      c.removed = true; c.removedTick = this.tick;
      c.shape.on = false;
    } else if (c.type === 'gate') {
      // linked gates move together
      const set = c.group ? this.comps.filter((o) => o.type === 'gate' && o.group === c.group) : [c];
      set.forEach((o) => { o.open = !o.open; });
    } else if (c.type === 'rotor') {
      c.state = c.state ? 0 : 1;
    } else if (c.type === 'wbtn') {
      c.wheel.steps += c.dir;
    }
    this.calm = 0; this.settled = false; this.frozen = false;
  };

  /** Apply a player action right now. Returns false if it is not possible. */
  Sim.prototype.act = function (id) {
    if (!this.canAct(id)) return false;
    this._operate(this.byId[id]);
    this.history.push({ tick: this.tick, id });
    this.lastActTick = this.tick;
    return true;
  };

  /** Let the balls drive the machine: plates, triggers. */
  Sim.prototype._sense = function () {
    for (const pl of this.plates) {
      const [x0, y0, x1, y1] = pl.zone;
      let on = false;
      for (const t of this.tiles) {
        const p = t.body.position;
        if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) { on = true; break; }
      }
      if (on !== pl.pressed) { pl.pressed = on; this.calm = 0; }
      if (pl.mode === 'hold') {
        for (const id of pl.targets) { const g = this.byId[id]; g.open = g.base ? !on : on; }
      } else if (on && !pl.fired) {
        pl.fired = true; pl.firedTick = this.tick;
        for (const id of pl.targets) this._operate(this.byId[id]);
      }
    }
  };

  /** Advance the driven parts one substep along their paths. */
  Sim.prototype._mechanisms = function () {
    let moving = false;
    for (const w of this.wheels) {
      const target = w.steps * PI / 2, m = w.mover;
      if (w.a !== target) {
        const d = PI / 2 / (C.WHEEL_TICKS * C.SUB);
        w.a = target > w.a ? Math.min(target, w.a + d) : Math.max(target, w.a - d);
        m.w = w.a - m.a; m.a = w.a; m.place(); moving = true;
      } else m.w = 0;
    }
    for (const c of this.comps) {
      if (c.type === 'gate') {
        const target = c.open ? 1 : 0;
        if (c.p !== target) {
          const d = 1 / (c.ticks * C.SUB);
          c.p = target > c.p ? Math.min(1, c.p + d) : Math.max(0, c.p - d);
          placeGate(c); c.mover.place(); moving = true;
        } else { c.mover.vx = 0; c.mover.vy = 0; }
      } else if (c.type === 'rotor') {
        const target = c.state ? 1 : 0;
        if (c.p !== target) {
          const d = 1 / (C.ROTOR_TICKS * C.SUB);
          c.p = target > c.p ? Math.min(1, c.p + d) : Math.max(0, c.p - d);
          placeRotor(c); c.mover.place(); moving = true;
        } else c.mover.w = 0;
      }
    }
    return moving;
  };

  /**
   * Closest-feature test between a ball centre and a shape. Fills `out` with
   * the unit normal (shape -> ball), the separation (negative when
   * overlapping) and the contact point; returns false when out of range.
   */
  const MARGIN = 0.3;
  function touch(px, py, sh, out) {
    const dx = px - sh.x, dy = py - sh.y, reach = sh.br + BALL_R + MARGIN;
    if (dx > reach || dx < -reach || dy > reach || dy < -reach) return false;
    if (sh.r) {
      const d = hyp(dx, dy), sep = d - sh.r - BALL_R;
      if (sep > MARGIN || d === 0) return false;
      out.nx = dx / d; out.ny = dy / d; out.sep = sep;
      out.cx = sh.x + out.nx * sh.r; out.cy = sh.y + out.ny * sh.r;
      return true;
    }
    const lx = dx * sh.ux + dy * sh.uy, ly = -dx * sh.uy + dy * sh.ux;
    let qx = lx > sh.hw ? sh.hw : lx < -sh.hw ? -sh.hw : lx;
    let qy = ly > sh.hh ? sh.hh : ly < -sh.hh ? -sh.hh : ly;
    let nx, ny, sep;
    if (qx === lx && qy === ly) {
      // centre inside the box: leave through the nearest face
      const ex = sh.hw - (lx < 0 ? -lx : lx), ey = sh.hh - (ly < 0 ? -ly : ly);
      if (ex < ey) { nx = lx < 0 ? -1 : 1; ny = 0; qx = nx * sh.hw; sep = -ex - BALL_R; }
      else { nx = 0; ny = ly < 0 ? -1 : 1; qy = ny * sh.hh; sep = -ey - BALL_R; }
    } else {
      const ex = lx - qx, ey = ly - qy, d = hyp(ex, ey);
      sep = d - BALL_R;
      if (sep > MARGIN) return false;
      nx = ex / d; ny = ey / d;
    }
    out.nx = nx * sh.ux - ny * sh.uy; out.ny = nx * sh.uy + ny * sh.ux; out.sep = sep;
    out.cx = sh.x + qx * sh.ux - qy * sh.uy; out.cy = sh.y + qx * sh.uy + qy * sh.ux;
    return true;
  }

  /** One physics substep: forces, contacts, impulses, integration, clean-up. */
  Sim.prototype._physics = function () {
    const g = C.GRAVITY / (C.SUB * C.SUB), tiles = this.tiles, shapes = this.shapes;
    const vmax = C.VMAX / C.SUB, trayV = C.TRAY_VX / C.SUB;

    // forces
    for (const t of tiles) { t.body.velocity.y += g; t.touch = false; }
    for (const c of this.seesaws) {
      const m = c.mover;
      m.w += c.M * g * (c.cx * m.c - c.cy * m.s) * m.invI;   // gravity torque about the hinge
      m.w *= 0.99;
      c.stopMin = 0; c.stopMax = 0;
    }

    // contacts
    const cs = this._contacts, tmp = this._tmp; let n = 0;
    for (let i = 0; i < tiles.length; i++) {
      const p = tiles[i].body.position;
      for (let k = 0; k < shapes.length; k++) {
        const sh = shapes[k];
        if (!sh.on || !touch(p.x, p.y, sh, tmp)) continue;
        const c = cs[n] || (cs[n] = {}); n++;
        c.t = tiles[i]; c.o = null; c.sh = sh; c.nx = tmp.nx; c.ny = tmp.ny; c.sep = tmp.sep;
        c.cx = tmp.cx; c.cy = tmp.cy; c.jn = 0; c.jt = 0;
        c.mu = tiles[i].seated ? 0 : sh.mu;
      }
      for (let j = i + 1; j < tiles.length; j++) {
        const q = tiles[j].body.position, dx = p.x - q.x, dy = p.y - q.y;
        if (dx > 46 || dx < -46 || dy > 46 || dy < -46) continue;
        const d = hyp(dx, dy), sep = d - 2 * BALL_R;
        if (sep > MARGIN || d === 0) continue;
        const c = cs[n] || (cs[n] = {}); n++;
        c.t = tiles[i]; c.o = tiles[j]; c.sh = null; c.nx = dx / d; c.ny = dy / d; c.sep = sep; c.jn = 0; c.jt = 0; c.mu = 0;
      }
    }

    // sequential impulses
    for (let it = 0; it < C.ITER; it++) {
      for (let k = 0; k < n; k++) {
        const c = cs[k], b = c.t.body, v = b.velocity, nx = c.nx, ny = c.ny;
        const bias = c.sep > 0 ? -c.sep : 0;      // may close a remaining gap, never deepen an overlap
        if (c.o) {
          const u = c.o.body.velocity;
          const vn = (v.x - u.x) * nx + (v.y - u.y) * ny;
          let j = c.jn + (bias - vn) * BALL_M / 2; if (j < 0) j = 0;
          const d = (j - c.jn) / BALL_M; c.jn = j;
          v.x += d * nx; v.y += d * ny; u.x -= d * nx; u.y -= d * ny;
          continue;
        }
        const m = c.sh.own;
        let sx = 0, sy = 0, rn = 0, rt = 0, rx = 0, ry = 0;
        const tx = -ny, ty = nx;
        if (m) {
          rx = c.cx - m.x; ry = c.cy - m.y;
          sx = m.vx - m.w * ry; sy = m.vy + m.w * rx;       // surface velocity at the contact
          rn = rx * ny - ry * nx; rt = rx * ty - ry * tx;
        }
        // normal
        const vn = (v.x - sx) * nx + (v.y - sy) * ny;
        const kn = 1 / BALL_M + (m ? rn * rn * m.invI : 0);
        let j = c.jn + (bias - vn) / kn; if (j < 0) j = 0;
        let d = j - c.jn; c.jn = j;
        v.x += d * nx / BALL_M; v.y += d * ny / BALL_M;
        if (m && m.invI) m.w -= d * rn * m.invI;
        if (j > 0 && c.mu > 0) c.t.touch = true;
        // friction (the ball's spin takes part, so it rolls)
        if (c.mu > 0) {
          if (m && m.invI) { sx = m.vx - m.w * ry; sy = m.vy + m.w * rx; }
          const vt = (v.x - sx) * tx + (v.y - sy) * ty - b.angularVelocity * BALL_R;
          const kt = 3 / BALL_M + (m ? rt * rt * m.invI : 0), lim = c.mu * c.jn;
          let f = c.jt - vt / kt; if (f > lim) f = lim; else if (f < -lim) f = -lim;
          d = f - c.jt; c.jt = f;
          v.x += d * tx / BALL_M; v.y += d * ty / BALL_M;
          b.angularVelocity -= d * BALL_R / BALL_I;
          if (m && m.invI) m.w -= d * rt * m.invI;
        }
      }
      // hinge end stops take part in the solve, so a counterweight's preload is felt
      for (const c of this.seesaws) {
        const m = c.mover;
        if (m.a >= c.max) { let s = c.stopMax + m.w; if (s < 0) s = 0; m.w -= s - c.stopMax; c.stopMax = s; }
        if (m.a <= c.min) { let s = c.stopMin - m.w; if (s < 0) s = 0; m.w += s - c.stopMin; c.stopMin = s; }
      }
    }

    // integrate
    let moving = false;
    for (const c of this.seesaws) {
      const m = c.mover, old = m.a;
      m.a += m.w;
      if (m.a > c.max) m.a = c.max; else if (m.a < c.min) m.a = c.min;
      if (m.a !== old) m.place();
      const da = m.a - c.lastA;
      if (da > 0.004 || da < -0.004) { c.lastA = m.a; moving = true; }
    }
    const rr = C.ROLL_RES * g / BALL_R;
    for (const t of tiles) {
      const b = t.body, v = b.velocity, p = b.position;
      if (t.seated) {
        // bottom-weighted: once cradled in a cup the ball swings upright like
        // a roly-poly toy (a damped restoring torque)
        b.angularVelocity = b.angularVelocity * 0.955 - wrap(b.angle) * 0.0008;
      } else {
        if (t.touch) {
          const w = b.angularVelocity;
          b.angularVelocity = w > rr ? w - rr : w < -rr ? w + rr : 0;
        }
        if (p.y > this.tray.ledgeY - 40) { if (v.x > trayV) v.x = trayV; else if (v.x < -trayV) v.x = -trayV; }
      }
      const sp = hyp(v.x, v.y);
      if (sp > vmax) { v.x *= vmax / sp; v.y *= vmax / sp; }
      p.x += v.x; p.y += v.y; b.angle += b.angularVelocity;
    }

    // push out whatever overlap is left
    for (let it = 0; it < 4; it++) {
      for (let k = 0; k < n; k++) {
        const c = cs[k], p = c.t.body.position;
        if (c.o) {
          const q = c.o.body.position, dx = p.x - q.x, dy = p.y - q.y, d = hyp(dx, dy), pen = 2 * BALL_R - d - 0.01;
          if (pen > 0 && d > 0) { const h = pen / 2 / d; p.x += dx * h; p.y += dy * h; q.x -= dx * h; q.y -= dy * h; }
        } else if (c.sh.on && touch(p.x, p.y, c.sh, tmp) && tmp.sep < -0.01) {
          p.x -= tmp.nx * (tmp.sep + 0.01); p.y -= tmp.ny * (tmp.sep + 0.01);
        }
      }
    }
    return moving;
  };

  /** Advance one fixed 1/60 s tick. Returns false if the world is at rest. */
  Sim.prototype.step = function () {
    if (this.settled || this.frozen) return false;
    let moving = false;
    for (let s = 0; s < C.SUB; s++) {
      this._sense();
      if (this._mechanisms()) moving = true;
      if (this._physics()) moving = true;
    }
    this.tick++;
    let calm = !moving;
    for (const t of this.tiles) {
      // judged on net travel from an anchor point
      const b = t.body, p = b.position, q = t.last;
      const dx = p.x - q.x, dy = p.y - q.y, da = b.angle - q.a;
      if (dx * dx + dy * dy > 0.25 || da > 0.3 || da < -0.3) { q.x = p.x; q.y = p.y; q.a = b.angle; calm = false; }
      if (t.seated) { const a = wrap(b.angle); if (a > 0.012 || a < -0.012) calm = false; }
    }
    this.calm = calm ? this.calm + 1 : 0;
    this._capture();
    this._seat();
    if (this.calm >= C.SETTLE_TICKS) this.settled = true;
    else if (this.tick - this.lastActTick > C.IDLE_LIMIT) this.frozen = true;
    return true;
  };

  function wrap(a) { return a - TAU * Math.floor((a + PI) / TAU); }

  /** A ball that has dropped into a cup is latched in by the cup's lid. */
  Sim.prototype._seat = function () {
    for (const s of this.slots) {
      const t = s.tile;
      if (s.lid || !t) continue;
      const p = t.body.position;
      if (p.y < s.cy - 2.5 || p.x - s.cx > 3 || p.x - s.cx < -3) continue;
      t.seated = true;                          // spins freely in the cup
      s.lid = this._fixed(R(s.cx - C.SLOT_W / 2 - 2, s.y0, C.SLOT_W + 4, C.LID), 0);
      s.lidTick = this.tick;
      this.calm = 0;
    }
  };

  Sim.prototype._capture = function () {
    for (const s of this.slots) s.tile = null;
    for (const t of this.tiles) {
      const p = t.body.position;
      t.slot = -1;
      if (p.y < C.ROW_TOP + 8) continue;
      for (let i = 0; i < this.slots.length; i++) {
        const s = this.slots[i];
        if (p.x > s.x0 - 2 && p.x < s.x1 + 2) {
          if (!s.tile || s.tile.body.position.y < p.y) s.tile = t;
          t.slot = i;
          break;
        }
      }
    }
  };

  Sim.prototype.status = function () {
    const word = this.level.word;
    let filled = 0, wrong = 0, spelled = '';
    this.slots.forEach((s, i) => {
      if (s.tile) { filled++; spelled += s.tile.ch; if (s.tile.ch !== word[i]) wrong++; } else spelled += '_';
    });
    const complete = filled === word.length;
    return { filled, wrong, spelled, complete, solved: complete && wrong === 0 };
  };

  /** Speed of a ball in px per tick. */
  Sim.prototype.speedOf = function (t) { return hyp(t.body.velocity.x, t.body.velocity.y) * C.SUB; };

  Sim.prototype.runUntilSettled = function (maxTicks) {
    let n = 0;
    while (n < (maxTicks || 6000) && this.step()) n++;
    return this.settled;
  };

  /** Exact fingerprint of the dynamic state – used by determinism tests. */
  Sim.prototype.fingerprint = function () {
    return this.tick + '|' + this.tiles.map((t) =>
      [t.body.position.x, t.body.position.y, t.body.angle].join(',')).join(';') +
      '|' + this.slots.map((s) => s.lidTick).join(',') +
      '|' + this.comps.map((c) => c.type === 'pin' ? +c.removed : c.p).join(',') +
      '|' + this.seesaws.map((c) => c.mover.a).join(',') + '|' + this.wheels.map((w) => w.a).join(',') +
      '|' + this.plates.map((q) => +q.pressed + '' + q.firedTick).join(',');
  };

  /**
   * Rebuild a level and re-apply an action log, stopping at `untilTick`.
   * Because the sim is deterministic this restores the exact earlier state.
   */
  Sim.replay = function (level, history, untilTick) {
    const sim = new Sim(level);
    for (const h of history) {
      while (sim.tick < h.tick && sim.step()) { /* advance */ }
      sim.act(h.id);
      sim.history[sim.history.length - 1].tick = h.tick;
    }
    if (untilTick != null) while (sim.tick < untilTick && sim.step()) { /* advance */ }
    return sim;
  };

  return { Sim, C, U, R, S, W, box, seg, tray, ring, sin, cos, DEG, BALL_R };
});
