// compact() must lose nothing: whatever it leaves out has to come back from DEFAULTS and the rules in skill/SKILL.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, fromRaw, loadPlugin } from './fake-figma.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const live = json('fixtures/starter-screen-raw.json'), handoff = json('fixtures/starter-handoff-0.2.0.json'), edge = json('fixtures/edge-nodes-raw.json');
const STYLES = new Map(handoff.styles.filter(style => style.type === 'TEXT').map(style => [style.id, style]));
const clone = value => JSON.parse(JSON.stringify(value)); // also moves values out of the vm realm
const plugin = loadPlugin(createFake());
const NODE_PROPS = clone(plugin.evaluate('[...NODE_PROPS]'));
const compact = (raw, fields, styles) => clone(plugin.evaluate('compact')(raw, fields, styles));
const all = node => [node, ...(node.children || []).flatMap(all)];
const named = name => all(edge).find(node => node.name === name);
const PADDINGS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'];
const PARTS = { cornerRadius: ['topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius'], strokeWeight: ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'] };

// --- the reader's side: a raw node from a compact one, with nothing but the defaults that skill/SKILL.md publishes ---
const SHOWN = 'ALWAYS SHOWN', PUBLISHED = {};
function publish() {
  const skill = readFileSync(new URL('../skill/SKILL.md', import.meta.url), 'utf8');
  const list = skill.match(/\nDefaults:\n\n((?:- .*\n)+)/)[1];
  const read = value => { try { return JSON.parse(value); } catch { return value === 'full ellipse' ? { startingAngle: 0, endingAngle: 6.2831854820251465, innerRadius: 0 } : value; } };
  const names = name => name === 'padding' ? PADDINGS : name.includes('*') ? NODE_PROPS.filter(key => new RegExp('^' + name.replace('*', '.*') + '$').test(key)) : name;
  for (const [, value, types, keys] of list.replace(/: on LINE/, ': `"ALWAYS SHOWN"` on LINE').replace(/on COMPONENT_SET/, '`"ALWAYS SHOWN"` on COMPONENT_SET').matchAll(/`([^`]+)`(?: on ([A-Z_, ]+))?: ([\w*, ]+)/g)) {
    for (const key of keys.trim().split(', ').flatMap(names)) for (const type of types ? types.split(', ') : ['*']) (PUBLISHED[key] ||= {})[type] = read(value);
  }
}
publish();
const defaultOf = (key, type) => { const entry = PUBLISHED[key] || {}; return entry[type in entry ? type : '*']; };
function rgba(hex) {
  const [r, g, b, a = 1] = hex.match(/[0-9A-F]{2}/g).map(part => parseInt(part, 16) / 255);
  return { r, g, b, a };
}
const alias = id => ({ color: { type: 'VARIABLE_ALIAS', id } });
function expandPaint(paint) {
  const base = { visible: true, opacity: 1, blendMode: 'NORMAL' };
  if (typeof paint === 'string') paint = { color: paint };
  if (!paint.type) {
    const { color, var: id, ...rest } = paint, { a, ...rgb } = rgba(color);
    return { type: 'SOLID', ...base, ...rest, opacity: a, color: rgb, boundVariables: id ? alias(id) : {} };
  }
  if (!paint.gradientStops) return { ...base, ...paint };
  return { ...base, ...paint, gradientStops: paint.gradientStops.map(stop => ({ position: stop.position, color: rgba(stop.color), boundVariables: stop.var ? alias(stop.var) : {} })) };
}
function expand(node) {
  const result = {};
  for (const key of NODE_PROPS) result[key] = key in node ? node[key] : defaultOf(key, node.type);
  const { padding } = node;
  if (padding !== undefined) {
    const [top, right, bottom = top, left = right] = Array.isArray(padding) ? padding : [padding, padding];
    [top, right, bottom, left].forEach((value, i) => { result[PADDINGS[i]] = value; });
  }
  for (const [whole, parts] of Object.entries(PARTS)) for (const part of parts) if (!(part in node)) result[part] = result[whole];
  for (const key of ['fills', 'strokes']) if (Array.isArray(result[key])) result[key] = result[key].map(expandPaint);
  return result;
}
/** Channels within 1/255, matrices and stops to six decimals, measures within 0.005. */
function close(actual, expected, path, tolerance = 0.005) {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', path);
    assert.ok(Math.abs(actual - expected) <= tolerance + 1e-9, `${path}: ${actual} instead of ${expected}`);
  } else if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', `${path}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
    for (const key of Object.keys(expected)) {
      const next = key === 'color' ? 1 / 255 : ['gradientTransform', 'imageTransform', 'position'].includes(key) ? 5e-7 : tolerance;
      close(actual[key], expected[key], `${path}.${key}`, key === 'opacity' && path.includes('fills') ? 1 / 255 : next);
    }
  } else assert.equal(actual, expected, path);
}
function complete(raw, short) {
  const back = expand(short);
  for (const key of NODE_PROPS) {
    if (key === 'strokesIncludedInLayout' && raw.layoutMode === 'NONE') { assert.ok(!(key in short), `${raw.name}.${key} means nothing without Auto Layout`); continue; }
    if (key in raw) close(back[key], raw[key], `${raw.name}.${key}`);
    else assert.ok(!(key in short), `${raw.name}.${key} was not in the raw snapshot`);
  }
  assert.equal((short.children || []).length, (raw.children || []).length, raw.name);
  (raw.children || []).forEach((child, i) => complete(child, short.children[i]));
}

