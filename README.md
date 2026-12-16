# Letterworks

A physics-based mechanical word puzzle. Each level gives you a scrambled word
whose letters are printed on balls sitting in a small machine. You never touch a
ball: you pull pins, tip ramps, swing flaps and slide gates, and gravity does
the rest. The word has to end up spelled in the cups at the bottom.

**Play it:** open [`letterworks.html`](letterworks.html) in any browser. It is
a single self-contained file (no server, no network).

## How it plays

- **Pins** (amber rod with a ring) are pulled once and are gone.
- **Rotors** (amber bar on a hub) tip between two positions. The centre one
  sends balls left or right; the flaps on the ramps either bridge a holding
  chamber or stand up and divert the next ball into it.
- **Gates** (amber bar with grip notches on a dotted track) slide open and
  closed as often as you like.
- **The tray** is a row of cups that capture whatever falls into them. A ball
  arriving from the left rolls across filled cups and drops into the first
  empty one; from the right it fills from the right. So the order of arrival,
  and the side, decide where a letter lands, and a wrong letter stays where it
  fell.

From level 6 on, the letters work the machine themselves. Amber parts are
yours; **teal parts are moved only by letters**:

- **Counterweighted trapdoor** (teal arm with a weight block): a real hinged
  body. The weight balances one ball, so the first ball waits on it; a second
  ball overloads it, both drop through in order, and the weight swings it shut.
- **Pressure plate** (teal strip with a dashed wire): while a ball rests on it,
  the gate at the far end of the wire is held open. Roll the ball off and the
  gate shuts again.
- **Tripwire** (same look, one-shot): the first ball to cross it pulls a
  locked pin (teal pin with a square head) somewhere else in the machine.
- **Storage wheel** (four amber paddles in a housing, two round arrow
  buttons): each tap indexes it a quarter turn. A ball in a pocket rides
  round; a pocket that reaches an opening empties, and the feed tower drops
  the next ball into the top pocket.
- **Lift** (amber deck on a hatched column): tap to send it up, tap again to
  bring it down. It carries whatever is on the deck.
- **Linked gates** (two amber gates joined by a rod): one tap moves both, one
  opening as the other closes, so they pass exactly one ball per pair of taps.

Stacked balls can only leave bottom-first, queues only release their front
ball, chambers and pockets hold one ball, and plates only work while they are
weighted, so the order you do things in is rarely the spelling order. A bad move can make a level unsolvable: use Undo or Reset.

Controls: tap or click amber parts. `Z` undo, `R` reset, `H` hint, `G` grid,
arrow keys change level. Hint first reveals the word, then points at the next
move of a known solution.

| # | Word   | Introduces                                         | Moves |
|---|--------|----------------------------------------------------|-------|
| 1 | CAT    | pins, release order                                | 3     |
| 2 | FISH   | shared funnel, rotating ramp                       | 6     |
| 3 | PLANT  | holding chamber (a letter must wait)               | 10    |
| 4 | ORANGE | crossing path, re-usable sliding gate              | 13    |
| 5 | PLANET | two chambers, direct drop, everything interacting  | 13    |
| 6 | BOLT   | counterweighted trapdoor: a ball must wait for a partner | 7 |
| 7 | CLAMP  | lift + pressure plate holding a remote gate         | 7     |
| 8 | PIVOT  | four-pocket storage wheel under a feed tower        | 9     |
| 9 | WINCH  | linked escapement gates, tripwires that free locked balls | 8 |
| 10 | SPRING | wheel with two exits + trapdoor + lift + tripwire  | 7     |

Levels 2-5 share one builder (two stacks over a funnel); levels 6-10 are each
laid out by hand as a different contraption.

You never need fast fingers. The clock stops when the machine is at rest, so
"wait until everything stops, then make the next move" is exactly
reproducible, and the verifier checks that playing that way solves every
level whatever instant you start at. Moving early is usually fine too, but
flipping a diverter while a ball is still on it sends that ball the other way.

## Code layout

```
src/sim.js      simulation core: a small purpose-built physics engine (no DOM, no dependencies)
src/levels.js   level data on the 30 px grid: builder for levels 2-5, hand-laid levels 6-10
src/game.js     canvas rendering, input, HUD
src/index.html  development page (loads the files above)
tools/build.js  inlines everything into letterworks.html
tools/verify.js headless check of every level (see below)
tools/try.js    debug runner: node tools/try.js <level> [move | move~ticks ...]
tools/e2e.js    browser smoke test (Playwright, touch input)
```

