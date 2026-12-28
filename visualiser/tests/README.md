# Visualiser tests

`npm test` (from `visualiser/`) runs everything. One file:
`node --test tests/gps/test_map_match.js`.

The folders follow `src/`:

| Folder | What it checks |
|---|---|
| `app/` | the whole page put together, and rules that hold across all files |
| `core/` | notices, saving files, full screen, shared state |
| `gps/` | the GPS path: filter, stops, snapping to roads, junctions |
| `live/` | Live view: Bluetooth, the live map, graph and controls |
| `map/` | the 2D and 3D maps, colours, key, image export |
| `media/` | photos and voice notes |
| `osm/` | road, building and satellite data |
| `render/` | the skin graph and what is drawn on it |
| `signal/` | reading CSV files and the skin, pulse and motion maths |
| `spatial/` | several walks together: places, streets, statistics, projects |
| `ui/` | panels, tables, lists and settings |

Not run by `npm test`:

- `support/`: what tests share, such as `boot_app.js` (opens the real page) and
  `skin_response.js` (a made-up skin response).
- `fixtures/`: saved results that tests compare with.
- `manual/`: measurements and checks run by hand.

Tests on real walks need `tracks/`, which is not in git. Without it they show as
skipped.

A new test goes in the folder of the code it checks, named `test_<subject>.js`.
Before trusting it, break the code on purpose and see it fail.

## Testing the tests

Two checks keep the tests honest:

- **A test must check something.** `npm test` fails any test that finishes
  without using `assert`. Usually its checks sit in an `if` or a loop that never
  ran. (`support/must_check.js`)
- **A break should be noticed.** `npm run breakcheck` breaks the lines changed
  since the last push, one small break at a time, and lists the ones no test
  noticed. It takes a minute or two, and never changes a file. The pre-push hook
  runs it too, but only as advice. `-- --since=HEAD~3` goes further back, and
  `-- --seconds=120` tries for longer. (`manual/break_check/`)

The second list needs reading. Some breaks make no difference to anyone, such as
a guard against something that can't happen. If breaking a line would matter, add
a check for it.

The firmware has the same two: `firmware/tests/must_check.py`, which
`run_tests.sh` runs, and `firmware/tests/break_check.py`.
