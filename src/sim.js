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
  const { Engine, Bodies, Body, Composite, Constraint, Common } = Matter;

  // Ball-on-ball contact is frictionless. Two touching balls rolling the same
  // way turn against each other at the contact point, and with friction there
  // a queue of balls locks up like meshed gears.
  if (!Matter.Pair._letterworks) {
    const update = Matter.Pair.update;
    Matter.Pair.update = function (pair, collision, timestamp) {
      update(pair, collision, timestamp);
      if (pair.bodyA.label === 'ball' && pair.bodyB.label === 'ball') pair.friction = 0;
    };
    Matter.Pair._letterworks = true;
  }

  const C = {
    W: 540, H: 900,
    TILE: 44,
    SLOT_W: 48, DIV: 14, PITCH: 62, SLOT_D: 52,
    LID: 5, SEAT: 28,   // cup lid thickness; depth of a seated ball's centre below the rim
    BALL_FRICTION: 0.5,
    ROW_TOP: 800,
    LEDGE: 64, LEDGE_DROP: 12,
    SUB: 2,            // physics substeps per 1/60 s tick
    TRAY_VX: 2.2,      // sideways speed limit inside the tray (same units as body velocity)
    VMAX: 11,          // tile speed cap (px per tick) – keeps tiles from tunnelling
    SETTLE_TICKS: 24,
    IDLE_LIMIT: 60 * 45, // freeze the clock if nothing was touched for 45 s
    GATE_TICKS: 16, ROTOR_TICKS: 20, PIN_TICKS: 10, WHEEL_TICKS: 44,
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

  /**
   * Circular housing of inner radius r made of straight segments. `gaps` is a
   * list of [fromDeg, toDeg] openings (0 = east, 90 = down, 270 = up).
   */
  function ring(cx, cy, r, gaps, t) {
    t = t || 10;
    const n = 36, out = [], inGap = (d) => (gaps || []).some(([a, b]) => {
      const x = ((d - a) % 360 + 360) % 360; return x <= ((b - a) % 360 + 360) % 360;
    });
    for (let i = 0; i < n; i++) {
      const d = (i + 0.5) * 360 / n;
      if (inGap(d)) continue;
      const a = d * Math.PI / 180, rc = r + t / 2;
      out.push({ x: cx + Math.cos(a) * rc, y: cy + Math.sin(a) * rc, w: t, h: 2 * (r + t) * Math.tan(Math.PI / n) + 1, a });
    }
    return out;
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
        removed: false, removedTick: -1, locked: !!p.locked,
        body: Bodies.rectangle(p.x, p.y, w, h, stat),
      });
    });

    (level.gates || []).forEach((g) => {
      // A gate is a bar that slides between two positions. Variants:
      //   ctrl:false  not tappable - driven by a pressure plate or trigger
      //   group       mechanically linked: one tap moves every gate in the group
      //   parts       extra rigid pieces that travel with it (a lift's tilted deck)
      //   ticks       travel time (lifts move slowly enough to carry a ball)
      const shapes = [{ dx: 0, dy: 0, w: g.w, h: g.h, a: g.a || 0 }].concat(g.parts || []);
      const mk = (q) => Bodies.rectangle(g.x + q.dx, g.y + q.dy, q.w, q.h, Object.assign({ angle: q.a || 0 }, stat));
      const body = shapes.length === 1 ? mk(shapes[0]) : Body.create(Object.assign({ parts: shapes.map(mk) }, stat));
      const c = {
        type: 'gate', id: g.id, x0: g.x, y0: g.y, w: g.w, h: g.h, a: g.a || 0,
        slide: g.slide, open: !!g.open, base: !!g.open, p: g.open ? 1 : 0,
        ctrl: g.ctrl !== false, group: g.group || null, look: g.look || 'gate', shapes,
        ticks: g.ticks || C.GATE_TICKS, off: { x: body.position.x - g.x, y: body.position.y - g.y },
        body,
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

    // Counterweighted seesaws: a real dynamic bar on a hinge. `arm` gives the
    // bar's extent either side of the pivot, `weight` the counterweight block.
    // The hinge has end stops at `min`/`max` degrees.
    this.seesaws = (level.seesaws || []).map((q) => {
      const [px, py] = q.pivot, [a0, a1] = q.arm, th = q.thick || 10, wt = q.weight;
      const bar = Bodies.rectangle(px + (a0 + a1) / 2, py, a1 - a0, th, { density: 0.001 });
      const blk = Bodies.rectangle(px + wt.at, py + (wt.dy || 0), wt.w, wt.h, { density: wt.density });
      const body = Body.create({ parts: [bar, blk], friction: 0.6, frictionStatic: 0.5, frictionAir: 0.04, restitution: 0 });
      const local = { x: px - body.position.x, y: py - body.position.y };
      const c = {
        type: 'seesaw', id: q.id, px, py, arm: q.arm, th, weight: wt, local, body,
        min: q.min * Math.PI / 180, max: q.max * Math.PI / 180,
      };
      // resting stop under the counterweight end (the closed position)
      addWall(R(px + wt.at - 8, py + (wt.dy || 0) + wt.h / 2, 16, 8), 'wall');
      c.max += 0.03;                            // the hinge's own stop sits just beyond it
      c.joint = Constraint.create({ pointA: { x: px, y: py }, bodyB: body, pointB: { x: local.x, y: local.y }, length: 0, stiffness: 1 });
      Composite.add(world, [body, c.joint]);
      this.byId[c.id] = c;
      return c;
    });

    // Wheels: four paddles turning inside a housing (built from level walls).
    // Each tap of one of its two buttons indexes it a quarter turn.
    this.wheels = (level.wheels || []).map((q) => {
      const parts = [Bodies.circle(q.x, q.y, 9, stat)];
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + k * Math.PI / 2;
        parts.push(Bodies.rectangle(q.x + Math.cos(a) * q.r / 2, q.y + Math.sin(a) * q.r / 2, q.r, 8, Object.assign({ angle: a }, stat)));
      }
      const body = Body.create(Object.assign({ parts }, stat));
      const c = { type: 'wheel', id: q.id, x: q.x, y: q.y, r: q.r, body, steps: 0, a: 0 };
      Composite.add(world, body);
      this.byId[c.id] = c;
      [['<', -1], ['>', 1]].forEach(([suffix, dir]) => {
        const btn = { type: 'wbtn', id: q.id + suffix, wheel: c, dir, x: q.x + dir * (q.r + 34), y: q.y + (q.by || 0), w: 30, h: 30, a: 0 };
        this.comps.push(btn); this.byId[btn.id] = btn;
      });
      return c;
    });

    // Pressure plates / triggers: a zone that senses a ball resting on (or
    // crossing) it. mode 'hold' keeps its targets switched while weighted;
    // mode 'latch' fires its targets once, the first time a ball arrives.
    this.plates = (level.plates || []).map((q) => {
      const c = { type: 'plate', id: q.id, seg: q.seg, zone: q.zone, targets: q.targets, mode: q.mode || 'hold', pressed: false, fired: false, firedTick: -1 };
      this.byId[c.id] = c;
      return c;
    });

    this.tiles = (level.tiles || []).map((t, i) => {
      // letter balls: 48-sided discs that roll, spin and stack for real
      const body = Bodies.polygon(t.x, t.y, 48, C.TILE / 2, {
        label: 'ball',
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
  function bodyPos(c, pos) { return { x: pos.x + c.off.x, y: pos.y + c.off.y }; }
  function placeGate(c, moving) {
    const b = c.body, old = { x: b.position.x, y: b.position.y };
    const pos = gatePos(c), bp = bodyPos(c, pos);
    Body.setPosition(b, bp);
    b.positionPrev.x = moving ? old.x : bp.x;
    b.positionPrev.y = moving ? old.y : bp.y;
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
      Composite.remove(this.world, c.body);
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

  Sim.prototype._hinges = function () {
    let moving = false;
    for (const c of this.seesaws) {
      const b = c.body;
      if (b.angle < c.min) { Body.setAngle(b, c.min); if (Body.getAngularVelocity(b) < 0) Body.setAngularVelocity(b, 0); }
      if (b.angle > c.max) { Body.setAngle(b, c.max); if (Body.getAngularVelocity(b) > 0) Body.setAngularVelocity(b, 0); }
      // keep the hinge pin exactly in place
      const cs = Math.cos(b.angle), sn = Math.sin(b.angle);
      const tx = c.px - (c.local.x * cs - c.local.y * sn), ty = c.py - (c.local.x * sn + c.local.y * cs);
      Body.setPosition(b, { x: tx, y: ty });
      // judged on net travel: an arm resting on its stop still twitches
      if (c.lastA === undefined) c.lastA = b.angle;
      if (Math.abs(b.angle - c.lastA) > 0.004) { c.lastA = b.angle; moving = true; }
    }
    return moving;
  };

  Sim.prototype._mechanisms = function () {
    let moving = false;
    for (const w of this.wheels) {
      const target = w.steps * Math.PI / 2;
      if (w.a !== target) {
        const d = Math.PI / 2 / (C.WHEEL_TICKS * C.SUB), old = w.body.angle;
        w.a = target > w.a ? Math.min(target, w.a + d) : Math.max(target, w.a - d);
        Body.setAngle(w.body, w.a); w.body.anglePrev = old;
        w.wasMoving = true; moving = true;
      } else if (w.wasMoving) { w.body.anglePrev = w.body.angle; w.wasMoving = false; }
    }
    for (const c of this.comps) {
      if (c.type === 'gate') {
        const target = c.open ? 1 : 0;
        if (c.p !== target) {
          const d = 1 / (c.ticks * C.SUB);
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
      this._sense();
      if (this._mechanisms()) moving = true;
      Engine.update(this.engine, 1000 / 60 / C.SUB);
      if (this._hinges()) moving = true;
      for (const t of this.tiles) {
        if (Body.getSpeed(t.body) > C.VMAX) Body.setSpeed(t.body, C.VMAX);
        if (t.seated) this._right(t);
        else if (t.body.position.y > this.tray.ledgeY - 40 && Math.abs(t.body.velocity.x) > C.TRAY_VX) {
          // the tray is felt-lined: a ball arriving at full tilt from a tall
          // shaft is slowed to a roll so it cannot skip over an open cup
          Body.setVelocity(t.body, { x: Math.sign(t.body.velocity.x) * C.TRAY_VX, y: t.body.velocity.y });
        }
      }
    }
    this.tick++;
    let calm = !moving;
    {
      for (const t of this.tiles) {
        // judged on net travel from an anchor point, so a ball that merely
        // trembles against a sprung part still counts as at rest
        const p = t.body.position, q = t.last || (t.last = { x: p.x, y: p.y, a: t.body.angle });
        if (Math.hypot(p.x - q.x, p.y - q.y) > 0.8 || Math.abs(t.body.angle - q.a) > 0.4) {
          q.x = p.x; q.y = p.y; q.a = t.body.angle; calm = false;
        }
        if (t.seated && Math.abs(wrap(t.body.angle)) > 0.012) calm = false;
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
      '|' + this.comps.map((c) => c.type === 'pin' ? +c.removed : c.p).join(',') +
      '|' + this.seesaws.map((c) => c.body.angle).join(',') + '|' + this.wheels.map((w) => w.a).join(',') +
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

  return { Sim, C, R, S, tray, ring };
});
