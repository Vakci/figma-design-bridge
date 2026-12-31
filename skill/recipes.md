# Recipes for larger edits

IDs below are examples: use the ones from a fresh read of this document. `<skill-dir>` is this skill's folder as an absolute path.

## Repeated edits and components

For repeated content let a script print the batch. An instance of an existing component is shorter and safer than a new tree:

```js
const titleKey = 'Title#1:21'; // exact property key from the inspected component
const commands = ['Lieferung', 'Zahlung', 'Kontakt'].map((title, i) => ({
  op: 'component.instance', componentId: '1:20', parentId: '1:30', ref: `item${i}`,
  componentProperties: { [titleKey]: title }, props: { name: `Help / ${title}` }
}));
console.log(JSON.stringify({ op: 'batch', commands }));
```

```sh
node items.mjs | design-bridge run - --target ab12cd
```

- Windows PowerShell 5 turns non-ASCII text in a pipe into `?`. There, write the batch to a file with `writeFileSync` and run the file.
- `componentId` is a master COMPONENT, or its variant set with `variant: {"Size":"Large"}`. For existing instances use `instance.properties`.
- `component.property` returns the new key as `propertyName`; read it before connecting text or visibility in the next batch. `$ref` cannot stand for a property key.
- Patch only the requested fields. Reordering takes `parentId` and `index` beside `props`. Do not rebuild a subtree for a spacing change.

## New native layout

`frame` and `text` fill in the sizing props that new layouts otherwise get wrong:

```js
import { frame, text } from 'file:///<skill-dir>/scripts/commands.mjs';

const copy = { width: 312, textStyleId: 'S:example,', fills: ['VariableID:1:2'] };
const card = frame('card', { name: 'Contact / Card', width: 360, x: 1600, y: 0, padding: 24, itemSpacing: { var: 'VariableID:1:3' } }, [
  text('title', 'Kontakt', copy),
  text('body', 'Wie können wir dir helfen?', copy)
]);
console.log(JSON.stringify({ op: 'batch', commands: [
  { op: 'node.create', ...card },
  { op: 'component.instance', componentId: '1:20', parentId: '$card', ref: 'action', componentProperties: { 'Label#1:21': 'Nachricht senden' } }
] }));
```

- `frame(ref, props, children)`: vertical Auto Layout, fixed width and hugged height (rows too), no fill, no clipping. Set `width`; a control of fixed height needs its sizing mode. After placement use stretch/fill where it fits and check actual sizes.
- `text(ref, characters, props)`: wraps at `width` and grows in height; for labels pass `textAutoResize: 'WIDTH_AND_HEIGHT'`. Supply a text style and fills.
- For a master component set the spec's `kind` to `COMPONENT`.
- `children` hold node specs, not operations. Instances and SVGs are separate commands after their parent, with `parentId: "$ref"`; a picture is an IMAGE fill of a RECTANGLE.
- Split large batches at a dependency boundary; `$ref` does not cross batches.

Exit code 1 with JSON on stdout is a batch that stopped: it holds `completed` and `refs`. Send it again only if it says `rolledBack: true`. Old task scripts hold stale IDs: reuse their geometry only after inspecting the target.

## A palette

`palette` with a base color gives six colors for each of six harmonies: monochromatic, analogous, complementary, split-complementary, triad, square. The base comes from:

- a picture: `palette logo.png --harmony`. The base is the largest color that is strong enough and not a pale background. The logo's other colors are never changed: one that fits a rule stands in its set, and all are in `colors`. Check `base`; if it is not the brand color, run again with the picture and `--base`. A logo with no color strong enough gives a warning: then ask for a color or a description;
- a color the user names: `palette --base 98D8C0`;
- a description, "warm pastel for a dog hotel": choose a base yourself and tell the user which and why, so that they can say "warmer". New colors are as strong as the base, so a pastel base gives a pastel palette. A pastel base is a soft but clear color such as `F4B98F`, not a near-white tint.

`paletteCommands` turns the answer into a component that switches between the harmonies. Save all six, then print the batch:

```sh
design-bridge palette logo.png --harmony --target ab12cd > palette.json
node palette.mjs > batch.json
design-bridge run batch.json --target ab12cd
```

```js
import { readFileSync } from 'node:fs';
import { paletteCommands } from 'file:///<skill-dir>/scripts/commands.mjs';

const { harmony } = JSON.parse(readFileSync('palette.json', 'utf8'));
const home = '0:1'; // the page the user is on, from `document`
console.log(JSON.stringify({ op: 'batch', atomic: true, commands: [
  { op: 'page.create', name: 'Palettes', ref: 'palettes' },
  ...paletteCommands(harmony, { name: 'Dog hotel', rule: 'triad', set: { parentId: '$palettes' }, instance: { parentId: home, x: 1200, y: 0 } }),
  { op: 'page.set', nodeId: home }
] }));
```

- Windows PowerShell 5 writes `>` as UTF-16, which neither reads: there use `| Out-File -Encoding ascii palette.json`.
- The component set belongs on a page of its own and only the instance where the user works. If `document` lists a page "Palettes", give its ID as `set.parentId`, with an `x` or `y` that is free there, and leave out `page.create` and `page.set`.
- `page.create` opens the new page, so the batch ends with `page.set` to the user's.
- Tell the user to select the instance and change `Harmony` in Figma's right panel. That recolors only the palette, not the design.
- Once the user has chosen, put those six colors into variables with `variable.upsert` and bind the fills of the design to them.

## Partial text styling

New `characters` give the whole text the style of its first character (the answer warns), and offsets come from the current `characters`. Change the copy first, then send the ranges:

```json
{"op":"batch","commands":[
  {"op":"node.update","nodeId":"1:40","props":{"characters":"Save 20% today"}},
  {"op":"text.range","nodeId":"1:40","ranges":[{"start":5,"end":8,"fontName":{"family":"Inter","style":"Bold"},"fills":["#C2410C"]}]}
]}
```

Whole-node `fontName` and `fills` overwrite every range, so send them before `text.range`.

## Masks, groups and vector combination

- Mask: create the mask shape first in the target parent, set `isMask: true`, then place the masked siblings above it (`node.update` with `parentId` and a higher `index`).
- Icons: create paths with `svg.create` or shapes, then `node.boolean` or `node.flatten`. Sources are consumed; refer to the result by its `ref`.
- `node.group` is for loose composition only; groups have no padding or gap. For layout use a FRAME with Auto Layout.
