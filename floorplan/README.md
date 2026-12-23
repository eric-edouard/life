# Life's maps

- [Product](https://eric-edouard.github.io/life/product.html): what Life can do.
- [Technical](https://eric-edouard.github.io/life/technical.html): the parts of the code and how they connect.
- [How it works](https://eric-edouard.github.io/life/how.html): 27 mechanisms explained step by step, such as Hey Life, the private connection or a signed release.

Click a box to open it, or to read its details. **Start here** gives a short tour and **Flows** follows one example from start to end.
The switch at the top opens the matching place on another map.
A large coloured box is a main part, a dark one is a normal part and a small one is a detail. On Product and Technical the colour is the area. On a How it works page the colour is where the step runs, and the numbers follow the main path: the steps of `walk`, without those listed in `aside`, which only some cases need.
Between boxes, only written connections show. To add file imports between the boxes of a view, turn on **Uses** in the filter menu. The side panel lists the others.

## Files

| File | Holds |
| --- | --- |
| `NAMING.md` | The words and the wording rules |
| `product/architecture.json` | The boxes, connections, flows and tour of the Product map |
| `architecture.json` | The same for the Technical map |
| `links.json` | Which product box matches which technical box |
| `descriptions/` | One name and one sentence per file, shared by both maps |
| `how/groups.json`, `how/<page>.json` | The groups of How it works, and one file per page: its steps, lines, walkthrough, code files and matching boxes |
| `look.json`, `icons.json` | The icon and the weight (main, normal or minor) of every box, and the drawings of the icons ([Lucide](https://lucide.dev), ISC licence) |
| `look.mjs`, `draw.js`, `place.mjs` | The colours and styles, the drawing of boxes and lines, and the place of each step on its page |
| `build.mjs`, `how.mjs`, `switch.js`, `publish.mjs` | Build the maps, join them and publish them |
| `viewer.mjs` | Life's changes to Floorplan's words and layout, and the boxes that stand in a row below because they serve every other part |
| `images/` | The pictures in the main README |

The rest is generated and stays out of Git.

## Update

1. Install [Floorplan](https://github.com/haydenschmitty/floorplan) 0.11.0 or later (with Node 20.11 or later) in Claude Code, or set `FLOORPLAN_SKILL` to its `skills/floorplan` folder.
2. Run `node floorplan/build.mjs`. It lists new files without a box, and boxes without a link or an icon. `--look` only redraws the last build, in two seconds. `node floorplan/how/check.mjs floorplan/how/<page>.json` checks one page.
3. Run Floorplan's `describe.mjs` for new and changed files, and fill in what it asks, following `NAMING.md`.
4. Build again and open `floorplan/site/index.html`. Replace the pictures in `images/` if the Product front page or the Hey Life page changed.
5. After the change is on main, run `node floorplan/publish.mjs` in a clean checkout of main. It builds again and publishes.

The maps are documentation. No check or test depends on them.
The published pages contain names, descriptions, file paths, connections, and the names and comments of functions and types. They contain no function bodies.
