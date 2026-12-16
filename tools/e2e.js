// Browser smoke test of the standalone build: plays every level's stored
// solution with real pointer input, then exercises undo, reset and hint.
const { chromium, devices } = require('playwright');
const path = require('path');
(async () => {
  const shots = process.argv[2];
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto('file://' + path.join(__dirname, '..', 'letterworks.html'));
  await p.waitForTimeout(300);
  let bad = 0;
  const ok = (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); if (!c) bad++; };
  const settle = () => p.waitForFunction(() => window.__game.G.sim.settled, null, { timeout: 30000 });
  const tap = async (id) => {
    const pt = await p.evaluate((id) => {
      const g = window.__game.G, c = g.sim.byId[id], r = document.getElementById('c').getBoundingClientRect();
      return { x: r.left + c.x * r.width / 540, y: r.top + c.y * r.height / 900 };
    }, id);
    await p.touchscreen.tap(pt.x, pt.y);
  };
  const n = await p.evaluate(() => window.LetterLevels.length);
  for (let li = 0; li < n; li++) {
    const sol = await p.evaluate(() => window.__game.G.sim.level.solution);
    const word = await p.evaluate(() => window.__game.G.sim.level.word);
    if (li === 2) {                     // exercise undo / reset / hint on one level
      await tap(sol[0]); await p.waitForTimeout(250);
      await tap(sol[1]); await settle();
      await p.click('#undo'); await p.waitForTimeout(50);
      const st = await p.evaluate(() => ({ m: +document.getElementById('moves').textContent, h: window.__game.G.sim.history.length }));
      ok(st.m === 1 && st.h === 1, 'undo removes one move');
      await p.click('#undo');
      ok(await p.evaluate(() => window.__game.G.sim.history.length === 0 && document.getElementById('undo').disabled), 'undo back to the start');
      await tap(sol[3]); await settle();
      ok(await p.evaluate(() => {
        document.getElementById('reset').click();
        const L = window.LetterSim, s = window.__game.G.sim;
        return s.fingerprint() === new L.Sim(s.level).fingerprint();
      }), 'reset restores the initial state');
      await p.click('#hint'); await p.click('#hint');
      ok(await p.evaluate(() => window.__game.G.hintId) === sol[0], 'hint points at the first move');
    }
    for (const id of sol) { await tap(id); await settle(); }
    await p.waitForSelector('#panel.win:not([hidden])', { timeout: 5000 }).catch(() => {});
    const res = await p.evaluate(() => ({ over: window.__game.G.over, title: document.getElementById('panel-title').textContent, moves: document.getElementById('moves').textContent }));
    ok(res.over === 'win' && res.title === word, `level ${li + 1} ${word} solved by tapping (${res.moves} moves)`);
    if (shots) await p.screenshot({ path: path.join(shots, `win${li + 1}.png`) });
    await p.click('#panel-btns button.primary');
    await p.waitForTimeout(200);
  }
  // letter-driven parts ignore the player's finger; a lift answers anywhere on its column
  const hist = () => p.evaluate(() => window.__game.G.sim.history.length);
  const tapAt = async (x, y) => {
    const r = await p.evaluate(() => { const b = document.getElementById('c').getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; });
    await p.touchscreen.tap(r.l + x * r.w / 540, r.t + y * r.h / 900);
  };
  await p.evaluate(() => window.__game.load(8)); await p.waitForTimeout(600);
  await tap('pI'); await tap('pH');
  ok(await hist() === 0, 'locked pins cannot be pulled by touch');
  await p.evaluate(() => window.__game.load(6)); await p.waitForTimeout(600);
  await tap('G');
  ok(await hist() === 0, 'plate-driven gate cannot be moved by touch');
  await tapAt(390, 560);
  ok(await hist() === 1, 'lift responds to a touch on its column');
  await settle();
  ok(await p.evaluate(() => window.__game.G.sim.byId.plate.pressed && window.__game.G.sim.byId.G.open), 'ball carried up by the lift holds the plate and opens the remote gate');
  // a wrong finish shows the fail panel
  await p.evaluate(() => window.__game.load(0));
  for (const id of ['pA', 'pT', 'pC']) { await tap(id); await settle(); }
  await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__game.G.over === 'fail' && !document.getElementById('panel').hidden), 'wrong word shows the retry panel');
  if (shots) await p.screenshot({ path: path.join(shots, 'fail.png') });
  ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
  await b.close();
  process.exit(bad ? 1 : 0);
})();
