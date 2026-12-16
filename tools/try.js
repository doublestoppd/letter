// Debug helper: node tools/try.js <levelNumber> <id> <id> ...   (ids prefixed with ~N wait N ticks only)
const { Sim } = require('../src/sim.js');
const levels = require('../src/levels.js');
const [n, ...acts] = process.argv.slice(2);
const sim = new Sim(levels[n - 1]);
sim.runUntilSettled();
const dump = (label) => console.log(label.padEnd(8), 't=' + sim.tick, sim.settled ? 'settled' : 'MOVING', sim.status().spelled,
  sim.tiles.map((t) => `${t.ch}(${t.body.position.x.toFixed(0)},${t.body.position.y.toFixed(0)},${(t.body.angle * 180 / Math.PI).toFixed(0)}°)`).join(' '));
dump('init');
for (const a of acts.length ? acts : levels[n - 1].solution) {
  const m = /^(.+?)~(\d+)$/.exec(a);
  if (!sim.act(m ? m[1] : a)) console.log('!! cannot act', a);
  if (m) { for (let i = 0; i < +m[2]; i++) sim.step(); } else sim.runUntilSettled();
  dump(a);
}
console.log(sim.status());