for (const [name, raw] of [['live starter screen', live], ['hand-written edge cases', edge]]) {
  test(`completeness: DEFAULTS and the rules give back every NODE_PROPS value of the ${name}`, () => complete(raw, compact(raw)));
}

test('the skill publishes exactly the defaults the plugin leaves out', () => {
  const own = clone(plugin.evaluate(`Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) =>
    [key, value && typeof value === 'object' && '*' in value ? Object.fromEntries(Object.entries(value).map(([type, item]) => [type, item === undefined ? '${SHOWN}' : item])) : { '*': value }]))`));
  assert.deepEqual(PUBLISHED, own);
});

test('defaults are what Figma gives: live nodes hold them wherever the starter sets nothing', () => {
  const starter = JSON.stringify(json('fixtures/starter-batch-0.2.0.json')); // what built the live nodes
  // These follow from what the starter does set.
  const derived = ['layoutSizingHorizontal', 'layoutSizingVertical', ...PARTS.cornerRadius];
  for (const node of [live, ...handoff.components].flatMap(all)) for (const key of NODE_PROPS) {
    const normal = defaultOf(key, node.type);
    if (!(key in node) || normal === undefined || normal === SHOWN || derived.includes(key) || starter.includes(`"${key}"`)) continue;
    if (key === 'componentPropertyReferences' && node.type === 'TEXT' && node[key]) continue; // {} on a layer of a component
    assert.deepEqual(node[key], normal, `${node.name}.${key}`);
  }
});

test('completeness holds for a new node of every kind on the fake', async () => {
  for (const kind of clone(plugin.evaluate('Object.keys(FACTORIES)'))) {
    const { data: { id } } = await plugin.run({ op: 'node.create', kind });
    const raw = (await plugin.run({ op: 'get', nodeId: id, raw: true })).data;
    complete(raw, compact(raw));
  }
});

test('compact does not change its input', () => {
  const before = clone(edge);
  plugin.evaluate('compact')(edge);
  assert.deepEqual(edge, before);
});

test('id, type and name are always there; parentId only on the node that was read', () => {
  const short = compact(live);
  assert.equal(short.parentId, live.parentId);
  for (const node of all(short)) assert.ok(node.id && node.type && node.name);
  for (const node of all(short).slice(1)) assert.ok(!('parentId' in node));
});

test('hidden and blended fills stay objects and read back hidden and blended', () => {
  assert.deepEqual(compact(named('Hidden fill')).fills, [{ color: '#FF8000', visible: false }]);
  const { fills } = compact(named('Blended fills'));
  assert.deepEqual(fills, ['#FFFFFF', '#33669980', { color: '#17262266', var: 'VariableID:1:3', blendMode: 'MULTIPLY' }]);
  assert.equal(expandPaint(compact(named('Hidden fill')).fills[0]).visible, false);
  assert.equal(expandPaint(fills[2]).blendMode, 'MULTIPLY');
});

test('a value that differs from its default is kept, also without a visible effect', () => {
  const { strokeWeight, strokes } = compact(named('Hidden fill'));
  assert.equal(strokeWeight, 4); assert.equal(strokes, undefined);
  assert.deepEqual(compact(named('Line without a stroke')).strokes, [], 'a new line has a stroke, so its absence is said');
  // Too small to survive rounding, but still not the default.
  assert.equal(compact({ ...named('Mask'), rotation: 0.001 }).rotation, 0);
  assert.equal(compact({ ...named('Mask'), opacity: 0.999 }).opacity, 1);
});

