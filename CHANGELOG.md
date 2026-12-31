# Changelog

## 0.3.0

- `design-bridge` command, installed with `npm link`.
- The plugin connects by itself. The key is persistent, is no longer printed, and `design-bridge rotate` replaces it. Run `rotate` once after upgrading, because 0.2.0 printed the key.
- Every command except `status` and `document` needs `--target <code>` from `design-bridge status`.
- `design-bridge start` and `status --wait`.
- The service stops by itself 3 minutes after the plugin is stopped or its file is closed, or after 10 minutes when no panel ever connected, so an agent can start it in the background and nothing is left running. A request with the key starts that time again. It stays while the key is being replaced, and an unanswered command holds it for an hour at most; a panel that waits for its turn or an agent that keeps asking holds it for as long as it asks.
- While it runs, the plugin's window is a title bar at the bottom of the canvas, left of Figma's toolbar. It opens into the panel only when something needs you (the service does not answer, the key is missing or has changed, another document or another run of the plugin is connected, or one command has run for a minute) and shrinks again 3 seconds after the connection is back. A plugin with no window gets Figma's "Running" bar with a spinner, which a plugin cannot remove.
- After a review of everything since the harmonies: a window that Figma cannot place does not stop the plugin or keep the panel closed; time that the computer slept or that its clock jumped counts neither for nor against an unanswered command or a silent panel; and the advice for a command that has not reported back tells the person to wait while the window is a title bar or its panel is applying changes or keeping the result, and to take over only when the window is gone. `npm run demo` is gone: it could not work since commands carry a target.
- `tree`, `get`, `find`, `styles`, `variables` and `fonts` take their arguments on the command line. `run -` reads stdin, and `run --out <file>` saves the answer and prints a summary.
- The CLI prints compact JSON, or text for `tree`; `--pretty` indents. Reads print only their data and `run` leaves out the request ID. A refused command or failed read is one line on stderr. Unknown options and extra arguments are errors.
- `result` prints the answer as `run` would have, and exits 1 when the command failed. `status` says what to ask the person at the computer when Figma no longer answers a pending command.
- Skill helpers: `frame` and `text` stay. `paint`, `node`, `create`, `update`, `instance` and `writeBatch` are gone; plain JSON is as short.
- `get` and `selection` leave out defaults and shorten paints, padding and bindings; `get` takes `fields` and `raw: true`, also together. A text with a text style leaves out the font properties that equal the style's. Operations that change the document answer with `{ id }`, or with the node when the command says `"return": "node"`.
- New reads: `tree` outlines a page or node with one line per node, `find` searches by name, type, text or component. Both say when they left something out.
- `document`, `styles` and `variables` return short items with hex colours and `{ alias: id }`; `styles` and `variables` filter by `query`. `variable.upsert` takes back `id`, `name`, `description`, `codeSyntax` and `scopes` under these names and `valuesByMode` as `values`; `style.upsert` takes `id` and `name`, `type` as `kind`, and the rest inside `props`. `fonts` needs a `query` and returns at most 100 families.
- Writes take what reads return: hex colours, variable IDs, `$ref` and `{ color, var }` as paints, and `padding`. `{ "var": id }` as a property value binds it at creation. Writing back a value that is already there keeps its variable or text style.
- A batch is checked before it runs. An unknown operation or property, a missing field, or a `$ref` that is not defined yet is refused with `failedIndex` and `field`, and nothing changes.
- A field that an operation, a node in `children` or the batch does not have is refused too; 0.2.0 ignored it and answered `ok: true`. An ID that is given has to be one: `null`, `""`, `0` and `false` no longer mean "none". `atomic` belongs on the batch or on a single command.
- Checked before the first change as well: every ID that a batch names exists, a node has the properties it is given (for a new node, where a live node of its kind showed it), only frames, components and sections get `children`, sizes are above 0, `index` comes with `parentId`, ranges are in order, no node is combined twice, and the options of reads.
- The `refs` of a failed batch name only what still exists.
- `"atomic": true` on a command: when it fails, the plugin takes back what ran with Figma's undo, compares the document with its state before, and answers `rolledBack: true`, or `rolledBack: false` with `leftovers`. Off by default, because a layer that someone is dragging at the moment of the rollback snaps back. An Undo by the person that takes a part of a running batch is named in `warnings`, also inside one operation; a batch without `atomic` does not notice it.
- A batch keeps to the page that was open when it started, or that it opened itself, also when the person changes pages while it runs.
- `component.variants` without `parentId` leaves the set where its components were. It used to pull them out onto the open page.
- Fixed: removing a layer that could not be finished also removed what the person had put into it meanwhile. It stays now, and `leftovers` names it.
- Fixed: a side named beside `padding` wins also when one of the two is a variable.
- Images travel as base64 `data`; `image.create` no longer takes `bytes`. In a command for `run`, `file` names a local PNG, JPEG, GIF or SVG, in `image.create`, `svg.create` and IMAGE paints. Any other content is refused and nothing is sent.
- `export` writes PNG, JPG, SVG or PDF by the file extension, with `--scale` or `--max`. `preview` saves a PNG of at most 1568 px. `image` and the `image.get` operation return the original of an image fill; bytes that are no PNG, JPEG or GIF are saved with `.bin` added to the name. `handoff` takes `--assets` and `--max-nodes`, and saves a preview of at most 1568 px, with a warning, when the full one is over the size limit. A relative path is printed as it was given.
- `colors` lists the colours of a node with their uses, variables, styles and how many uses are unbound, and says with `more` how many nodes it did not list. With `hex`, on the command line `--hex`, it lists every node of one colour, up to 500. `palette` gives the main colours of a PNG, JPEG, GIF or node and, with `--points`, the exact colour at a place.
- One image and all images of one answer may hold 5,000,000 bytes (1,500,000 per image before), and a whole answer 8,000,000; a command stops at the operation that crosses a limit. Only the latest answer over 1 MB stays available to `result`.
- New node kinds `POLYGON` and `STAR`, and new properties `vectorPaths`, `cornerSmoothing`, `arcData`, `pointCount`, `innerRadius`, `strokeMiterLimit`, `overflowDirection`, `counterAxisAlignContent`, `exportSettings` and, on components, `description`. `vectorPaths` is read only with `--fields`; `--raw` and `handoff` name the others when they are set.
- `component.instance` takes a component set, with `variant` to pick by property values. New: `instance.swap`, `instance.detach`, `component.property.update` and `component.property.delete`.
- `style.upsert`, `variable.upsert` and `collection.upsert` take an `id` and then change only what they are given, the name included. `variable.upsert` also takes `description`, `codeSyntax` and `values` per mode, and `variables` returns the first two when they are set.
- New: `style.delete`, `variable.delete` and `collection.delete`, each with `confirm: true`, and `page.update` for the name of a page.
- `collection.mode` adds or renames a mode. More than one mode needs a paid Figma plan; that part is tested only on the fake and **not verified on a paid plan**. On a free account Figma's refusal, "Limited to 1 modes only", is passed on as it is.
- `examples/smoke.json` runs each new kind, property and operation once, on a page of its own.
- Fixed: writing below a page that was not opened, applying a text style whose font was not loaded, and setting the width of a line.
- A property that Figma fails to read is named in the node's `warnings`.
- `node.update` warns when new `characters` take the styles from the parts of a text, as Figma does without a word.
- `palette` gives the faint shades that a JPEG leaves beside its shapes back to the flat colour.
- `palette` builds colour harmonies: with `harmony`, on the command line `--harmony [rule]`, six colours for each of monochromatic, analogous, complementary, split-complementary, triad and square, on an artist's wheel where red faces green. The base is the largest colour of the picture that is strong enough and not a pale background, or the one in `base`, `--base`, which needs no picture. The colours of a logo stay as they are, and new ones are as strong as the liveliest of them and never darker than a mid tone. The skill helper `paletteCommands` turns the answer into a component that switches between the harmonies.
- A font is asked of Figma once in a run of the plugin, not once for every text. With Figma's window covered by another window each of those questions took from a second to a minute, so a batch with 42 texts did not answer in half an hour.
- The agent skill lives in `skill/` and is at most 8 KB. `design-bridge install-skill --claude` or `--codex` links it into the agent's folder and replaces nothing.
- When the bridge stops while a command runs, the CLI says that the outcome is unknown. A waiting panel gives the right reason from the first moment and no longer calls an earlier run in the same document another document.
- English README, a short Serbian one, MIT licence, and tests on Windows, macOS and Linux with GitHub Actions.
- Tests compare the operations and defaults in the skill and the README with the plugin, and check every JSON example.
- A privacy scan runs with `npm test`.
- A test holds the sizes below their limits.
- The starter example and the React example are in English.
- The mark is a suspension bridge drawn in pixels, in the panel and as the tab icon of the React example. The wordmark of the starter is text only: as a vector the mark would add about 800 bytes to its request.
- `README.md` is short: what it is, what you need and how to begin. The details are in `docs/reference.md` and `docs/troubleshooting.md`, and `README.sr.md` translates the whole short page.

