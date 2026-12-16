// Headless verification of every level, using the exact simulation code the
// game runs. `npm run verify`
//
//   1. the stored solution spells the word (waiting for rest between moves)
//   2. the simulation is deterministic (two runs give bit-identical states)
//   3. undo (rebuild + replay of the action log) restores the exact state
//      that existed just before the undone move, even mid-motion
//   4. the solution still works when the player does not wait for rest
//   5. tiles never exceed the speed cap or leave the board
//   6. pulling everything in naive orders does NOT solve the level
//   6b. waiting for rest before each move solves the level whatever instant
//      the first move is made at (20 phases)
//   8. nothing uses engine-dependent maths (see the poisoned Math functions)
//   7. every hand-listed wrong sequence (level.wrong) fails, and fails the
//      same way twice; letter-driven parts (plates, triggers, seesaws) are
//      part of the fingerprint, so 2 and 3 cover them too
// Functions whose last bit may differ between JavaScript engines are off
// limits to the simulation and the level builder: poison them, so any use
// fails the run. (+ - * / and Math.sqrt are exactly specified.)
['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'exp', 'expm1', 'log', 'log2', 'log10',
  'log1p', 'pow', 'cbrt', 'hypot', 'random'].forEach((f) => { Math[f] = () => { throw new Error('Math.' + f + ' used by the simulation'); }; });
const { Sim, C, sin, cos } = require('../src/sim.js');
const levels = require('../src/levels.js');

let failed = 0;
const check = (ok, msg) => { if (!ok) { failed++; console.log('    FAIL: ' + msg); } return ok; };
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function play(level, ids, wait) {
  // wait(i) -> ticks to wait after move i, or null to wait until at rest
  const sim = new Sim(level);
  sim.runUntilSettled();
  let ok = true, vmax = 0, rejected = 0;
  const guard = () => {
    for (const t of sim.tiles) {
      const p = t.body.position, v = sim.speedOf(t);
      vmax = Math.max(vmax, v);
      if (p.x < 0 || p.x > C.W || p.y < 0 || p.y > C.H) ok = false;
    }
  };
  ids.forEach((id, i) => {
    if (!sim.act(id)) { rejected++; return; }
    const w = wait ? wait(i) : null;
    if (w == null) { let n = 0; while (n++ < 6000 && sim.step()) guard(); }
    else for (let k = 0; k < w; k++) { sim.step(); guard(); }
  });
  let n = 0; while (n++ < 6000 && sim.step()) guard();
  return { sim, inBounds: ok, vmax, rejected, status: sim.status() };
}

levels.forEach((level, li) => {
  console.log(`Level ${li + 1}  ${level.word}  (${level.solution.length} moves)`);
  const sol = level.solution;

  const a = play(level, sol);
  check(a.status.solved, `solution gives "${a.status.spelled}"`);
  check(a.sim.settled, 'world did not come to rest');
  check(a.rejected === 0, 'a solution move was not available when its turn came');
  check(a.inBounds, 'a tile left the board');
  check(a.vmax <= C.VMAX + 1e-6, 'speed cap exceeded: ' + a.vmax.toFixed(2));
  check(a.sim.tiles.every((t) => Math.abs(sin(t.body.angle)) < 0.02 && cos(t.body.angle) > 0), 'a ball did not end upright');
  console.log(`    solution -> ${a.status.spelled}, ${a.sim.tick} ticks`);

  const b = play(level, sol);
  check(a.sim.fingerprint() === b.sim.fingerprint(), 'two identical runs diverged');

  check(new Sim(level).fingerprint() === new Sim(level).fingerprint(), 'reset is not exact');

  // undo: act at awkward moments (mid-motion), snapshot before each move,
  // then check that replaying the log reproduces every snapshot exactly.
  const r = rng(li + 7), live = new Sim(level), snaps = [];
  sol.forEach((id) => {
    const w = 15 + Math.floor(r() * 220);
    for (let k = 0; k < w; k++) live.step();
    snaps.push(live.fingerprint());
    live.act(id);
  });
  let undoOk = true;
  for (let k = sol.length - 1; k >= 0; k--) {
    const h = live.history.slice(0, k);
    const back = Sim.replay(level, h, live.history[k].tick);
    if (back.fingerprint() !== snaps[k]) undoOk = false;
  }
  check(undoOk, 'undo replay did not reproduce an earlier state');
  console.log('    deterministic, reset exact, undo exact');

  // impatient players: a move every 3-7 seconds, whether or not balls are still rolling
  let good = 0, total = 0;
  const waits = [180, 220, 260, 300, 360, 420];
  waits.forEach((w) => { total++; if (play(level, sol, () => w).status.solved) good++; });
  for (let s = 0; s < 30; s++) {
    const rr = rng(1000 + s * 31 + li);
    total++; if (play(level, sol, () => 180 + Math.floor(rr() * 260)).status.solved) good++;
  }
  console.log(`    solved without waiting for rest: ${good}/${total} timing variations`);
  check(good >= total * 0.7, 'solution is too timing-sensitive');

  // settle-then-act must not hinge on sub-second phase: start the solution
  // at 20 different instants during the opening settle, then wait for rest
  // before every later move. Every one of them has to solve.
  let phase = 0;
  for (let k = 0; k < 40; k += 2) {
    const sim = new Sim(level);
    for (let i = 0; i < k; i++) sim.step();
    for (const id of sol) { sim.act(id); let n = 0; while (n++ < 6000 && sim.step()); }
    if (sim.status().solved && sim.settled) phase++;
  }
  console.log(`    solved from ${phase}/20 different starting phases (waiting for rest)`);
  check(phase === 20, 'wait-for-rest play is not robust to when the first move is made');

  // naive play must fail
  const word = level.word;
  const pinFor = (ch) => ((level.pins || []).find((p) => p.id.slice(1) === ch) || {}).id;
  const spelling = [...word].map(pinFor).filter(Boolean);
  if (spelling.length === word.length) {
    const s = play(level, spelling).status;
    check(!s.solved, 'releasing letters in spelling order solves the level');
    console.log(`    pins pulled in spelling order -> ${s.spelled} (not solved)`);
  }
  let lucky = 0; const N = 40;
  for (let s = 0; s < N; s++) {
    const rr = rng(77 + s * 13 + li), order = [...sol];
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rr() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    if (play(level, order).status.solved) lucky++;
  }
  console.log(`    shuffled solution moves that still solve: ${lucky}/${N}`);
  // (the 3-move tutorial is exempt: half of all orderings of 3 pins are fine by design)
  if (sol.length > 4) check(lucky <= N * 0.25, 'order of operations barely matters');

  // hand-listed tempting mistakes must fail, deterministically
  (level.wrong || []).forEach((seq) => {
    const w1 = play(level, seq), w2 = play(level, seq);
    check(!w1.status.solved, 'wrong sequence solves the level: ' + seq.join(' '));
    check(w1.sim.fingerprint() === w2.sim.fingerprint(), 'wrong sequence is not deterministic: ' + seq.join(' '));
    check(w1.inBounds, 'a tile left the board in a wrong sequence');
  });
  if (level.wrong) console.log(`    ${level.wrong.length} listed wrong sequences all fail`);
  // doing nothing must not solve it either
  check(!play(level, []).status.solved, 'level solves itself');
});

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