test('solid paints: hex, hex with opacity, and an object with the variable when bound', () => {
  const fills = paint => compact({ ...named('Mask'), fills: [{ ...named('Mask').fills[0], ...paint }] }).fills;
  assert.deepEqual(fills({}), ['#D9D9D9']);
  assert.deepEqual(fills({ opacity: 0.25 }), ['#D9D9D940']);
  assert.deepEqual(fills({ opacity: 0 }), ['#D9D9D900']);
  assert.deepEqual(fills({ boundVariables: alias('VariableID:1:4') }), [{ color: '#D9D9D9', var: 'VariableID:1:4' }]);
  assert.deepEqual(compact(live).fills, [{ color: '#F4F2EC', var: 'VariableID:1:4' }]);
  assert.deepEqual(compact({ ...live, fills: [] }).fills, [], 'no fill is said, not left out');
});

test('a gradient and an image keep their matrices to six decimals, with hex stops', () => {
  assert.deepEqual(compact(named('Gradient and image')).fills, [
    { type: 'GRADIENT_LINEAR', opacity: 0.8, gradientTransform: [[0.707107, -0.707107, 0.5], [0.123457, 0.707107, -0.207107]],
      gradientStops: [{ position: 0.333333, color: '#FF0000' }, { position: 1, color: '#17262233', var: 'VariableID:1:3' }] },
    { type: 'IMAGE', scaleMode: 'CROP', imageHash: 'ab12cd34', imageTransform: [[0.654321, 0, 0.17284], [0, 1, 0]], filters: { exposure: 0.125, contrast: 0 } }
  ]);
});

test('padding folds to a number, a pair or four values, and disappears only at zero', () => {
  assert.equal(compact(named('Button')).padding, 12);
  assert.deepEqual(compact(named('Cut by depth')).padding, [8, 16]);
  assert.deepEqual(compact(edge).padding, [8, 16, 24, 32]);
  assert.deepEqual(compact(live).padding, [48, 56]);
  const header = live.children.find(node => node.name === 'Header');
  assert.equal(compact(header).padding, undefined);
  for (const node of all(compact(edge))) for (const key of PADDINGS) assert.ok(!(key in node));
});

test('mixed corners and strokes show the four parts; equal parts are left out', () => {
  const { cornerRadius, topLeftRadius, topRightRadius, bottomLeftRadius, bottomRightRadius, strokeWeight, strokeLeftWeight } = compact(named('Strokes'));
  assert.deepEqual([cornerRadius, topLeftRadius, topRightRadius, bottomLeftRadius, bottomRightRadius], ['MIXED', 0, 8, 8, 0]);
  assert.deepEqual([strokeWeight, strokeLeftWeight], ['MIXED', 0]);
  const cut = compact(named('Cut by depth'));
  assert.equal(cut.cornerRadius, 12); assert.ok(!('topLeftRadius' in cut));
});

