# Letterworks

A physics-based mechanical word puzzle. Each level gives you a scrambled word
whose letters are rigid tiles sitting in a small machine. You never touch a
tile: you pull pins, tip ramps, swing flaps and slide gates, and gravity does
the rest. The word has to end up spelled in the tray at the bottom.

**Play it:** open [`letterworks.html`](letterworks.html) in any browser. It is
a single self-contained file (no server, no network).

## How it plays

- **Pins** (amber rod with a ring) are pulled once and are gone.
- **Rotors** (amber bar on a hub) tip between two positions. The centre one
  sends tiles left or right; the flaps on the ramps either bridge a holding
  chamber or stand up and divert the next tile into it.
- **Gates** (amber bar with grip notches on a dotted track) slide open and
  closed as often as you like.
- **The tray** captures whatever falls into it. A tile arriving from the left
  slides across filled slots and drops into the first empty one; from the
  right it fills from the right. So the order of arrival, and the side, decide
  where a letter lands, and a wrong letter stays where it fell.

Stacked tiles can only leave bottom-first, both stacks share one funnel, and
chambers hold one tile, so the order you release things in is rarely the
spelling order. A bad move can make a level unsolvable: use Undo or Reset.

Controls: tap or click amber parts. `Z` undo, `R` reset, `H` hint,
arrow keys change level. Hint first reveals the word, then points at the next
move of a known solution.

| # | Word   | Introduces                                         | Moves |
|---|--------|----------------------------------------------------|-------|
| 1 | CAT    | pins, release order                                | 3     |
| 2 | FISH   | shared funnel, rotating ramp                       | 6     |
| 3 | PLANT  | holding chamber (a letter must wait)               | 10    |
| 4 | ORANGE | crossing path, re-usable sliding gate              | 13    |
| 5 | PLANET | two chambers, direct drop, everything interacting  | 13    |

## Code layout

```
src/sim.js      simulation core (Matter.js, fixed timestep, no DOM)
src/levels.js   level data + the small builder used by levels 2-5
src/game.js     canvas rendering, input, HUD
src/index.html  development page (loads the files above)
vendor/         matter.min.js 0.20.0
tools/build.js  inlines everything into letterworks.html
tools/verify.js headless check of every level's solution
tools/e2e.js    browser smoke test (Playwright, touch input)
```

```
npm install
npm run verify   # physics-verify all five solutions, determinism and undo
npm run build    # regenerate letterworks.html after editing src/
```

### Design notes

- **Real physics.** Tiles are Matter.js rigid bodies moved only by gravity and
  contact. Nothing is tweened or snapped into a slot. Tiles are
  rotation-locked (they slide, fall, stack and get pushed, but do not tumble)
  so letters stay upright and readable and the machines behave repeatably.
- **Deterministic.** The world advances in fixed 1/60 s ticks (two physics
  substeps each) and stops ticking when everything is at rest. Tile speed is
  capped below the thickness of the thinnest part, so nothing tunnels.
- **Undo and reset.** Every sim is built from level data, and player actions
  are logged as `(tick, component)`. Reset rebuilds the level; undo rebuilds
  it and replays the log up to the instant before the last move, which
  reproduces that state exactly (checked bit-for-bit in `verify.js`).
- **Levels are data.** A level is a word plus lists of walls, tiles, pins,
  gates and rotors; the tray is generated from the word length. Add an entry
  to `src/levels.js`, give it a `solution`, and `npm run verify` will tell you
  whether the machine really works.