```
npm run verify   # physics-verify all ten levels (about a minute)
npm run build    # regenerate letterworks.html after editing src/
```

`verify.js` runs the same simulation code as the game and, for every level,
checks that: the stored solution spells the word and every ball ends upright;
two runs are bit-identical; reset is exact; undo (rebuild + replay) reproduces
each earlier state even when moves were made mid-motion, with seesaw angles,
wheel angle and plate/tripwire state included in the comparison; the solution
survives 36 impatient timings (a move every 3-7 s without waiting) at least
70% of the time; wait-for-rest play solves from 20 different starting phases;
spelling-order play, 40 shuffles of the solution, doing nothing, and each
level's hand-listed tempting mistakes (`wrong`) all fail.

### The grid

Levels are laid out on 30 px units: the board is 18 wide and 30 tall. Press
`G` in the game (or open `letterworks.html#6grid`) for the overlay.

| Thing | Rule |
|---|---|
| Wall | 12 px thick, along a grid line: `W(x1, y1, x2, y2)` in grid units |
| Channel | 2 units between wall lines, leaving 48 px for the 44 px ball |
| Cups | 2 units apart, centred on grid columns, rims on row 27 |
| Drop shafts | the 2-unit columns over the tray's ledges: x = 7-N..9-N and 9+N..11+N for an N-letter word |
| Shaft inner walls | stop at row 24.5 so a ball can roll from the ledge into the tray |
| Ramps | between grid points; 1:2 is brisk, 1:4 gentle, shallower than 1:6 is slow |
| Pins | 60 px across a channel; `pin(id, x, y)` and `onPin(letter, x, y)` |

Half units are fine. `onLine`, `top` and `standing` in `levels.js` place balls,
plates and upright bars on a sloped wall without pixel arithmetic. Mechanism
sizes (rotor length, lift deck, trapdoor arm) are still given in pixels.

### Design notes

- **Real physics, purpose-built.** The game only has two kinds of free body:
  identical balls, and arms on one hinge. Everything else is fixed or driven
  along a set path. `sim.js` simulates exactly that - circles against boxes
  and each other, hinged arms, and moving parts that push and carry - with a
  sequential-impulse solver at 8 substeps per tick. Balls roll, spin, stack
  and get pushed by gravity, contact and friction; nothing is tweened or
  snapped into a cup. (Earlier versions used Matter.js; a general engine
  needed a growing list of workarounds for this narrow job.)
- **Same result on every device.** The simulation and the level builder use
  only `+ - * /` and `Math.sqrt`, which every JavaScript engine computes
  identically, plus their own sine and cosine. The verifier poisons
  `Math.sin`, `Math.atan2`, `Math.hypot` and the rest to prove none is used.
- **Cups.** Each cup has two angled shoulders, so a ball seats dead centre.
  The balls are bottom-weighted (the brass dot): once cradled, a damped
  restoring torque swings the letter upright before the ball comes to rest.
  A lid then latches over the cup, which is what lets later balls roll across
  a filled cup to the next empty one. The tray itself is frictionless so balls
  coast across it at constant speed.
- **Deterministic.** The world advances in fixed 1/60 s ticks (two physics
  substeps each) and stops ticking when everything is at rest. Ball speed is
  capped below the thickness of the thinnest part, so nothing tunnels.
- **Undo and reset.** Every sim is built from level data, and player actions
  are logged as `(tick, component)`. Reset rebuilds the level; undo rebuilds
  it and replays the log up to the instant before the last move, which
  reproduces that state exactly (checked bit-for-bit in `verify.js`).
- **Letter-driven parts are physics too.** The trapdoor is a dynamic arm on
  a hinge whose counterweight is sized for 1.5 balls; its end stop takes part
  in the solve, so one ball is held and two are not, with nothing scripted. Plates and tripwires only sense a ball's position and then move an
  ordinary gate or pin. The wheel and lift are kinematic bodies that push and
  carry balls by contact.
- **At rest** is judged by net travel from an anchor point. The tray limits
  sideways speed so a ball arriving from a tall shaft cannot skip a cup.
- **Levels are data.** A level is a word plus lists of walls, tiles, pins,
  gates, rotors, seesaws, wheels and plates; the tray is generated from the word length. Add an entry
  to `src/levels.js`, give it a `solution` (and `wrong` sequences), and `npm run verify` will tell you
  whether the machine really works.
