/*
 * Letterworks — simulation core.
 *
 * Pure physics + mechanism logic with no DOM access, so the exact same code
 * runs in the browser and in the headless solution verifier (tools/verify.js).
 *
 * Determinism: every Sim is built from scratch from level data, stepped with
 * a fixed timestep, and only ever changed through `act(id)`. The action log
 * (tick + component id) is therefore enough to reproduce any state exactly,
 * which is how undo works (see Sim.replay).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('matter-js'));
  else root.LetterSim = factory(root.Matter);
})(typeof self !== 'undefined' ? self : this, function (Matter) {
  'use strict';
  const { Engine, Bodies, Body, Composite, Common } = Matter;

  const C = {
    W: 540, H: 900,
    TILE: 44,
    SLOT_W: 48, DIV: 14, PITCH: 62, SLOT_D: 52,
    LID: 5, SEAT: 28,   // cup lid thickness; depth of a seated ball's centre below the rim
    BALL_FRICTION: 0.5,
    ROW_TOP: 800,
    LEDGE: 64, LEDGE_DROP: 12,
    SUB: 2,            // physics substeps per 1/60 s tick
    VMAX: 11,          // tile speed cap (px per tick) – keeps tiles from tunnelling
    SETTLE_TICKS: 24,
    IDLE_LIMIT: 60 * 45, // freeze the clock if nothing was touched for 45 s
    GATE_TICKS: 16, ROTOR_TICKS: 20, PIN_TICKS: 10,
  };

  // ---- geometry helpers (shared with level definitions) -------------------

  /** Axis-aligned block from its top-left corner. */
  function R(x, y, w, h) { return { x: x + w / 2, y: y + h / 2, w, h, a: 0 }; }

  /**
   * Slab whose working surface runs from (x1,y1) to (x2,y2); the thickness
   * extends to the right-hand side of that direction (i.e. below a
   * left-to-right line). Used for ramps, rails and ledges.
   */
  function S(x1, y1, x2, y2, t) {
    t = t || 12;
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
    const nx = -Math.sin(a), ny = Math.cos(a);
    return { x: (x1 + x2) / 2 + nx * t / 2, y: (y1 + y2) / 2 + ny * t / 2, w: len, h: t, a };
  }

  /** Layout of the destination tray for an N-letter word. */
  function tray(n) {
    const rowW = n * C.PITCH + C.DIV;
    const left = C.W / 2 - rowW / 2, right = left + rowW;
    const top = C.ROW_TOP, bot = top + C.SLOT_D;
    const slots = [];
    for (let i = 0; i < n; i++) {
      const x0 = left + C.DIV + i * C.PITCH;
      slots.push({ x0, x1: x0 + C.SLOT_W, cx: x0 + C.SLOT_W / 2, cy: top + C.SEAT, y0: top, y1: bot });
    }
    const lx0 = left - C.LEDGE, rx1 = right + C.LEDGE;
    const walls = [];
    for (let i = 0; i <= n; i++) walls.push(R(left + i * C.PITCH, top, C.DIV, C.SLOT_D));
    // each cup has two 45-degree shoulders so a ball always seats dead centre
    const r = C.TILE / 2, d = (r + 6) * Math.SQRT1_2;
    slots.forEach((s) => {
      walls.push({ x: s.cx - d, y: s.cy + d, w: 12, h: 26, a: -Math.PI / 4, hidden: true });
      walls.push({ x: s.cx + d, y: s.cy + d, w: 12, h: 26, a: Math.PI / 4, hidden: true });
    });
    walls.push(R(lx0 - 12, bot, rowW + 2 * (C.LEDGE + 12), 18));          // floor
    walls.push(S(lx0, top - C.LEDGE_DROP, left, top, 24));                // left ledge
    walls.push(S(right, top, rx1, top - C.LEDGE_DROP, 24));               // right ledge
    walls.push(R(lx0, top + 6, C.LEDGE, C.SLOT_D - 6));                   // ledge fill
    walls.push(R(right, top + 6, C.LEDGE, C.SLOT_D - 6));
    walls.push(R(lx0 - 12, top - 130, 12, 130 + C.SLOT_D));               // end walls
    walls.push(R(rx1, top - 130, 12, 130 + C.SLOT_D));
    return {
      n, left, right, top, bot, slots, walls,
      // drop shafts that feed the two ledges
      shaftL: { x0: lx0, x1: lx0 + 56, cx: lx0 + 28 },
      shaftR: { x0: rx1 - 56, x1: rx1, cx: rx1 - 28 },
      ledgeY: top - C.LEDGE_DROP,
    };
  }

  // ---- simulation ---------------------------------------------------------

  function Sim(level) {
    this.level = level;
    this.tick = 0;
    this.history = [];
    this.lastActTick = 0;
    this.calm = 0;
    this.settled = false;
    this.frozen = false;

    Common._nextId = 0;
    Common._seed = 0;
    this.engine = Engine.create({ enableSleeping: false, positionIterations: 10, velocityIterations: 8 });
    this.engine.gravity.y = 1.4;
    const world = this.world = this.engine.world;
    const stat = { isStatic: true, friction: 1, frictionStatic: 0.5, restitution: 0 };

    this.tray = tray(level.word.length);
    this.walls = [];
    const addWall = (w, kind) => {
      // the tray is polished: balls coast across it without losing speed
      const b = Bodies.rectangle(w.x, w.y, w.w, w.h, Object.assign({ angle: w.a || 0 }, stat));
      if (kind === 'tray') b.friction = 0;      // (Matter resets static friction on creation)
      Composite.add(world, b);
      this.walls.push({ x: w.x, y: w.y, w: w.w, h: w.h, a: w.a || 0, kind: w.hidden ? 'frame' : kind });
    };
    this.tray.walls.forEach((w) => addWall(w, 'tray'));
    // invisible frame so nothing can ever leave the board
    [R(-40, -200, 40, C.H + 400), R(C.W, -200, 40, C.H + 400), R(-40, C.H, C.W + 80, 40)]
      .forEach((w) => addWall(w, 'frame'));
    (level.walls || []).forEach((w) => addWall(w, 'wall'));

    this.comps = [];
    this.byId = {};
    const addComp = (c) => { this.comps.push(c); this.byId[c.id] = c; Composite.add(world, c.body); };

    (level.pins || []).forEach((p) => {
      const horiz = p.dir !== 'v';
      const w = horiz ? p.len : 8, h = horiz ? 8 : p.len;
      addComp({
        type: 'pin', id: p.id, x: p.x, y: p.y, w, h, a: 0, horiz, knob: p.knob || (horiz ? 'r' : 'u'),
        removed: false, removedTick: -1,
        body: Bodies.rectangle(p.x, p.y, w, h, stat),
      });
    });

    (level.gates || []).forEach((g) => {
      const c = {
        type: 'gate', id: g.id, x0: g.x, y0: g.y, w: g.w, h: g.h, a: g.a || 0,
        slide: g.slide, open: !!g.open, p: g.open ? 1 : 0,
        body: Bodies.rectangle(g.x, g.y, g.w, g.h, Object.assign({ angle: g.a || 0 }, stat)),
      };
      placeGate(c, false);
      addComp(c);
    });

    (level.rotors || []).forEach((r) => {
      // bar of length `len`, pivoting at `pivot`; `off` is where the pivot sits
      // along the bar (0 = one end, 0.5 = centre).
      const off = r.off == null ? 0.5 : r.off;
      const c = {
        type: 'rotor', id: r.id, px: r.pivot[0], py: r.pivot[1], len: r.len, w: r.len, h: r.thick || 10,
        off, angles: r.angles.map((d) => d * Math.PI / 180), state: r.state || 0, p: r.state ? 1 : 0,
        body: Bodies.rectangle(0, 0, r.len, r.thick || 10, stat),
      };
      placeRotor(c, false);
      addComp(c);
    });

    this.tiles = (level.tiles || []).map((t, i) => {
      // letter balls: 48-sided discs that roll, spin and stack for real
      const body = Bodies.polygon(t.x, t.y, 48, C.TILE / 2, {
        friction: C.BALL_FRICTION, frictionStatic: 0.5, frictionAir: 0,
        restitution: 0, density: 0.002, slop: 0.04,
      });
      Composite.add(world, body);
      return { ch: t.ch, index: i, body };
    });

    this.slots = this.tray.slots.map((s) => Object.assign({ tile: null, lid: null, lidTick: -1 }, s));
    this._capture();
  }

  function gatePos(c) {
    return { x: c.x0 + c.slide[0] * c.p, y: c.y0 + c.slide[1] * c.p };
  }
  function placeGate(c, moving) {
    const b = c.body, old = { x: b.position.x, y: b.position.y };
    const pos = gatePos(c);
    Body.setPosition(b, pos);
    b.positionPrev.x = moving ? old.x : pos.x;
    b.positionPrev.y = moving ? old.y : pos.y;
    c.x = pos.x; c.y = pos.y;
  }
  function rotorAngle(c) {
    // smoothstep keeps the start and stop of the swing gentle
    const s = c.p * c.p * (3 - 2 * c.p);
    return c.angles[0] + (c.angles[1] - c.angles[0]) * s;
  }
  function placeRotor(c, moving) {
    const b = c.body, a = rotorAngle(c);
    const d = (0.5 - c.off) * c.len;
    const pos = { x: c.px + Math.cos(a) * d, y: c.py + Math.sin(a) * d };
    const oldP = { x: b.position.x, y: b.position.y }, oldA = b.angle;
    Body.setPosition(b, pos);
    Body.setAngle(b, a);
    b.positionPrev.x = moving ? oldP.x : pos.x;
    b.positionPrev.y = moving ? oldP.y : pos.y;
    b.anglePrev = moving ? oldA : a;
    c.x = pos.x; c.y = pos.y; c.a = a;
  }

  Sim.prototype.canAct = function (id) {
    const c = this.byId[id];
    return !!c && !(c.type === 'pin' && c.removed);
  };

  /** Apply a player action right now. Returns false if it is not possible. */
  Sim.prototype.act = function (id) {
    const c = this.byId[id];
    if (!this.canAct(id)) return false;
    if (c.type === 'pin') {
      c.removed = true; c.removedTick = this.tick;
      Composite.remove(this.world, c.body);
    } else if (c.type === 'gate') {
      c.open = !c.open;
    } else if (c.type === 'rotor') {
      c.state = c.state ? 0 : 1;
    }
    this.history.push({ tick: this.tick, id });
    this.lastActTick = this.tick;
    this.calm = 0; this.settled = false; this.frozen = false;
    return true;
  };

  Sim.prototype._mechanisms = function () {
    let moving = false;
    for (const c of this.comps) {
      if (c.type === 'gate') {
        const target = c.open ? 1 : 0;
        if (c.p !== target) {
          const d = 1 / (C.GATE_TICKS * C.SUB);
          c.p = target > c.p ? Math.min(1, c.p + d) : Math.max(0, c.p - d);
          placeGate(c, true); c.wasMoving = true; moving = true;
        } else if (c.wasMoving) { placeGate(c, false); c.wasMoving = false; }
      } else if (c.type === 'rotor') {
        const target = c.state ? 1 : 0;
        if (c.p !== target) {
          const d = 1 / (C.ROTOR_TICKS * C.SUB);
          c.p = target > c.p ? Math.min(1, c.p + d) : Math.max(0, c.p - d);
          placeRotor(c, true); c.wasMoving = true; moving = true;
        } else if (c.wasMoving) { placeRotor(c, false); c.wasMoving = false; }
      }
    }
    return moving;
  };

  /** Advance one fixed 1/60 s tick. Returns false if the world is at rest. */
  Sim.prototype.step = function () {
    if (this.settled || this.frozen) return false;
    let moving = false;
    for (let s = 0; s < C.SUB; s++) {
      if (this._mechanisms()) moving = true;
      Engine.update(this.engine, 1000 / 60 / C.SUB);
      for (const t of this.tiles) {
        if (Body.getSpeed(t.body) > C.VMAX) Body.setSpeed(t.body, C.VMAX);
        if (t.seated) this._right(t);
      }
    }
    this.tick++;
    let calm = !moving;
    if (calm) {
      for (const t of this.tiles) {
        if (Body.getSpeed(t.body) > 0.06 || Math.abs(Body.getAngularVelocity(t.body)) > 0.003) { calm = false; break; }
        if (t.seated && Math.abs(wrap(t.body.angle)) > 0.012) { calm = false; break; }
      }
    }
    this.calm = calm ? this.calm + 1 : 0;
    this._capture();
    this._seat();
    if (this.calm >= C.SETTLE_TICKS) this.settled = true;
    else if (this.tick - this.lastActTick > C.IDLE_LIMIT) this.frozen = true;
    return true;
  };

  function wrap(a) { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; }

  /**
   * The balls are bottom-weighted. Once one is cradled in a cup that weight
   * swings it upright like a roly-poly toy: a damped restoring torque.
   */
  Sim.prototype._right = function (t) {
    const b = t.body, a = wrap(b.angle);
    Body.setAngularVelocity(b, Body.getAngularVelocity(b) * 0.9 - a * 0.012);
  };

  /** A ball that has dropped into a cup is latched in by the cup's lid. */
  Sim.prototype._seat = function () {
    for (const s of this.slots) {
      const t = s.tile;
      if (s.lid || !t) continue;
      const p = t.body.position;
      if (p.y < s.cy - 2.5 || Math.abs(p.x - s.cx) > 3) continue;
      t.seated = true;
      t.body.friction = 0;                      // spins freely in the cup
      s.lid = Bodies.rectangle(s.cx, s.y0 + C.LID / 2, C.SLOT_W + 4, C.LID, { isStatic: true, restitution: 0 });
      s.lid.friction = 0;
      s.lidTick = this.tick;
      Composite.add(this.world, s.lid);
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
      '|' + this.comps.map((c) => c.type === 'pin' ? +c.removed : c.p).join(',');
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

  return { Sim, C, R, S, tray };
});
