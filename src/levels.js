/*
 * Letterworks — level data.
 *
 * A level is plain data: static walls, letter balls and mechanisms. The
 * destination tray is generated from the word length. `solution` is a
 * verified action sequence (checked by `npm run verify`) and also drives the
 * hint button; `wrong` lists tempting sequences that must NOT solve it.
 *
 * THE GRID
 * --------
 * Levels are laid out on a grid of 30 px units: the board is 18 wide and 30
 * tall, (0,0) top-left, y down. Half units are fine; anything finer is a
 * smell. House dimensions:
 *
 *   wall        12 px thick, drawn along a grid line        W(x1, y1, x2, y2)
 *   channel     2 units between wall lines = 48 px clear    (ball is 44 px)
 *   cups        2 units apart, centred on grid columns
 *   drop shafts the 2-unit columns over the tray's two ledges: for an N-letter
 *               word, x = 7-N .. 9-N on the left and 9+N .. 11+N on the right
 *               (tray(N).shaftL / shaftR give gx0, gx1, gcx)
 *   tray        cup rims on row 27; shaft inner walls stop at row 24.5 so a
 *               ball can roll from the ledge into the tray
 *   ramps       run between grid points; 1:2 is brisk, 1:4 gentle, anything
 *               shallower than 1:6 is slow
 *   pins        60 px long across a channel; a ball on a pin at row y sits
 *               with its centre 26 px above it
 *
 * Helpers below take grid units and produce the pixel data the simulation
 * reads, so nothing in a level needs pixel arithmetic except the few
 * mechanism sizes (given in px).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sim.js'));
  else root.LetterLevels = factory(root.LetterSim);
})(typeof self !== 'undefined' ? self : this, function (LS) {
  'use strict';
  const { W, U, ring, DEG } = LS;
  const levels = [];

  // ---- grid helpers ---------------------------------------------------------

  /** Horizontal pin across a channel centred on grid point (gx, gy). */
  const pin = (id, gx, gy, o) => Object.assign({ id, x: gx * U, y: gy * U, len: 60 }, o);
  /** Ball resting on a horizontal pin at (gx, gy). */
  const onPin = (ch, gx, gy) => ({ ch, x: gx * U, y: gy * U - 26.5 });
  /** A W() wall's centre-line as a function: grid x -> grid y. */
  const line = (x1, y1, x2, y2) => { const f = (x) => y1 + (x - x1) * (y2 - y1) / (x2 - x1); f.pts = [x1, y1, x2, y2]; return f; };
  /** Pixel y of the top surface of that wall at pixel x. */
  const top = (f, px) => {
    const [x1, y1, x2, y2] = f.pts, dx = x2 - x1, dy = y2 - y1;
    return f(px / U) * U - 6 * Math.sqrt(dx * dx + dy * dy) / Math.abs(dx);
  };
  /** Ball resting on that wall with its centre at pixel x (dropped in half a pixel high). */
  const onLine = (ch, f, px) => {
    const [x1, y1, x2, y2] = f.pts, dx = x2 - x1, dy = y2 - y1;
    return { ch, x: px, y: f(px / U) * U - 28 * Math.sqrt(dx * dx + dy * dy) / Math.abs(dx) - 0.5 };
  };
  /** Upright bar (gate or pin body) of height h standing on that wall at pixel x: its centre y. */
  const standing = (f, px, h) => top(f, px) + 2 - h / 2;

  // ---------------------------------------------------------------------------
  // Levels 2-5 share one chassis: two pinned stacks feeding a funnel, a centre
  // rotor that tips left or right, and a collector ramp on each side that runs
  // into a drop shaft. Either collector can carry a trapdoor flap over a
  // holding chamber. `machine()` only expands a short description into plain
  // level data; nothing here is special-cased by the simulation.
  // ---------------------------------------------------------------------------
  const A12 = 26.56505117707799;              // a 1:2 ramp, in degrees
  const FLAP = Math.sqrt(5) * U;              // a flap spanning a 2-unit chamber along a 1:2 ramp

  function machine(o) {
    const t = LS.tray(o.word.length), l0 = t.shaftL.gx0, l1 = t.shaftL.gx1, r0 = t.shaftR.gx0, r1 = t.shaftR.gx1;
    const walls = [], tiles = [], pins = [], gates = [], rotors = [], zones = [];

    // pinned stacks in the channels x 6..8 and 10..12 (strings are bottom -> top)
    const stack = (cx, letters, pre, knob) => {
      [...letters].forEach((ch, i) => {
        pins.push(pin(pre + ch, cx, 9 - 2 * i, { knob }));
        tiles.push(onPin(ch, cx, 9 - 2 * i));
      });
      return 11 - 2 * letters.length;
    };
    const topX = stack(7, o.X, 'x', 'l'), topY = stack(11, o.Y, 'y', 'r');
    walls.push(W(6, topX, 6, 11), W(8, topX, 8, 9.7), W(10, topY, 10, 9.7), W(12, topY, 12, 11));
    walls.push(W(6, 11, 7.7, 11.85), W(12, 11, 10.3, 11.85));             // funnel (stops short so the mouth is a full 48 px)
    walls.push(W(8, 12, 8, 13.2), W(10, 12, 10, 13.2));                 // stops: a ball cannot leave over the raised end

    rotors.push({ id: 'r1', pivot: [9 * U, 15 * U], len: 120, angles: [-20, 20], state: o.rotor || 0 });
    walls.push(W(8, 16.5, 10, 16.5));

    // drop shafts
    walls.push(W(l0, 13, l0, 23), W(r1, 13, r1, 23));

    // ---- left collector (1:2 ramp from the rotor down to the shaft) ----
    const L = o.left;
    if (!L) {
      const y = 16.5 + 0.5 * (8 - l1);
      walls.push(W(8, 16.5, l1, y), W(l1, y, l1, L === 0 ? 22 : 24.5));
    } else {
      // chamber in the two columns next to the shaft; its floor releases onto
      // a short ramp that rejoins the shaft lower down
      const c0 = l1, c1 = l1 + 2, y1 = 16.5 + 0.5 * (8 - c1), y0 = y1 + 1, fy = y0 + 2;
      walls.push(W(8, 16.5, c1, y1));
      rotors.push({ id: 'fl', pivot: [c0 * U, y0 * U], len: FLAP, off: 0, angles: [-A12, -90], state: L.open ? 1 : 0 });
      walls.push(W(c0, y0, c0, fy + 0.25), W(c1, y1, c1, fy + 2));
      floor(L, 'l', c0 + 1, fy);
      walls.push(W(c0, fy + 3, c1, fy + 2), W(c0, fy + 3, c0, 24.5));
      zones.push({ x: c0 * U + 6, y: fy * U - 52, w: 48, h: 48, label: 'HOLD', ly: fy * U + 16 });
    }

    // ---- right collector ----
    const Rt = o.right, yR = 16.5 + 0.5 * (r0 - 10);
    if (!Rt) {
      walls.push(W(10, 16.5, r0, yR));
    } else {
      // chamber in the middle of the ramp, directly above cup 5
      const cg = t.slots[4].cx / U, c0 = cg - 1, c1 = cg + 1, y0 = 16.5 + 0.5 * (c0 - 10), y1 = y0 + 1, fy = y1 + 2;
      walls.push(W(10, 16.5, c0, y0), W(c1, y1, r0, yR));
      rotors.push({ id: 'fr', pivot: [c1 * U, y1 * U], len: FLAP, off: 0, angles: [180 + A12, 270], state: Rt.open ? 1 : 0 });
      if (Rt.exit === 'direct') walls.push(W(c0, y0, c0, 24.5), W(c1, y1, c1, 24.5));
      else {
        walls.push(W(c0, y0, c0, fy), W(c1, y1, c1, fy + 1.75));
        walls.push(W(l1, 24.5, c1, fy + 1.75));                         // long ramp back to the LEFT shaft
      }
      floor(Rt, 'r', cg, fy);
      zones.push({ x: c0 * U + 6, y: fy * U - 52, w: 48, h: 48, label: 'HOLD', ly: fy * U + 16 });
    }
    walls.push(W(r0, yR, r0, 24.5));

    function floor(spec, side, gx, gy) {
      if (spec.floor === 'gate') gates.push({ id: 'g' + side, x: gx * U, y: gy * U, w: 60, h: 8, slide: [60, 0] });
      else pins.push(pin('p' + side, gx, gy, { knob: 'r' }));
    }
    return { word: o.word, title: o.title, tip: o.tip, walls, tiles, pins, gates, rotors, zones, solution: o.solution, wrong: o.wrong };
  }

  // 1 — CAT: pins and release order -------------------------------------------
  // shafts: left 4..6, right 12..14
  levels.push({
    word: 'CAT',
    title: 'Pull the pin',
    tip: 'Tap an amber pin to pull it. A ball entering the tray from the right keeps rolling until it drops into the farthest empty cup.',
    walls: [
      W(4, 9, 4, 23), W(6, 9, 6, 24.5),                                  // left drop shaft
      W(8, 15, 12, 17), W(17, 15, 14, 16.5),                             // shared funnel
      W(12, 17, 12, 24.5), W(14, 16.5, 14, 23),                          // right drop shaft
      W(9, 8, 9, 12), W(11, 8, 11, 12),                                  // perch
      W(14, 8, 14, 12), W(16, 8, 16, 12),                                // perch
      W(8, 15, 8, 13.5), W(17, 15, 17, 13.5),
    ],
    tiles: [onPin('C', 5, 12), onPin('T', 10, 11.5), onPin('A', 15, 11.5)],
    pins: [pin('pC', 5, 12, { knob: 'l' }), pin('pT', 10, 11.5, { knob: 'l' }), pin('pA', 15, 11.5, { knob: 'l' })],
    solution: ['pT', 'pA', 'pC'],
  });

  // 2 — FISH: shared funnel + rotating ramp ------------------------------------
  levels.push(machine({
    word: 'FISH', title: 'Tipping point',
    tip: 'Both stacks share one funnel. Tap the amber ramp to tip it: balls arriving on the left fill cups from the left, those on the right from the right.',
    X: 'SF', Y: 'HI', rotor: 0,
    solution: ['r1', 'yH', 'xS', 'yI', 'r1', 'xF'],
  }));

  // 3 — PLANT: a letter has to wait -------------------------------------------
  levels.push(machine({
    word: 'PLANT', title: 'Holding pattern',
    tip: 'The flap on the left ramp swings up to open a holding chamber. Park a letter there until its turn, then pull the chamber pin.',
    X: 'APT', Y: 'NL', rotor: 0, left: { floor: 'pin' },
    solution: ['fl', 'xA', 'fl', 'xP', 'r1', 'xT', 'yN', 'r1', 'yL', 'pl'],
  }));

  // 4 — ORANGE: crossing path + sliding gate -----------------------------------
  levels.push(machine({
    word: 'ORANGE', title: 'Crossover',
    tip: 'The right-hand chamber empties onto a long ramp that crosses back to the LEFT shaft. Its sliding gate can be opened and closed again.',
    X: 'RON', Y: 'AGE', rotor: 1, left: 0, right: { floor: 'gate', exit: 'cross', open: true },
    solution: ['xR', 'r1', 'xO', 'gr', 'gr', 'yA', 'r1', 'yG', 'fr', 'yE', 'r1', 'xN', 'gr'],
  }));

  // 5 — PLANET: everything at once ---------------------------------------------
  levels.push(machine({
    word: 'PLANET', title: 'Clockwork',
    tip: 'Two chambers: the left one rejoins the left shaft, the right one drops straight into cup 5. Nothing here can be released in spelling order.',
    X: 'ALT', Y: 'EPN', rotor: 0, left: { floor: 'pin', open: true }, right: { floor: 'gate', exit: 'direct', open: true },
    solution: ['xA', 'fl', 'r1', 'yE', 'gr', 'r1', 'yP', 'xL', 'pl', 'r1', 'fr', 'xT', 'yN'],
  }));

  // ===========================================================================
  // Levels 6-10: machines in which the letters themselves operate the mechanism
  // ===========================================================================

  // A counterweighted trapdoor: a hinged arm whose tip is the floor of a tube.
  // The counterweight carries one ball; a second ball overloads it, the arm
  // swings down, both balls leave, and the weight swings it shut again.
  // pivot in px; d = distance from the pivot to the tube's centre-line.
  function trapdoor(id, pivot, d, tipLen, cwLen) {
    const mBall = 0.002 * Math.PI * 22 * 22, mBar = 0.001 * (tipLen + cwLen) * 10;
    const need = 1.5 * mBall * d + mBar * (tipLen - cwLen) / 2, at = cwLen - 15;
    return { id, pivot, arm: [-tipLen, cwLen], min: -58, max: 0, weight: { at, w: 30, h: 30, density: need / (at * 900) } };
  }

  // 6 - BOLT: counterweighted trapdoor -----------------------------------------
  // shafts: left 3..5, right 13..15
  (function () {
    const rail = line(2, 3, 10, 5);
    const q = [['B', 10], ['T', 8], ['O', 6], ['L', 4]];                 // front of the queue first; pin columns
    levels.push({
      word: 'BOLT', title: 'Counterweight',
      tip: 'The balls queue on the rail, so only the front one can leave. The counterweighted trapdoor holds one ball and gives way under two.',
      walls: [
        W(2, 3, 2, 1.2), W(2, 3, 10, 5),                                 // magazine rail
        W(10, 5, 10, 7.5), W(12, 2, 12, 7.5),                            // neck above the rotor
        W(9.5, 11.5, 8, 12), W(9.5, 11.5, 13, 11),                       // floor under the rotor, guiding left
        W(6, 8, 6, 18.5), W(8, 12, 8, 13.8),                             // trapdoor tube
        W(5, 21.5, 10.5, 19.5), W(10.5, 19.5, 10.5, 18.5),               // collector to the left shaft
        W(5, 21.5, 5, 24.5), W(3, 14, 3, 23),
        W(13, 11, 13, 24.5), W(15, 7, 15, 23),                           // right shaft
      ],
      tiles: q.map(([ch, gx]) => onLine(ch, rail, gx * U - 26)),
      pins: q.map(([ch, gx]) => ({ id: 'p' + ch, x: gx * U, y: standing(rail, gx * U, 56), len: 56, dir: 'v', knob: 'u' })),
      rotors: [{ id: 'r1', pivot: [11 * U, 9.5 * U], len: 120, angles: [-20, 20], state: 0 }],
      seesaws: [trapdoor('trap', [10.5 * U, 14.5 * U], 105, 127, 55)],
      solution: ['pB', 'r1', 'pT', 'r1', 'pO', 'r1', 'pL'],
      wrong: [['pB', 'pT', 'pO', 'pL'], ['r1', 'pB', 'pT', 'pO', 'pL'], ['pB', 'pT', 'r1', 'pO', 'pL']],
    });
  })();

  // 7 - CLAMP: pressure plate, remote gate, lift ---------------------------------
  // shaft: left 2..4. Lift in the channel 12..14.
  (function () {
    const rail = line(12, 9, 4, 10.5), plate = line(7.5, 5.5, 5.5, 5.75), shelf = line(14, 13.5, 17.5, 12.6);
    levels.push({
      word: 'CLAMP', title: 'Dead weight',
      tip: 'A ball resting on the pressure plate holds the far gate open, and only for as long as it stays there. The lift carries the next ball up.',
      walls: [
        W(2, 2, 2, 23),
        W(12, 4.75, 7.5, 5.5), W(7.5, 5.5, 5.5, 5.75), W(5.5, 5.75, 4, 6.25), // top ramp, plate floor, door ramp
        W(4, 6.25, 4, 8.25), W(12, 9, 4, 10.5), W(4, 10.5, 4, 24.5),     // magazine rail into the shaft
        W(12, 4.75, 12, 23), W(14, 2.5, 14, 11.25), W(14, 13.5, 14, 23), // lift shaft
        W(14, 13.5, 17.5, 12.6), W(17.5, 12.6, 17.5, 11),                // feeder shelf
      ],
      tiles: [
        onLine('C', rail, 177), onLine('L', rail, 223), onLine('M', rail, 297),
        { ch: 'A', x: 389, y: 377 }, onLine('P', shelf, 434),
      ],
      pins: [{ id: 'pM', x: 9 * U, y: standing(rail, 9 * U, 56), len: 56, dir: 'v', knob: 'u' }],
      gates: [
        { id: 'G', x: 5 * U, y: standing(rail, 5 * U, 60), w: 8, h: 60, slide: [0, -58], ctrl: false },
        { id: 'door', x: 5.5 * U, y: standing(plate, 5.5 * U, 56), w: 8, h: 56, slide: [0, -54] },
        { id: 'lift', look: 'lift', x: 13 * U, y: 13.5 * U, w: 46, h: 8, a: -8 * DEG, slide: [0, -9 * U], ticks: 110,
          parts: [{ dx: 0, dy: 152, w: 46, h: 292 }] },
      ],
      plates: [{ id: 'plate', seg: [171, top(plate, 171) - 1, 222, top(plate, 222) - 1], zone: [169, 105, 236, 162], targets: ['G'], mode: 'hold' }],
      solution: ['lift', 'door', 'door', 'lift', 'lift', 'pM', 'door'],
      wrong: [['lift', 'pM', 'door', 'door', 'lift', 'lift', 'door'], ['lift', 'door', 'lift', 'lift', 'pM'], ['pM', 'lift', 'door']],
    });
  })();

  // 8 - PIVOT: storage wheel -----------------------------------------------------
  // shaft: left 2..4. Wheel centred on (9, 11) under a feed tower in 8..10.
  (function () {
    const cx = 9 * U, cy = 11 * U;
    levels.push({
      word: 'PIVOT', title: 'Carousel',
      tip: 'The wheel turns a quarter either way. A ball in the top pocket rides round; whatever reaches the bottom drops out, and the next ball falls in on top.',
      walls: [
        ...ring(cx, cy, 64, [[242, 298], [62, 118]]),
        W(8, 2.5, 8, 9), W(10, 2.5, 10, 9),                              // feed tower
        W(4, 19, 11.5, 17), W(11.5, 17, 11.5, 15),                       // collector to the left shaft
        W(4, 19, 4, 24.5), W(2, 14, 2, 23),
      ],
      tiles: [...'IPTVO'].map((ch, i) => ({ ch, x: cx, y: 293 - 44 * i })),
      wheels: [{ id: 'w', x: cx, y: cy, r: 62 }],
      solution: ['w>', 'w<', 'w<', 'w<', 'w>', 'w>', 'w<', 'w<', 'w<'],
      wrong: [['w>', 'w>', 'w>', 'w>', 'w>', 'w>'], ['w<', 'w<', 'w<', 'w<', 'w<', 'w<'], ['w>', 'w<', 'w<', 'w<', 'w<', 'w<', 'w<']],
    });
  })();

  // 9 - WINCH: linked gates (escapement) + letter-tripped releases ---------------
  // shafts: left 2..4, right 14..16. Neck 5..7 over the rotor.
  (function () {
    const rail = line(12.5, 4, 7, 5), guide = line(5, 11.75, 4, 12.25), ramp = line(7, 11.5, 14, 14);
    const gaX = 7.75 * U, w = onLine('W', rail, gaX + 26.5), c = onLine('C', rail, gaX + 70.5), n = onLine('N', rail, gaX + 114.5);
    levels.push({
      word: 'WINCH', title: 'Tripwire',
      tip: 'The two linked gates let one ball through per pair of taps. The first ball down each side trips a wire that frees the ball locked on the opposite side.',
      walls: [
        W(12.5, 4, 7, 5), W(12.5, 4, 12.5, 2.5),                         // magazine rail
        W(5, 2.5, 5, 7.5), W(7, 5, 7, 7.5),                              // neck above the rotor
        W(2, 2, 2, 23), W(4, 3.5, 4, 7.5), W(4, 12.25, 4, 24.5),         // left perch + shaft
        W(5, 11.75, 4, 12.25), W(5, 11.75, 7, 11.5),                     // floor under the rotor
        W(7, 11.5, 14, 14), W(14, 14, 14, 24.5),                         // long ramp to the right shaft
        W(14, 3.5, 14, 7.5), W(16, 2, 16, 23),
      ],
      tiles: [w, c, n, onPin('I', 3, 6.5), onPin('H', 15, 6.5)],
      pins: [pin('pI', 3, 6.5, { knob: 'l', locked: true }), pin('pH', 15, 6.5, { knob: 'r', locked: true })],
      gates: [
        { id: 'ga', x: gaX, y: standing(rail, gaX, 56), w: 8, h: 56, slide: [0, -52], group: 'esc' },
        // drops into the notch between the first two balls
        { id: 'gb', x: (w.x + c.x) / 2, y: (w.y + c.y) / 2 - 13 - 28, w: 8, h: 56, slide: [0, -34], open: true, group: 'esc' },
      ],
      rotors: [{ id: 'r1', pivot: [6 * U, 9.5 * U], len: 120, angles: [-20, 20], state: 1 }],
      plates: [
        { id: 'tl', seg: [123, top(guide, 123) - 1, 149, top(guide, 149) - 1], zone: [98, 262, 165, 372], targets: ['pH'], mode: 'latch' },
        { id: 'tr', seg: [310, top(ramp, 310) - 1, 390, top(ramp, 390) - 1], zone: [300, 335, 400, 410], targets: ['pI'], mode: 'latch' },
      ],
      solution: ['r1', 'ga', 'ga', 'r1', 'ga', 'ga', 'r1', 'ga'],
      wrong: [['ga', 'ga', 'ga', 'ga', 'ga'], ['r1', 'ga', 'ga', 'ga', 'ga', 'ga'], ['ga', 'ga', 'r1', 'ga', 'ga', 'r1', 'ga']],
    });
  })();

  // 10 - SPRING: wheel + trapdoor + lift + tripwire ------------------------------
  // shafts: left 1..3, right 15..17. Wheel on (8, 10); tube 7..9; lift 5..7.
  (function () {
    const cx = 8 * U, cy = 10 * U;
    levels.push({
      word: 'SPRING', title: 'Clockwork',
      tip: 'The wheel has two ways out: down into the trapdoor tube, or out to the right. The first pair to fall through the trapdoor trips the wire that frees G.',
      walls: [
        ...ring(cx, cy, 64, [[242, 298], [62, 118], [350, 45]]),
        W(7, 1.9, 7, 8), W(9, 1.9, 9, 8),                                // feed tower
        W(9, 12.6, 9, 16.4), W(7, 15.5, 7, 19.5),                        // trapdoor tube
        W(5, 13, 5, 20.5),                                               // lift shaft
        W(3, 23.25, 12, 21), W(12, 21, 12, 20),                          // collector to the left shaft
        W(3, 23.25, 3, 24.5), W(1, 13, 1, 23),
        W(9.5, 13, 15, 14.25), W(15, 14.25, 15, 24.5),                   // right ramp + shaft
        W(15, 3.5, 15, 7.5), W(17, 2, 17, 23),
      ],
      tiles: [
        ...[...'SRNI'].map((ch, i) => ({ ch, x: cx, y: 263 - 44 * i })),
        { ch: 'P', x: 181, y: 556 }, onPin('G', 16, 6.5),
      ],
      pins: [pin('pG', 16, 6.5, { knob: 'r', locked: true })],
      gates: [{ id: 'lift', look: 'lift', x: 6 * U, y: 19.5 * U, w: 46, h: 8, a: 8 * DEG, slide: [0, -5 * U], ticks: 70,
        parts: [{ dx: 0, dy: 14, w: 46, h: 20 }] }],
      wheels: [{ id: 'w', x: cx, y: cy, r: 62 }],
      seesaws: [trapdoor('trap', [11.5 * U, 17 * U], 105, 127, 55)],
      plates: [{ id: 'tl', seg: [218, 575, 290, 575], zone: [214, 555, 300, 640], targets: ['pG'], mode: 'latch' }],
      solution: ['w<', 'w<', 'lift', 'w>', 'w<', 'w<', 'w<'],
      wrong: [['w>'], ['w<', 'w<', 'w>', 'lift'], ['lift', 'w<', 'w<', 'w<', 'w<', 'w>']],
    });
  })();

  return levels;
});
