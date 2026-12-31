# Design Bridge

[Srpski](README.sr.md)

Design Bridge lets your coding agent (Claude Code, Codex or another one that can run commands) read and edit the document you have open in Figma. A plugin in Figma, a small service on your computer and the `design-bridge` command pass its instructions on and create native layers, components, Auto Layout, styles and variables, so you can go on editing everything by hand. It needs no Figma API token, no paid Figma plan and no npm packages, and nothing leaves your computer except what your agent sends to its own model.

## Requirements

- The Figma desktop app and a free Figma account. A local plugin cannot be loaded in the browser.
- [Node.js](https://nodejs.org) 22 or newer, and Git.
- A coding agent that can run terminal commands. You can also type the commands yourself.

So far it has been used with live Figma on Windows only.

## Install

**1. Get the code.** Clone it into a folder inside your home folder and keep it there: Figma loads the plugin from this place, and the [connection key](#security) is stored in it.

```sh
git clone https://github.com/Vakci/figma-design-bridge.git
cd figma-design-bridge
npm link
```

`npm link` makes `design-bridge` available in every folder. If it is not allowed to, use `node <path to the clone>/cli.mjs` wherever this page says `design-bridge`.

**2. Start the bridge** in its own terminal and leave that open while you work. Do this before the next step: the first start creates the key file, and Figma refuses to run the plugin without it.

```sh
design-bridge start
```

**3. Import and run the plugin.** In the Figma desktop app open a new design file, choose **Plugins → Development → Import plugin from manifest…** and pick `manifest.json` in the clone. Then run **Plugins → Development → Design Bridge**. The panel says **Connected**, with nothing to paste. Leave it open while you work.

The import is needed once. From then on the easiest way to begin is to tell your agent, once it has [the skill](#install-the-skill), to start Design Bridge. It runs the service in the background, and you run the plugin in the file you want to work on. The other way is `design-bridge start` in a terminal.

The service stops by itself 3 minutes after you close the panel, or after 10 minutes if no panel ever connected, so nothing is left running. Only a command that Figma has not answered keeps it up.

## First command

In a second terminal, in the clone:

```sh
design-bridge status
```

```text
{"connected":true,"target":"ab12cd","document":"Untitled","page":{"id":"0:1","name":"Page 1"},"selection":[]}
```

`target` stands for this document and this run of the plugin. Every command that reads or changes the document has to carry it, so that nothing lands in a file you did not mean. Put your own code in place of `ab12cd` and build the sample screen in the new file:

```sh
design-bridge run examples/starter.json --target ab12cd
```

Figma now shows a screen with a button component in two variants, text styles and color variables. The answer lists the ID of everything it made under `refs`. Put the one called `screen` in place of `5:20` to save a picture of it:

```sh
design-bridge preview 5:20 look.png --target ab12cd
```

One Undo in Figma takes the whole screen back. Next, let your agent do this.

## Install the skill

The skill teaches your agent the commands and the rules for working in someone's document. One command links it into the agent's folder:

```sh
design-bridge install-skill --claude
design-bridge install-skill --codex
```

The first links `~/.claude/skills/design-bridge`, the second `~/.codex/skills/design-bridge`. It is a link to `skill/` in the clone, so `git pull` updates it too. If anything else is already at that path, the command says what it is and changes nothing. For another agent, point it to [skill/SKILL.md](skill/SKILL.md).

Start a new conversation in any project and ask for something:

> Use Design Bridge. Check which document is open, then design a pricing card with three plans in a new frame.

### Works well with

The skill covers the mechanics of Figma, not taste. Give your agent your project's design guidelines, or a skill for typography, color, layout or icons, and it will apply them through the bridge.

## Security

- **Only this computer.** The service listens on `127.0.0.1:3847` and, where the computer has it, `[::1]:3847`. It refuses to start when another program holds either. The plugin may connect to `http://localhost:3847` and nowhere else.
- **A key on every request.** Without it a request reads and changes nothing. The service also checks the `Host` and `Origin` headers, so that a web page in your browser cannot send commands.
- **The key lives long.** It is random, created at the first start, and stays the same until you change it. It is in `.bridge/session.json` and `.bridge/key.html` in the clone, outside Git, and is never printed. Whoever can read these files can read and change a document while the plugin is open in it.
- **That is why the clone belongs in your home folder.** On macOS and Linux the files are readable by your account only. On Windows they have the permissions of the folder they are in, and a folder such as `C:\work` is often readable by every account.
- **`design-bridge rotate` replaces the key,** whether the bridge is running or not. The old one stops working at once. Then run the plugin again. Do this if the key was copied anywhere, and once after upgrading from 0.2.0, which printed it.
- **Not covered: other programs in your own account,** which can read your files anyway.
- **Not covered: a computer shared by several accounts.** If another account takes port 3847 before your bridge starts, the plugin gives it the key. Do not use Design Bridge on such a computer.

A command can create, change and delete layers, styles and variables, but it cannot run code in Figma. Local files enter a document only when a command names them, and only PNG, JPEG, GIF and SVG are accepted. What your agent reads from a document goes to the model it uses, on that provider's terms.

## Limits

- One connected document and one command at a time. The plugin works on the page that is open when the command starts, unless the command names a node elsewhere or opens another page. If you change pages meanwhile, new layers still go to the first one.
- A batch holds up to 200 operations and 500 new nodes. A picture may have 5 MB, an SVG 1 MB, and a whole answer 8 MB.
- A free Figma account is enough. More than one variable mode needs a paid plan, and that part has not been tried on one.
- Not possible: prototype interactions, publishing a library, FigJam and Slides, or sending changes in code back to Figma.
- `palette` counts the pixels of a small copy of the picture. A JPEG with thin text gives several near-whites, text that covers under 1% of the picture is missing, and four or more small flat tones between two larger colors can be taken for a soft edge. For vector artwork use `colors`, which is exact. A harmony needs a color that is not too pale, too dark or too grey, in the picture or as `base`; a picture without one gives a warning.

### When a batch fails

A batch is checked before it runs, and a mistake found then changes nothing. If an operation fails later, what ran before it stays, unless the command says `"atomic": true`. Then the plugin takes the batch back with Figma's undo, compares everything it touched with the state before, and reports:

- `rolledBack: true`: the document is as it was, and the corrected batch can be sent again.
- `rolledBack: false`: something stayed. A click or an edit of yours while the batch ran splits it, and only the later part is taken back; `recovery` says so. `leftovers` lists what is known to have stayed. It can be empty, so look at the document.

It is off by default because of one case: a layer you are dragging at the very moment of the rollback snaps back to where it was. Redo after a rollback brings the failed batch back. After a batch that your own edit split, one Undo can seem to do nothing; press it again.

If you press Undo while a batch runs, a part of the batch can go with it. An `atomic` batch notices that: when it still succeeds, the answer says so in `warnings`. One case escapes it: an edit and an Undo of yours that both fall into one wait for Figma, such as while it applies a style. A batch without `atomic` does not notice your Undo at all and can answer `ok: true`.

A layer that could not be finished is removed again. If you put something of yours into it meanwhile, it stays, and `leftovers` names it.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Figma: "An error occurred while loading the plugin environment" | The key file does not exist yet. Run `design-bridge start` once or ask your agent to start Design Bridge, then run the plugin again. |
| Panel: "The service is not running. Retrying…" | Ask your agent to start Design Bridge, or run `design-bridge start`. The panel connects by itself. |
| Panel: "The connection key has changed" or "is missing" | If the service is not running, ask your agent to start Design Bridge or run `design-bridge start`. Then run the plugin again. Only a new run reads a new key. |
| Panel: "Another document is connected" or "Another run of this plugin is connected" | One panel holds the connection. Click **Use this document** to move it here, or close the other one. While a command is unfinished the button works only after its time limit of 60 seconds. |
| `TARGET_CHANGED` | Another document, or a new run of the plugin, is connected. Nothing was sent. Run `design-bridge status` and check the document. |
| `"connected":false` | The plugin is not open. Run it in Figma; `design-bridge status --wait` waits for it for 60 seconds. |
| `outcome: "unknown"`, or "The bridge stopped while the command ran" | The command may have run. Look at the document, or ask with `design-bridge result <request-id>`, before you repeat it. The bridge keeps the last 50 answers until it stops. |
| "Port 3847 is already used", "Version mismatch" | Another program or an older bridge holds the port. Stop it, then run `design-bridge start`. |
| "The answer would carry … bytes" | Read fewer nodes, or export at a lower `--scale` or `--max`. |

After `git pull`, stop the bridge with Ctrl+C, or ask the agent that started it to, then start it again and run the plugin again.

## Operation reference

You do not need this part to work with an agent; the skill has a shorter form of it. `design-bridge help` lists the commands. This is what `design-bridge run <file>` accepts: one operation, or a `batch` of them.

```json
{
  "op": "batch",
  "commands": [
    {
      "op": "node.create",
      "kind": "FRAME",
      "ref": "card",
      "props": { "name": "Profile card", "width": 360, "layoutMode": "VERTICAL", "padding": 24, "itemSpacing": 12, "cornerRadius": 16, "fills": ["#F4F2EC"] },
      "children": [
        { "kind": "TEXT", "ref": "title", "props": { "characters": "Hello, Figma!", "fontName": { "family": "Inter", "style": "Medium" }, "fontSize": 24, "width": 312, "textAutoResize": "HEIGHT" } }
      ]
    },
    { "op": "selection.set", "nodeIds": ["$card"] }
  ]
}
```

- A field that is not listed below is refused before anything runs. So is an ID that leads nowhere, when the command changes something.
- `ref` names a result. Later operations of the same batch use it as `$card` for an ID, a paint or a `var`, and the answer gives the real IDs in `refs`. Text that starts with `$` stays text, and native `boundVariables` need real IDs.
- `props` has the names and values of the Figma Plugin API; an unknown name is refused before anything runs. Fonts are loaded for you.
- A paint in `fills`, `strokes`, the `paints` of a style or a text range is `"#RRGGBB"`, `"#RRGGBBAA"`, a variable ID, `{"color": "#172622", "var": "VariableID:1:2"}`, or a native paint. A picture is `{"type": "IMAGE", "file": "hero.jpg", "scaleMode": "FILL"}`.
- `{"var": "VariableID:1:3"}` as the value of another property binds it.
- `padding` is a number, `[vertical, horizontal]` or `[top, right, bottom, left]`. It is the only name that is not Figma's own.
- `file` is a path relative to the command file. It works in `image.create`, `svg.create`, `palette` and image paints.
- `"atomic": true` beside `op` takes a failed batch back, as described [above](#when-a-batch-fails).

An operation that changes the document answers `{ "id": … }`, plus what is named below. With `"return": "node"` it answers with the node. The answer to a batch is `{ ok, data, refs }`, with one entry in `data` per operation; a failed one is `{ ok: false, error, failedIndex, field?, completed, refs, mayHaveChanges }`.

**Reading**

| Operation | Fields and result |
| --- | --- |
| `context` | Name of the document, page and selection; `design-bridge status` uses it. |
| `document` | Pages, selection and the first 200 nodes directly on the open page. |
| `selection` | The selected nodes with children to depth 2. |
| `tree` | `nodeId?` (the open page), `depth?` 0–20 (3), `maxNodes?` up to 2000 (300). One line of text per node. |
| `find` | One or more of `name`, `type`, `text`, `component`; `in?` a node, `0:0` for all pages; `limit?` up to 500 (50). |
| `get` | `nodeId`, `depth?` 0–5 (2), at most 500 descendants. Leaves out defaults, which the skill lists. `fields?` picks properties by name; `raw?: true` gives everything in Figma's own form. `vectorPaths` comes only when `fields` names it. |
| `colors` | `nodeId`, `maxNodes?` up to 5000. Each color with its uses, variables, styles and number of unbound uses, three of its `nodes` and, as `more`, how many others. With `hex?` that one color, with up to 500 nodes. |
| `palette` | `nodeId` or `file`; `count?` 1–16 (6); `points?` `[[x, y]]` in percent. Main colors of a picture, or of a node as it looks. `harmony?`: `true`, or one of `monochromatic`, `analogous`, `complementary`, `split-complementary`, `triad` and `square`, adds six colors for each of them, built on `base?`, a hex color, or else on the largest color of the picture that is strong enough and not a pale background. The picture's other colors are never changed, and one that fits a rule stands in its set. With `base` alone no picture is needed. |
| `styles`, `variables`, `fonts` | `query?`, a part of the name; `fonts` requires it and gives at most 100 families. |
| `export` | `nodeId`, `format?` PNG, JPG, SVG or PDF; for PNG and JPG `scale?` 0.1–4 or `max?`, the longer side in pixels, which only shrinks. Gives base64 `data`; `design-bridge export` and `preview` write a file. |
| `image.get` | `nodeId`, `index?` of the fill. The `hash` and the original picture as base64 `data`; `design-bridge image` writes a file. |
| `handoff` | `nodeId`, `maxNodes?` 1–2000 (500). Used by `design-bridge handoff`, see below. Fails rather than leave nodes out. |

**Nodes**

`parentId?`, `props?` and `ref?` work in every operation of this table that makes a node.

| Operation | Fields and result |
| --- | --- |
| `node.create` | `kind`: FRAME, RECTANGLE, ELLIPSE, TEXT, COMPONENT, LINE, VECTOR, SECTION, POLYGON or STAR; `children?`, a list of nodes with `kind`, `props`, `ref` and `children`. |
| `node.update` | `nodeId`, `props?`; `parentId?` moves the node, and `index?` beside it sets its place among the children. |
| `node.clone` | `nodeId`. |
| `node.delete` | `nodeId`, `confirm: true`. Not for pages. |
| `node.group` | `nodeIds`, `index?`. |
| `node.ungroup` | `nodeId` of a group, frame or boolean operation. Answers `{ id, childIds }`. A frame loses its Auto Layout. |
| `node.boolean` | `operation`: UNION, SUBTRACT, INTERSECT or EXCLUDE; two or more `nodeIds`, `index?`. Without `props.fills` the result is grey. |
| `node.flatten` | `nodeIds`, `index?`. Gives one VECTOR. |
| `image.create` | `file`, `scaleMode?` (FILL). A rectangle with an image fill; set its size in `props`. |
| `svg.create` | `file`, or the text in `svg`. |
| `text.range` | `nodeId` of a text; `ranges`: `{start, end}` with any of `fontName`, `fontSize`, `fills`, `textStyleId`, `fillStyleId`, `lineHeight`, `letterSpacing`, `textCase`, `textDecoration`, `hyperlink`. New `characters` from `node.update` give the whole text the style of its first character; the answer warns, and the ranges have to be sent again. |

**Components**

| Operation | Fields and result |
| --- | --- |
| `component.fromNode` | `nodeId`, `ref?`. Turns an existing node into a component. |
| `component.variants` | Two or more `componentIds` with names such as `State=Default` and `State=Hover`; `parentId?` (where the components are, or the open page if they are in different places), `props?`, `ref?`. |
| `component.instance` | `componentId` of a component, or of a set with `variant?` such as `{"Size": "Large"}`; `componentProperties?`, `parentId?`, `props?`, `ref?`. |
| `component.property` | `nodeId`, `name`, `type`, `defaultValue`. Answers with the full `propertyName`. |
| `component.property.update` | `nodeId`, `propertyName`, and `name?` or `defaultValue?`. Answers with `propertyName`, which changes with the name. |
| `component.property.delete` | `nodeId`, `propertyName`, `confirm: true`. |
| `instance.properties` | `nodeId`, `properties` by their full names. |
| `instance.swap` | `nodeId`, `componentId`, `variant?`. |
| `instance.detach` | `nodeId`, `ref?`. Use the ID in the answer from then on. Instances around a nested one are detached too. |

To let a component property control a layer, give the layer `props.componentPropertyReferences`, such as `{"characters": "Label#1:21"}` or `{"visible": "Icon#1:22"}`, and keep the entries that are there. `isExposedInstance: true` on an instance inside a component shows its properties on the outer instance.

**Styles, variables and pages**

An upsert works on the object with the same name, or makes it. With `id` it changes that object, the name included, and needs only what changes.

| Operation | Fields and result |
| --- | --- |
| `style.upsert` | `kind`: PAINT, TEXT, EFFECT or GRID; `name`, `props?`, `ref?`, `id?`. |
| `style.delete` | `styleId`, `confirm: true`. |
| `collection.upsert` | `name`, `modeName?` for its first mode, `ref?`, `id?`. |
| `collection.mode` | `collectionId`, `name`. Adds a mode; with `modeId?`, an ID or a name, renames that one. |
| `collection.delete` | `collectionId`, `confirm: true`. Its variables go with it. |
| `variable.upsert` | `collectionId`, `name`, `type`: COLOR, FLOAT, STRING or BOOLEAN; `value` with `modeId?`, or `values` by mode; `scopes?`, `description?`, `codeSyntax?`, `ref?`, `id?`. A value can be `{"alias": "VariableID:1:2"}`. |
| `variable.delete` | `variableId`, `confirm: true`. |
| `variable.bind` | `nodeId`, `field`, `variableId` (`null` removes it); for `fills` and `strokes` `index?` of the paint. |
| `page.create` | `name`, `ref?`. Opens the new page. |
| `page.update` | `nodeId`, `name`. |
| `page.set` | `nodeId`. Opens the page. |
| `selection.set` | `nodeIds`, `zoom?: false`. Answers `{ ids }`. |

### From design to code

```sh
design-bridge handoff 5:20 handoff-v1 --assets --target ab12cd
```

This writes a new folder with the whole frame and its components as `design.json`, a `preview.png`, the tokens as CSS and Tailwind v4 files, the original pictures and instructions. Your agent writes the React, Next.js or HTML from it, in the style of your project; the command itself does not generate an application. An existing folder is never overwritten, so export the next version into a new one. [examples/react-tailwind](examples/react-tailwind) is a screen made this way.

## License

[MIT](LICENSE). Changes and measured sizes are in [CHANGELOG.md](CHANGELOG.md); rules for working on the code are in [AGENTS.md](AGENTS.md).
