# Command preparation recipes

Use `scripts/commands.mjs` as an import, not a program that sends commands. Helpers produce ordinary native bridge JSON. Supply real IDs from a fresh read; example IDs below are illustrative and must be replaced. No design palette, font or project component is built in. `<skill-dir>` in the imports below stands for this skill's folder as an absolute path.

## Small patches

For one or two edits, plain JSON is already the shortest route. For repeated edits:

```js
import { update, writeBatch } from 'file:///<skill-dir>/scripts/commands.mjs';

const inspectedIds = ['1:10', '1:11']; // Replace from current document read.
writeBatch('output/change-01.json', inspectedIds.map(id => update(id, { itemSpacing: 16 })));
```

Only patch requested fields. Reordering requires native `parentId` and `index` alongside `props`; use the raw operation or spread `update(...)` and add those fields. Do not rebuild the whole subtree for a spacing change.

## Repeated components

An existing component is usually much shorter and safer than a new tree:

```js
import { instance, writeBatch } from 'file:///<skill-dir>/scripts/commands.mjs';

// All IDs and exact property keys below come from the current inspection.
const componentId = '1:20', parentId = '1:30', titleKey = 'Title#1:21';
const items = ['Lieferung', 'Zahlung', 'Kontakt'];
writeBatch('output/instances-01.json', items.map((title, i) =>
  instance(componentId, `item${i}`, parentId, { [titleKey]: title }, { name: `Help / ${title}` })
));
```

`instance(componentId, ref, parentId, componentProperties, props)` expects a master COMPONENT, not its variant set. For existing instances, use `instance.properties` and the actual keys. Newly added `component.property` keys must be read from the result before connecting text/visibility in the next batch. `$ref` cannot stand for a property key.

## New native layout

```js
import { create, frame, text, paint, instance, writeBatch } from 'file:///<skill-dir>/scripts/commands.mjs';

// Substitute IDs/values inspected in this document, never from another file.
const bodyStyle = 'S:example,', ink = paint('#17211B', 'VariableID:1:2');
const buttonId = '1:20', labelKey = 'Label#1:21';
const card = frame('card', {
  name: 'Contact / Card', width: 360, x: 1600, y: 0, itemSpacing: 16,
  paddingLeft: 24, paddingRight: 24, paddingTop: 24, paddingBottom: 24
}, [
  text('title', 'Kontakt', { width: 312, textStyleId: bodyStyle, fills: ink }),
  text('body', 'Wie können wir dir helfen?', { width: 312, textStyleId: bodyStyle, fills: ink })
]);
writeBatch('output/card-01.json', [
  create(card),
  instance(buttonId, 'action', '$card', { [labelKey]: 'Nachricht senden' })
]);
```

- `frame(ref, props, children)` defaults to vertical Auto Layout, fixed width/hug height, empty fills, no clipping. Set `width`. Horizontal layout also defaults to fixed width/hug height. All explicit props win; fixed-height controls need explicit sizing modes. After placement, use stretch/fill where appropriate and inspect actual sizes.
- `text(ref, characters, props)` defaults to height auto-resize. Supply width, a text style and fills, or verified font properties. It does not choose typography or colors. For hug-width labels use `textAutoResize: 'WIDTH_AND_HEIGHT'`.
- `node(kind, ref, props, children)` is available for RECTANGLE, COMPONENT and other native creation kinds. To make a master from a prepared frame spec, set its `kind` to `COMPONENT` before `create`.
- Nested `children` are **creation specs**, not operations. Instances, SVGs and image imports are separate commands after their parent exists; refer to the parent with `$ref` in the same batch.
- `paint(hex, realVariableId)` emits an editable solid fill with its variable binding in the first pass. Omit the ID only for an intentionally unbound color. New `$variable` refs require a later `variable.bind` operation in the same batch; embedded paint aliases do not resolve `$refs`.
- `writeBatch(path, commands)` writes compact UTF-8 JSON, checks the batch count/body size and refuses to overwrite existing files. It does not validate all Figma properties, node budgets or reference dependencies and never sends anything. Split large batches deliberately; do not auto-split refs across batches.

## Inspect and send

For relevant nodes known from the initial document read, prepare a read-only batch:

```js
writeBatch('output/inspect-01.json', [
  { op: 'get', nodeId: '1:20', depth: 2 },
  { op: 'styles' },
  { op: 'variables' }
]);
```

Run the generator locally, then send its file through the existing CLI. Capture JSON output with Node `execFileSync` or `execFile` when another script needs it; no shell interpolation and no new HTTP transport. Preserve stdout on a nonzero exit because it can contain partial results and recovery IDs. Stop on failure; do not retry automatically.

```powershell
node output/prepare.mjs
design-bridge run output/change-01.json --target ab12cd   # target from design-bridge status
```

Keep the current result envelope: single operations return `data`, batches return a `data` array, partial failures return `completed`; each can include `refs`. Do not assume old historical wrapper shapes such as `result.data` apply to a fresh CLI response.

Scripts kept from earlier tasks are examples of design intent, not templates to replay. They contain stale IDs, old colors/crops and staged side effects. Use their relevant geometry only after inspecting the current target. Reuse current native components first.

## Partial text styling

`text.range` is plain JSON; character offsets come from the current `characters` read. Combine with `node.update` on the same node in one batch when the copy changes too (update first, then range).

```json
{"op":"batch","commands":[
  {"op":"node.update","nodeId":"1:40","props":{"characters":"Save 20% today"}},
  {"op":"text.range","nodeId":"1:40","ranges":[
    {"start":5,"end":8,"fontName":{"family":"Inter","style":"Bold"},"fills":[{"type":"SOLID","color":"#C2410C"}]}
  ]}
]}
```

Whole-node props (`fontName`, `fills`) overwrite every range; send them before `text.range`, never after. A following `get` reports mixed fields as `MIXED` plus `textSegments`.

## Masks, groups and vector combination

- Mask: create the mask shape first in the target parent, set `isMask: true`, then place masked siblings above it (`node.update` with `parentId` and a higher `index`).
- Icons: create paths with `svg.create` or shapes, then `node.boolean` (`UNION` etc.) or `node.flatten`. Sources are consumed; refer to the result by its `ref`.
- `node.group` is for loose composition only. For layout use FRAME with Auto Layout; groups have no padding or gap.

