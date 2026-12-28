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
