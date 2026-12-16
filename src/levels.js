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
  const { R, S } = LS;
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

  return levels;
});