### 0.3 in live Figma

Seen on 2026-12-31 with a free account in Figma desktop on Windows:

- The plugin connects by itself, also after it restarts, and a command with the target of the earlier run is refused.
- The reads. `get` of the starter screen at depth 2 was 4,438 bytes, against 4,437 on the fake below.
- `colors` with `more` and `--hex`; `palette` of a node, a PNG and a JPEG, and `--points`.
- Every operation of `examples/smoke.json`, in 0.7 s. A vector lands where its path is, so the paths of one drawing line up without `x` and `y`.
- A failing atomic batch is taken back whole, and one Undo afterwards takes back only the batch before it. With 120 new nodes it took 7.9 s, against 7.5 s for the same batch succeeding; 480 texts took 20 s with and without `atomic`.
- A step of the person while an atomic batch runs stays, and so does the part of the batch before it: `rolledBack: false` with `leftovers`. Undo by the person while a batch runs takes what the batch has written so far together with their own last step; the batch then fails and says `rolledBack: false`.
- An unknown field is refused before anything changes; a set of variants stays in its section.
- An agent that had only the skill built a pricing card with a component, an instance and the document's variables, changed two texts and checked previews in 25 commands: 4.5 KB sent, 11.6 KB received, 100 seconds.
- `palette` with `harmony` and `base`: a logo as PNG and as JPEG, whose second colour stands unchanged in two of the sets, a node, a colour alone, a near-black navy as the base, a black and white logo (the warning), a base that is too pale (refused), and `--harmony` before the file together with `--count 1`.
- The batch of `paletteCommands`, 8 operations that make 90 nodes with 42 texts, under a page that was not open and with Figma's window covered by another: 0.6 s, and 0.7 s with `atomic`. The set has `Harmony` with the six rules and the instance is on the rule that was asked for. Before fonts were asked for once the same batch took 36 s, with `atomic` it had not answered after half an hour, and 20 frames without text took 0.2 s. The times above for texts are from before that change.
- `examples/starter.json` with its English texts, on a new page: 20 operations in 0.5 s, and the screen is 1040×705 as it was with the Serbian ones.
- The mark in the panel, in Figma's dark theme. The light theme was seen in a browser only.
- The service ending itself: the owner closed the panel, and the process ended with code 0 three minutes later and freed the port. The 10 minutes without any panel and the hour for an unanswered command were not waited for.
- A hidden window, in an earlier build: reads through the command line took 296 ms with it hidden and 312 ms with it shown (medians of 20 and 8), `palette` decoded a file in 299 ms, and after 90 quiet seconds reads took 313 ms. Figma showed a bar "Running Design Bridge" with a spinner meanwhile, which the owner read as loading that never ends; that is why the window is small and not hidden.
- The small window: placed from the middle of the canvas area it overlapped the toolbar by about 30 px, because Figma centres the toolbar in its whole window (toolbar from about 983 to 1568 px in a window of about 2557 px, with 338 px left of the canvas area and 240 px right of it). It grew 460 px upwards into the panel and returned to its place, driven by hand through a test operation. `figma.ui.reposition` takes canvas units, Figma did not keep a window moved to (9000, 9000) on the screen, and after a hot reload it did not bring the window back to where it had been dragged. Placed from the middle of the whole window, the owner saw it stand clear of the toolbar.
- The panel on a real outage: the service was stopped for 31 seconds, and the owner saw the small window open into the panel and shrink back to its place once the service ran again. The plugin reconnected by itself within 3 seconds of the start.
- The small window in a narrower Figma window: the owner made Figma's window narrower, ran the plugin again and reported that the window stands well there too. They later said it was a 2560 px monitor with the window brought down to about 1920 px. At that width, with 338 px left of the canvas area, the window still stands left of the toolbar (the corner is taken below about 1740 px), so the place in the lower left corner has not been seen.

