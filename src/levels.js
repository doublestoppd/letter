/*
 * Letterworks — level data.
 *
 * A level is plain data: static walls, letter tiles and three kinds of
 * player-operated mechanism (pins, gates, rotors). The destination tray is
 * generated from the word length. `solution` is a verified action sequence
 * (checked by `npm run verify`) and also drives the hint button.
 *
 * Coordinates are in a 540 x 900 logical space.
 *   R(x, y, w, h)          axis-aligned block from its top-left corner
 *   S(x1, y1, x2, y2, t)   slab whose top surface runs left-to-right from
 *                          (x1,y1) to (x2,y2)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sim.js'));
  else root.LetterLevels = factory(root.LetterSim);
})(typeof self !== 'undefined' ? self : this, function (LS) {
  'use strict';
  const { R, S, ring } = LS;
  const levels = [];

  // ---------------------------------------------------------------------------
  // Levels 2-5 share one chassis: two pinned stacks feeding a funnel, a centre
  // rotor that tips left or right, and a collector ramp on each side that runs
  // into a drop shaft. Either collector can carry a trapdoor flap over a
  // holding chamber. `machine()` only expands a short description into plain
  // level data; nothing here is special-cased by the simulation.
  // ---------------------------------------------------------------------------
  const K = Math.tan(20 * Math.PI / 180), COS = Math.cos(20 * Math.PI / 180);
  const yL = (x) => 482 + (214 - x) * K;      // left collector surface
  const yR = (x) => 482 + (x - 326) * K;      // right collector surface

  function machine(o) {
    const t = LS.tray(o.word.length), sL = t.shaftL, sR = t.shaftR;
    const walls = [], tiles = [], pins = [], gates = [], rotors = [], zones = [];

    // pinned stacks (strings are bottom -> top)
    const stack = (cx, letters, pre, knob) => {
      [...letters].forEach((ch, i) => {
        const y = 270 - 66 * i;
        pins.push({ id: pre + ch, x: cx, y, len: 72, knob });
        tiles.push({ ch, x: cx, y: y - 26 });
      });
      return 270 - 66 * (letters.length - 1) - 66;
    };
    const topX = stack(200, o.X, 'x', 'l'), topY = stack(340, o.Y, 'y', 'r');
    walls.push(R(160, topX, 12, 330 - topX), R(228, topX, 12, 290 - topX));
    walls.push(R(300, topY, 12, 290 - topY), R(368, topY, 12, 330 - topY));
    walls.push(S(160, 330, 242, 370), S(298, 370, 380, 330));           // funnel
    walls.push(R(204, 362, 10, 40), R(326, 362, 10, 40));               // stops: a ball cannot leave over the raised end

    rotors.push({ id: 'r1', pivot: [270, 450], len: 120, angles: [-20, 20], state: o.rotor || 0 });
    walls.push(R(222, 490, 96, 12));

    // drop shafts
    walls.push(R(sL.x0 - 12, 400, 12, 270), R(sR.x1, 400, 12, 270));

    // ---- left collector ----
    const L = o.left;
    if (!L) {
      walls.push(S(sL.x1, yL(sL.x1), 222, yL(222)));
      walls.push(R(sL.x1, yL(sL.x1), 10, (L === 0 ? 672 : 742) - yL(sL.x1)));
    } else {
      // chamber right next to the shaft; its floor releases onto a short ramp
      // that rejoins the shaft lower down
      const h0 = sL.x1 + 10, h1 = h0 + 57, fy = Math.round(yL(h0) + 62);
      walls.push(S(h1, yL(h1), 222, yL(222)));
      rotors.push({ id: 'fl', pivot: [h0 + 2, yL(h0) + 5], len: (h1 - h0) / COS, off: 0, angles: [-20, -90], state: L.open ? 1 : 0 });
      walls.push(R(sL.x1, yL(h0), 10, fy + 10 - yL(h0)));
      walls.push(R(h1 - 1, yL(h1) + 2, 12, fy + 10 - yL(h1) - 2));
      floor(L, 'l', h0 + 28, fy, 1);
      walls.push(S(sL.x1, fy + 98, h1 + 16, fy + 68));
      walls.push(R(sL.x1, fy + 98, 10, 742 - fy - 98));
      zones.push({ x: h0, y: fy - 52, w: 56, h: 48, label: 'HOLD', ly: fy + 16 });
    }

    // ---- right collector ----
    const Rt = o.right;
    if (!Rt) {
      walls.push(S(318, yR(318), sR.x0, yR(sR.x0)));
    } else {
      // chamber in the middle of the ramp, directly above slot 5
      const sl = t.slots[4], p0 = sl.cx - 28, p1 = sl.cx + 28, h0 = p0 - 1, fy = Math.round(yR(p1) + 62);
      walls.push(S(318, yR(318), h0, yR(h0)), S(p1, yR(p1), sR.x0, yR(sR.x0)));
      rotors.push({ id: 'fr', pivot: [p1 - 2, yR(p1) + 5], len: (p1 - h0) / COS, off: 0, angles: [200, 270], state: Rt.open ? 1 : 0 });
      const bottom = Rt.exit === 'direct' ? 742 : fy + 10;
      walls.push(R(p0 - 12, yR(h0) + 2, 12, bottom - yR(h0) - 2), R(p1, yR(p1), 12, bottom - yR(p1)));
      floor(Rt, 'r', (p0 + p1) / 2, fy, 1);
      if (Rt.exit === 'cross') walls.push(S(sL.x1, 736, p1 + 12, 640));   // long ramp back to the LEFT shaft
      zones.push({ x: p0, y: fy - 52, w: 56, h: 48, label: 'HOLD', ly: fy + 16 });
    }
    walls.push(R(sR.x0 - 10, yR(sR.x0), 10, 742 - yR(sR.x0)));

    function floor(spec, side, x, y, dir) {
      if (spec.floor === 'gate') gates.push({ id: 'g' + side, x, y, w: 68, h: 8, slide: [62 * dir, 0] });
      else pins.push({ id: 'p' + side, x, y, len: 72, knob: 'r' });
    }
    return { word: o.word, title: o.title, tip: o.tip, walls, tiles, pins, gates, rotors, zones, solution: o.solution };
  }

  // 1 — CAT: pins and release order -------------------------------------------
  (function () {
    const t = LS.tray(3), sL = t.shaftL, sR = t.shaftR;
    levels.push({
      word: 'CAT',
      title: 'Pull the pin',
      tip: 'Tap an amber pin to pull it. A ball entering the tray from the right keeps rolling until it drops into the farthest empty cup.',
      walls: [
        R(sL.x0 - 12, 280, 12, 390), R(sL.x1, 280, 10, 462),             // left drop shaft
        S(250, 470, sR.x0, 527), S(sR.x1, 517, 528, 470),                // shared funnel
        R(sR.x0 - 10, 527, 10, 215), R(sR.x1, 517, 12, 153),             // right drop shaft
        R(260, 250, 12, 130), R(328, 250, 12, 130),                      // perch
        R(440, 250, 12, 130), R(508, 250, 12, 130),                      // perch
      ],
      tiles: [{ ch: 'C', x: sL.cx, y: 344 }, { ch: 'T', x: 300, y: 334 }, { ch: 'A', x: 480, y: 334 }],
      pins: [
        { id: 'pC', x: sL.cx, y: 370, len: 72, knob: 'l' },
        { id: 'pT', x: 300, y: 360, len: 72, knob: 'l' },
        { id: 'pA', x: 480, y: 360, len: 72, knob: 'l' },
      ],
      solution: ['pT', 'pA', 'pC'],
    });
  })();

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
  function trapdoor(id, pivot, d, tipLen, cwLen) {
    const mBall = 0.002 * Math.PI * 22 * 22, mBar = 0.001 * (tipLen + cwLen) * 10;
    const need = 1.5 * mBall * d + mBar * (tipLen - cwLen) / 2, at = cwLen - 15;
    return { id, pivot, arm: [-tipLen, cwLen], min: -58, max: 0, weight: { at, w: 30, h: 30, density: need / (at * 900) } };
  }
  const line = (x0, y0, x1, y1) => (x) => y0 + (x - x0) * (y1 - y0) / (x1 - x0);

  // 6 - BOLT: counterweighted trapdoor -----------------------------------------
  (function () {
    const t = LS.tray(4), sL = t.shaftL, sR = t.shaftR, rail = line(40, 96, 300, 158);
    const q = [['B', 270], ['T', 208], ['O', 146], ['L', 84]];           // front of the queue first
    levels.push({
      word: 'BOLT', title: 'Counterweight',
      tip: 'The balls queue on the rail, so only the front one can leave. The counterweighted trapdoor holds one ball and gives way under two.',
      walls: [
        R(28, 40, 12, 68), S(40, 96, 300, 158),                         // magazine rail
        R(300, 158, 12, 68), R(372, 90, 12, 136),                        // neck above the rotor
        S(254, 366, 310, 348), R(194, 290, 12, 270), R(254, 366, 12, 62), // trapdoor tube
        S(sL.x1, 640, 330, 590), R(330, 540, 12, 62),                    // collector to the left shaft
        R(sL.x1, 640, 10, 102), R(sL.x0 - 12, 400, 12, 270),
        R(388, 340, sR.x0 - 388, 402), R(sR.x1, 240, 12, 430),           // right shaft
      ],
      tiles: q.map(([ch, x]) => ({ ch, x, y: rail(x) - 23 })),
      pins: q.map(([ch, x]) => ({ id: 'p' + ch, x: x + 26, y: rail(x + 26) - 28, len: 56, dir: 'v', knob: 'u' })),
      rotors: [{ id: 'r1', pivot: [342, 290], len: 120, angles: [-20, 20], state: 0 }],
      seesaws: [trapdoor('trap', [330, 440], 100, 122, 55)],
      solution: ['pB', 'r1', 'pT', 'r1', 'pO', 'r1', 'pL'],
      wrong: [['pB', 'pT', 'pO', 'pL'], ['r1', 'pB', 'pT', 'pO', 'pL'], ['pB', 'pT', 'r1', 'pO', 'pL']],
    });
  })();

  // 7 - CLAMP: pressure plate, remote gate, lift ---------------------------------
  (function () {
    const t = LS.tray(5), sL = t.shaftL, rail = line(110, 300, 368, 262);
    levels.push({
      word: 'CLAMP', title: 'Dead weight',
      tip: 'A ball resting on the pressure plate holds the far gate open, and only for as long as it stays there. The lift carries the next ball up.',
      walls: [
        R(sL.x0 - 12, 100, 12, 570),
        S(110, 172, 240, 153), R(sL.x1, 172, 10, 70),                    // door ramp into the shaft
        S(234, 152, 292, 146), S(290, 146, 368, 134),                    // plate floor, top ramp
        R(368, 134, 12, 570), R(430, 90, 12, 250), R(430, 414, 12, 290), // lift shaft
        S(430, 402, 530, 382), R(526, 330, 12, 60),                      // feeder shelf
        S(110, 300, 368, 262), R(sL.x1, 300, 10, 442),                   // magazine rail
      ],
      tiles: [
        { ch: 'C', x: 166, y: rail(166) - 23 }, { ch: 'L', x: 210, y: rail(210) - 23 }, { ch: 'M', x: 262, y: rail(262) - 23 },
        { ch: 'A', x: 403, y: 378 }, { ch: 'P', x: 452, y: 372 },
      ],
      pins: [{ id: 'pM', x: 236, y: rail(236) - 28, len: 56, dir: 'v', knob: 'u' }],
      gates: [
        { id: 'G', x: 140, y: rail(140) - 30, w: 8, h: 60, slide: [0, -58], ctrl: false },
        { id: 'door', x: 230, y: 122, w: 8, h: 56, slide: [0, -54] },
        { id: 'lift', look: 'lift', x: 405, y: 406, w: 46, h: 8, a: -8 * Math.PI / 180, slide: [0, -276], ticks: 110,
          parts: [{ dx: 0, dy: 152, w: 48, h: 292 }] },
      ],
      plates: [{ id: 'plate', seg: [238, 151, 290, 146], zone: [234, 104, 292, 140], targets: ['G'], mode: 'hold' }],
      solution: ['lift', 'door', 'door', 'lift', 'lift', 'pM', 'door'],
      wrong: [['lift', 'pM', 'door', 'door', 'lift', 'lift', 'door'], ['lift', 'door', 'lift', 'lift', 'pM'], ['pM', 'lift', 'door']],
    });
  })();

  // 8 - PIVOT: storage wheel -----------------------------------------------------
  (function () {
    const t = LS.tray(5), sL = t.shaftL, cx = 270, cy = 330;
    levels.push({
      word: 'PIVOT', title: 'Carousel',
      tip: 'The wheel turns a quarter either way. A ball in the top pocket rides round; whatever reaches the bottom drops out, and the next ball falls in on top.',
      walls: [
        ...ring(cx, cy, 64, [[242, 298], [62, 118]]),
        R(cx - 36, 70, 12, 204), R(cx + 24, 70, 12, 204),                // feed tower
        S(sL.x1, 560, 340, 500), R(340, 430, 12, 82),
        R(sL.x1, 560, 10, 182), R(sL.x0 - 12, 420, 12, 250),
      ],
      tiles: [...'IPTVO'].map((ch, i) => ({ ch, x: cx, y: 293 - 44 * i })),
      wheels: [{ id: 'w', x: cx, y: cy, r: 62 }],
      solution: ['w>', 'w<', 'w<', 'w<', 'w>', 'w>', 'w<', 'w<', 'w<'],
      wrong: [['w>', 'w>', 'w>', 'w>', 'w>', 'w>'], ['w<', 'w<', 'w<', 'w<', 'w<', 'w<'], ['w>', 'w<', 'w<', 'w<', 'w<', 'w<', 'w<']],
    });
  })();

  // 9 - WINCH: linked gates (escapement) + letter-tripped releases ---------------
  (function () {
    const t = LS.tray(5), sL = t.shaftL, sR = t.shaftR, rail = line(210, 150, 380, 126);
    levels.push({
      word: 'WINCH', title: 'Tripwire',
      tip: 'The two linked gates let one ball through per pair of taps. The first ball down each side trips a wire that frees the ball locked on the opposite side.',
      walls: [
        S(210, 150, 380, 126), R(380, 76, 10, 52),                       // magazine rail
        R(198, 150, 12, 76), R(126, 84, 12, 142),                        // neck above the rotor
        R(sL.x0 - 12, 60, 12, 610), R(sL.x1, 140, 10, 90),               // left perch + shaft
        S(sL.x1, 372, 150, 356), R(sL.x1, 372, 10, 370),
        S(222, 352, sR.x0, 420), R(sR.x0 - 10, 420, 10, 322),            // long ramp to the right shaft
        R(sR.x0 - 10, 140, 10, 90), R(sR.x1, 60, 12, 610),
      ],
      tiles: [
        { ch: 'W', x: 256, y: rail(256) - 23 }, { ch: 'C', x: 300, y: rail(300) - 23 }, { ch: 'N', x: 344, y: rail(344) - 23 },
        { ch: 'I', x: sL.cx, y: 174 }, { ch: 'H', x: sR.cx, y: 174 },
      ],
      pins: [
        { id: 'pI', x: sL.cx, y: 200, len: 72, knob: 'l', locked: true },
        { id: 'pH', x: sR.cx, y: 200, len: 72, knob: 'r', locked: true },
      ],
      gates: [
        { id: 'ga', x: 230, y: rail(230) - 28, w: 8, h: 56, slide: [0, -52], group: 'esc' },
        { id: 'gb', x: 278, y: 79, w: 8, h: 56, slide: [0, -34], open: true, group: 'esc' },
      ],
      rotors: [{ id: 'r1', pivot: [168, 290], len: 120, angles: [-20, 20], state: 1 }],
      plates: [
        { id: 'tl', seg: [104, 371, 148, 357], zone: [50, 330, 150, 365], targets: ['pH'], mode: 'latch' },
        { id: 'tr', seg: [310, 379, 390, 404], zone: [300, 340, 400, 398], targets: ['pI'], mode: 'latch' },
      ],
      solution: ['r1', 'ga', 'ga', 'r1', 'ga', 'ga', 'r1', 'ga'],
      wrong: [['ga', 'ga', 'ga', 'ga', 'ga'], ['r1', 'ga', 'ga', 'ga', 'ga', 'ga'], ['ga', 'ga', 'r1', 'ga', 'ga', 'r1', 'ga']],
    });
  })();

  // 10 - SPRING: wheel + trapdoor + lift + tripwire ------------------------------
  (function () {
    const t = LS.tray(6), sL = t.shaftL, sR = t.shaftR, cx = 250, cy = 300;
    levels.push({
      word: 'SPRING', title: 'Clockwork',
      tip: 'The wheel has two ways out: down into the trapdoor tube, or out to the right. The first pair to fall through the trapdoor trips the wire that frees G.',
      walls: [
        ...ring(cx, cy, 64, [[242, 298], [62, 118], [350, 45]]),
        R(cx - 36, 56, 12, 188), R(cx + 24, 56, 12, 188),                // feed tower
        R(cx + 24, 378, 12, 112), R(cx - 36, 445, 12, 170),              // trapdoor tube
        R(152, 400, 12, 215),                                            // lift shaft
        S(sL.x1, 700, 345, 640), R(345, 600, 12, 52),                    // collector to the left shaft
        R(sL.x1, 700, 10, 42), R(sL.x0 - 12, 400, 12, 270),
        S(296, 388, sR.x0, 425), R(sR.x0 - 10, 425, 10, 317),            // right ramp + shaft
        R(sR.x0 - 10, 140, 10, 90), R(sR.x1, 60, 12, 610),
      ],
      tiles: [
        ...[...'SRNI'].map((ch, i) => ({ ch, x: cx, y: 263 - 44 * i })),
        { ch: 'P', x: 189, y: 560 }, { ch: 'G', x: sR.cx, y: 174 },
      ],
      pins: [{ id: 'pG', x: sR.cx, y: 200, len: 72, knob: 'r', locked: true }],
      gates: [{ id: 'lift', look: 'lift', x: 189, y: 590, w: 50, h: 8, a: 8 * Math.PI / 180, slide: [0, -152], ticks: 70,
        parts: [{ dx: 0, dy: 14, w: 46, h: 20 }] }],
      wheels: [{ id: 'w', x: cx, y: cy, r: 62 }],
      seesaws: [trapdoor('trap', [350, 505], 100, 122, 55)],
      plates: [{ id: 'tl', seg: [228, 572, 292, 572], zone: [222, 545, 300, 625], targets: ['pG'], mode: 'latch' }],
      solution: ['w<', 'w<', 'lift', 'w>', 'w<', 'w<', 'w<'],
      wrong: [['w>'], ['w<', 'w<', 'w>', 'lift'], ['lift', 'w<', 'w<', 'w<', 'w<', 'w>']],
    });
  })();

  return levels;
});
