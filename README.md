# Token Radar

A token launch radar: 203 pre-token protocols ranked by an implied token value, each with a concrete farm plan, on one static dashboard. It reads a frozen DefiLlama snapshot (758 protocols, 40 on the house watchlist), covers every watchlist protocol, and sets the 24 largest live-token protocols aside with their market values.

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/alfeindumalang/makefun-token-radar-20261201/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/alfeindumalang/makefun-token-radar-20261201/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

## Run it

```sh
node main.ts
```

The program reads the sealed snapshot at `/input/snapshot.json` (or `--input <snapshot.json|directory>`) and writes the ranked board to `/output/board.json`, the dashboard's data to `/output/data.js`, and the dashboard, screenshots and dossier into `/output`. With a local copy of the snapshot:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22.18 or later, standard library only. No network, no clock, no randomness: two runs on the same snapshot write the same bytes.

## How the value is scored

Implied value = TVL × benchmark multiple × growth × maturity. The benchmark multiple is the median market-cap-to-TVL ratio of the live-token protocols in the same category, recomputed from the snapshot itself; a category with fewer than three live peers uses the global median. Growth is the seven-day TVL change clamped to −50%…+100% and weighted 0.6. Maturity rises from 0.55 to 1.00 over four years listed with no token. No protocol name is special-cased: the same formula scores every row.

## What is in the repo

- `main.ts` — the entrypoint: reads the snapshot, scores the board, writes `board.json`, `data.js`, the dashboard, the screenshots and `dossier.json`.
- `lib/model.ts` — the radar-2 model, the farm plans, the board builder and the gate checks.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied from the competition kit.
- `dashboard/` — the static page: a sortable, filterable board, a detail view per protocol with the model's breakdown and farm plan, the benchmark multiples, and the live-token set.
- `screenshots/` — three captures of the dashboard: the board, a protocol's detail view, and a filtered view.

## License

MIT. See `LICENSE`.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