**Not seen in live Figma:** the panel opening after a minute of one command, for a changed key and for another document; the small window with Figma's panels hidden and with a right panel wider than 240 px; its place in the lower left corner above the toolbar, which a Figma window narrower than about 1740 px takes when 338 px stand left of the canvas area (the owner works on 1920 px and wider); a click on `Harmony` in Figma's panel for a set that `paletteCommands` built (seen for one built by hand from the same commands); a logo on a pale field and one with two shades of a hue, which the tests cover; a drag held at the moment of a rollback with this plugin (with a test plugin it snapped back); the warning for new `characters` and the new wording of `TARGET_CHANGED` (the fake only); library styles; more than one variable mode; macOS and Linux, where only the tests run.

### 0.3 measured on the test fake

What the CLI prints for the same document, line end included, on the fake that is rebuilt from the live captures. `test/budget.test.mjs` enforces the limits.

| | 0.2.0 | Now | Limit |
| --- | ---: | ---: | ---: |
| Starter batch, request (24, now 20 operations) | 7,041 | 5,979 | 6,100 |
| Starter batch, answer | 21,542 | 1,287 | 1,723 |
| Starter batch, answer when it was taken back | | 119 | 400 |
| `get` of the screen, depth 2 (16 nodes) | 25,049 | 4,437 | 4,880 |
| `get` of the screen, per node | 1,566 | 277 | 305 |
| `tree` of the screen, per node (18 nodes, 1,138 bytes) | | 63 | 120 |
| `colors` of the screen (6 colours) | | 671 | 728 |
| `colors` of the screen for one colour, with all its nodes | | 207 | 228 |
| `palette` of a picture with 6 colours | | 197 | 216 |
| `palette --base`, all six harmonies | | 486 | 520 |
| `export` of a 49,081-byte picture, on the wire | 171,400 | 65,543 | 68,913 |

## 0.2.0

Local Figma plugin, loopback bridge and CLI. Starting point for the 0.3 work.

### Baseline 0.2.0

Measured on 2026-12-30 in a live Figma document with the 0.2.0 plugin: `examples/starter.json` as it was then (24 operations, now `test/fixtures/starter-batch-0.2.0.json`) run in an empty file, then reads of the screen it creates. Sizes are bytes of unindented JSON, whole answer. `test/fixtures/` keeps the batch answer whole and the `data` of the depth-5 `get` and of the `handoff`; the token budget test compares against them.

| Answer | Bytes |
| --- | ---: |
| Starter batch, request | 7,041 |
| Starter batch, answer | 21,542 |
| `get` of the screen, depth 2 (16 nodes) | 25,049 |
| `get` of the screen, depth 5 (18 nodes) | 28,069 |
| `handoff` of the screen (23 nodes) | 51,605 |
| `export` as PNG (the image itself is 49,081 bytes) | 171,400 |
| `document` | 5,458 |
| `styles` | 2,124 |
| `variables` | 1,652 |
| `fonts` (every installed style, 9,437 on the test machine) | 560,651 |