test('mixed text says MIXED and keeps textSegments with what differs between them', async () => {
  const short = compact(named('Mixed text'));
  assert.equal(short.fontName, 'MIXED'); assert.equal(short.fills, 'MIXED'); assert.equal(short.fontSize, 16);
  assert.deepEqual(short.textSegments[1], { characters: '20%', start: 5, end: 8, fontName: { family: 'Inter', style: 'Bold' }, fills: ['#C2410C'] });
  assert.equal(short.textSegments.length, 3);
  // A mix that 0.2.0 reported without segments.
  const fake = createFake(), own = loadPlugin(fake);
  const { data: { id } } = await own.run({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hello world' } });
  await own.run({ op: 'text.range', nodeId: id, ranges: [{ start: 0, end: 5, textDecoration: 'UNDERLINE' }] });
  const { data } = await own.run({ op: 'get', nodeId: id });
  assert.equal(data.textDecoration, 'MIXED'); assert.deepEqual(data.textSegments.map(part => part.textDecoration), ['UNDERLINE', 'NONE']);
});

test('effects and grids keep their native form, so they can be written back', () => {
  const [shadow] = compact(named('Drop shadow')).effects;
  assert.deepEqual(shadow.offset, { x: 0, y: 8 }); assert.equal(shadow.color.a, 0.12); assert.equal(shadow.color.r, 0.090196);
  assert.equal(compact(edge).layoutGrids[0].count, 12);
});

/** A document with one text on a style; `change` edits its captured form, which is how a node differs from its style without losing the link. */
async function styledText(change = {}) {
  const style = { id: 'S:body,', type: 'TEXT', name: 'Body', description: '', fontName: { family: 'Inter', style: 'Medium', variationSettings: { slnt: 0, wght: 500 } }, fontSize: 16, lineHeight: { unit: 'PERCENT', value: 129.99999523162842 }, letterSpacing: { unit: 'PERCENT', value: 2 }, paragraphSpacing: 8, paragraphIndent: 0, textCase: 'UPPER', textDecoration: 'NONE' };
  const { id, type, name, description, ...font } = style, base = json('fixtures/fresh-nodes-raw.json').textWithCharacters;
  const fake = fromRaw({ ...base, ...font, textStyleId: id, ...change }, { handoff: { root: base, components: [], styles: [style] } }), own = loadPlugin(fake);
  const get = async command => clone((await own.run({ op: 'get', nodeId: base.id, ...command })).data);
  return { fake, own, get, style, font, id: base.id };
}
const FONT_PROPS = clone(plugin.evaluate('FONT_PROPS')), fontOf = node => Object.fromEntries(FONT_PROPS.filter(key => key in node).map(key => [key, node[key]]));

test('a text that follows its style leaves out the font properties; raw and fields still give them', async () => {
  const { own, get, style, font, id } = await styledText(), short = await get();
  assert.deepEqual(fontOf(short), {}); assert.equal(short.textStyleId, style.id); assert.equal(short.characters, 'Sample');
  assert.deepEqual(fontOf(await get({ raw: true })), font);
  assert.deepEqual(await get({ fields: ['fontSize', 'textCase'] }), { id, type: 'TEXT', name: short.name, fontSize: 16, textCase: 'UPPER' });
  assert.deepEqual(clone((await own.run({ op: 'node.update', nodeId: id, props: { x: 0 }, return: 'node' })).data), short);
});

test('a text shows what differs from its style, also when that is a default', async () => {
  assert.deepEqual(fontOf(await (await styledText({ fontSize: 20 })).get()), { fontSize: 20 });
  assert.deepEqual(fontOf(await (await styledText({ textCase: 'ORIGINAL', letterSpacing: { unit: 'PERCENT', value: 0 } })).get()), { letterSpacing: { unit: 'PERCENT', value: 0 }, textCase: 'ORIGINAL' });
});

test('a text without a style, with several or with one that cannot be read shows its font properties as before', async () => {
  const usual = { fontName: { family: 'Inter', style: 'Medium', variationSettings: { slnt: 0, wght: 500 } }, fontSize: 16, lineHeight: { unit: 'PERCENT', value: 130 }, letterSpacing: { unit: 'PERCENT', value: 2 }, paragraphSpacing: 8, textCase: 'UPPER' };
  assert.deepEqual(fontOf(await (await styledText({ textStyleId: '' })).get()), usual);
  assert.deepEqual(fontOf(await (await styledText({ textStyleId: 'S:gone,' })).get()), usual);
  assert.deepEqual(fontOf(compact({ ...named('Mixed text'), textStyleId: 'MIXED' }, undefined, STYLES)), fontOf(compact(named('Mixed text'))));
  const { fake, get } = await styledText();
  Object.defineProperty(await fake.figma.getStyleByIdAsync('S:body,'), 'fontSize', { get() { throw new Error('broken'); } });
  assert.deepEqual(fontOf(await get()), usual);
});

test('a style is looked up once per command, and a batch that changes it reads the new values', async () => {
  const { fake: { figma }, own, id, style } = await styledText(), original = figma.getStyleByIdAsync; let looked = 0;
  Object.defineProperty(figma, 'getStyleByIdAsync', { configurable: true, value: value => { looked++; return original(value); } });
  const get = { op: 'get', nodeId: id }, page = { op: 'get', nodeId: figma.currentPage.id };
  assert.equal((await own.run({ op: 'node.clone', nodeId: id })).ok, true); looked = 0;
  const { data } = await own.run({ op: 'batch', commands: [page, get] });
  assert.equal(data[0].children.length, 2); assert.ok(data[0].children.every(text => !('fontSize' in text))); assert.equal(looked, 1);
  const { ok, error, data: [before, , after] } = await own.run({ op: 'batch', commands: [get, { op: 'style.upsert', kind: 'TEXT', id: style.id, props: { fontSize: 40 } }, get] });
  assert.equal(ok, true, error); assert.ok(!('fontSize' in before)); assert.equal(after.fontSize, 16, 'the fake does not pass the change on to the text');
});

test('empty variationSettings are left out of fontName', () => {
  const font = { family: 'Inter', style: 'Regular' }, text = json('fixtures/fresh-nodes-raw.json').text;
  assert.deepEqual(compact({ ...text, fontName: { ...font, variationSettings: {} } }).fontName, font);
  assert.deepEqual(compact(text).fontName, text.fontName, 'axes that are set stay');
});

test('strokesIncludedInLayout shows only on Auto Layout, and strokeAlign CENTER not on LINE and VECTOR', () => {
  const { frame, component, instance, autoLayout, line, vector, rectangle } = json('fixtures/fresh-nodes-raw.json');
  for (const node of [frame, component, instance]) for (const value of [true, false]) assert.ok(!('strokesIncludedInLayout' in compact({ ...node, strokesIncludedInLayout: value })), node.type);
  assert.equal(compact({ ...autoLayout, strokesIncludedInLayout: false }).strokesIncludedInLayout, false);
  assert.equal(compact(frame, ['strokesIncludedInLayout']).strokesIncludedInLayout, false);
  for (const node of [line, vector]) { assert.ok(!('strokeAlign' in compact(node)), node.type); assert.equal(compact({ ...node, strokeAlign: 'INSIDE' }).strokeAlign, 'INSIDE'); }
  assert.equal(compact({ ...rectangle, strokeAlign: 'CENTER' }).strokeAlign, 'CENTER');
});

test('the nodes captured live read back complete and without warnings', () => {
  for (const raw of Object.values(json('fixtures/fresh-nodes-raw.json'))) { const short = compact(raw); complete(raw, short); assert.ok(!('warnings' in short), raw.type); }
});

test('raw with fields gives the named properties of the raw node', async () => {
  const own = loadPlugin(fromRaw(live, { handoff })), get = async command => clone((await own.run({ op: 'get', nodeId: live.id, raw: true, ...command })).data), { id, type, name } = live;
  assert.deepEqual(await get({ depth: 0, fields: ['fills', 'opacity'] }), { id, type, name, fills: live.fills, opacity: 1, childCount: live.childCount, truncated: true });
  const whole = await get({ depth: 5, fields: ['padding', 'component'] }), button = all(whole).find(node => node.id === '1:34');
  assert.deepEqual(PADDINGS.map(side => whole[side]), PADDINGS.map(side => live[side])); assert.equal(all(whole).length, all(live).length);
  assert.deepEqual(button.mainComponent, { id: '1:15', name: 'Style=Primary' }); assert.ok(!('truncated' in whole) && !('fills' in button));
  const { data: { id: box } } = await plugin.run({ op: 'node.create', kind: 'RECTANGLE' });
  assert.equal((await plugin.run({ op: 'get', nodeId: box, raw: true, fields: ['cornerSmoothing'] })).data.cornerSmoothing, 0, 'one that raw leaves out at its default is there when it is named');
  assert.match((await own.run({ op: 'get', nodeId: live.id, raw: true, fields: ['itemspacing'] })).error, /unknown property.*itemSpacing/);
});

test('a node cut by depth keeps childCount and truncated; a complete one does not need them', () => {
  const cut = compact(named('Cut by depth'));
  assert.equal(cut.childCount, 3); assert.equal(cut.truncated, true);
  const whole = compact(edge);
  assert.ok(!('childCount' in whole) && !('truncated' in whole));
  const picked = compact(named('Cut by depth'), ['width']);
  assert.equal(picked.childCount, 3); assert.equal(picked.truncated, true, 'a cut node never looks like a leaf');
});

test('boundVariables map fields to variable ids; paints and effects name their own', () => {
  assert.equal(compact(live).boundVariables, undefined);
  assert.deepEqual(compact(live.children.find(node => node.name === 'Your toolkit')).boundVariables, { topLeftRadius: 'VariableID:1:8' });
  assert.deepEqual(compact(named('Blended fills')).boundVariables, { opacity: 'VariableID:1:30' });
  assert.equal(compact(named('Drop shadow')).boundVariables, undefined);
  assert.deepEqual(compact(named('Mixed text')).boundVariables, { fontSize: 'VariableID:1:9' });
  assert.deepEqual(compact({ ...live, fills: 'MIXED' }).boundVariables, { fills: 'VariableID:1:4' }, 'a binding that the fills do not show stays');
  assert.deepEqual(compact(live, ['boundVariables']).boundVariables, { fills: 'VariableID:1:4' });
});

test('an instance shows its component and its property values', async () => {
  const short = compact(named('Button'));
  assert.deepEqual(short.component, { id: '9:90', name: 'Style=Primary' });
  assert.deepEqual(short.componentProperties, { 'Label#9:91': 'Send', 'Icon#9:92': false, Style: 'Primary' });
  assert.deepEqual(short.boundVariables, { componentProperties: { 'Label#9:91': 'VariableID:1:12' } });
  assert.ok(!('variantProperties' in short));
  const read = (await loadPlugin(fromRaw(live, { handoff })).run({ op: 'get', nodeId: live.id, depth: 2 })).data;
  const button = all(read).find(node => node.id === '1:34');
  assert.deepEqual(button.component, { id: '1:15', name: 'Style=Primary' });
  assert.deepEqual(button.componentProperties, { Style: 'Primary' });
});

test('a getter that failed still leaves its warning', () => {
  assert.deepEqual(compact({ ...named('Mask'), warnings: ['boundVariables: broken'] }).warnings, ['boundVariables: broken']);
});

test('fields returns exactly the named properties plus id, type and name, defaults included', async () => {
  const rectangle = named('Hidden fill');
  assert.deepEqual(compact(rectangle, ['opacity', 'strokeWeight', 'topLeftRadius']), { id: rectangle.id, type: 'RECTANGLE', name: rectangle.name, opacity: 1, strokeWeight: 4, topLeftRadius: 0 });
  assert.deepEqual(compact(live.children[0], ['padding', 'paddingLeft']).padding, 0);
  assert.equal(compact(live.children[0], ['paddingLeft']).paddingLeft, 0);
  assert.deepEqual(compact(rectangle, ['absoluteBoundingBox']).absoluteBoundingBox, rectangle.absoluteBoundingBox);
  const own = loadPlugin(fromRaw(live, { handoff })), run = command => own.run({ op: 'get', nodeId: live.id, depth: 1, ...command });
  const { data } = await run({ fields: ['itemSpacing'] });
  assert.deepEqual(data.children[0], { id: '1:21', type: 'FRAME', name: 'Header', itemSpacing: 0, childCount: 2, truncated: true });
  assert.match((await run({ fields: ['itemspacing'] })).error, /fields\[0\]: unknown property.*itemSpacing/);
  assert.equal((await run({ fields: 'width' })).ok, false); assert.equal((await run({ fields: [] })).ok, false);
});

test('get and selection return compact nodes; raw: true returns the 0.2.0 shape plus mainComponent', async () => {
  const fake = fromRaw(live, { handoff }), own = loadPlugin(fake);
  const raw = (await own.run({ op: 'get', nodeId: live.id, depth: 5, raw: true })).data;
  assert.deepEqual((await own.run({ op: 'get', nodeId: live.id, depth: 5 })).data, compact(raw, undefined, STYLES));
  for (const node of all(raw)) if (node.type === 'INSTANCE') { assert.ok(node.mainComponent.name); delete node.mainComponent; }
  assert.deepEqual(raw, live);
  fake.figma.currentPage.selection = [await fake.figma.getNodeByIdAsync('1:21')];
  const { data } = await own.run({ op: 'selection' });
  assert.deepEqual(data, [compact(live.children[0], undefined, STYLES)].map(node => ({ ...node, parentId: '1:20' })));
});

test('handoff keeps the 0.2.0 shape', async () => {
  const { data } = await loadPlugin(fromRaw(handoff.root, { handoff })).run({ op: 'handoff', nodeId: live.id }); // its root also carries the CSS
  assert.deepEqual({ ...data, capturedAt: null }, { ...handoff, capturedAt: null });
});

test('reading a page that was not loaded loads it first', async () => {
  const fake = createFake(), own = loadPlugin(fake), page = fake.figma.createPage();
  const { ok, error, data } = await own.run({ op: 'get', nodeId: page.id });
  assert.equal(ok, true, error); assert.equal(data.type, 'PAGE');
  const other = createFake();
  other.figma.createPage();
  const whole = await loadPlugin(other).run({ op: 'get', nodeId: other.figma.root.id });
  assert.equal(whole.ok, true, whole.error); assert.equal(whole.data.children.length, 2);
});
