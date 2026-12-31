// What an agent writes: the forms a read returns, bindings at creation, and a malformed batch refused before it starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, fromRaw, loadPlugin } from './fake-figma.mjs';
import { frame, text } from '../skill/scripts/commands.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const live = json('fixtures/starter-screen-raw.json'), handoff = json('fixtures/starter-handoff-0.2.0.json'), edge = json('fixtures/edge-nodes-raw.json'), starter = json('../examples/starter.json');
const FIXTURES = [['live starter screen', live], ['hand-written edge cases', edge]];
const all = value => [value, ...(value.children || []).flatMap(all)];
const batch = (...commands) => ({ op: 'batch', commands });
/** `run` gives the whole result, `read` the data of a command that has to succeed. */
function open(fake = createFake()) {
  const { run, evaluate } = loadPlugin(fake);
  const read = async command => { const { ok, error, data } = await run(command); assert.equal(ok, true, `${command.op}: ${error}`); return data; };
  return { fake, figma: fake.figma, run, read, evaluate, raw: (nodeId, depth = 0) => read({ op: 'get', nodeId, depth, raw: true }) };
}
/** The ids of a colour, a number and a font family. */
async function tokens(read) {
  const { id: collectionId } = await read({ op: 'collection.upsert', name: 'Tokens' });
  const make = async (name, type, value) => (await read({ op: 'variable.upsert', collectionId, name, type, value })).id;
  return { ink: await make('ink', 'COLOR', '#172622'), gap: await make('gap', 'FLOAT', 24), family: await make('family', 'STRING', 'Inter') };
}
const alias = id => ({ type: 'VARIABLE_ALIAS', id });
const rgb = hex => Object.fromEntries(['r', 'g', 'b'].map((key, i) => [key, Math.fround(parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255)]));
/** Equal within what a compact read rounds: half a hex step for colours, six decimals for matrices and stops, two for measures. */
function close(actual, expected, path, tolerance = 0.005) {
  if (typeof expected === 'number') return assert.ok(Math.abs(actual - expected) <= tolerance + 1e-7, `${path}: ${actual} instead of ${expected}`);
  if (!expected || typeof expected !== 'object') return assert.equal(actual, expected, path);
  assert.ok(actual && typeof actual === 'object', `${path}: ${JSON.stringify(actual)}`);
  const keys = value => Object.keys(value).filter(key => key !== 'boundVariables' || Object.keys(value[key]).length).sort(); // none and {} say the same
  assert.deepEqual(keys(actual), keys(expected), path);
  for (const key of keys(expected)) close(actual[key], expected[key], `${path}.${key}`, key === 'color' || key === 'opacity' && expected.type === 'SOLID' ? 1 / 510 : ['gradientTransform', 'imageTransform', 'position'].includes(key) ? 5e-7 : tolerance);
}

// --- read and write are one language ---
for (const [name, raw] of FIXTURES) {
  test(`fills, strokes and padding read from the ${name} give a new node the same raw values`, async () => {
    const own = open(fromRaw(raw, { handoff })), short = all(await own.read({ op: 'get', nodeId: raw.id, depth: 5 }));
    let paints = 0;
    for (const source of all(raw)) {
      const { fills, strokes, padding, characters, textSegments } = short.find(item => item.id === source.id);
      const kind = source.type === 'INSTANCE' ? 'FRAME' : source.type, props = { strokes: strokes || [], ...(padding !== undefined && { padding }), ...(characters && { characters }), ...(fills !== 'MIXED' && { fills }) };
      const { id } = await own.read({ op: 'node.create', kind, props });
      if (fills === 'MIXED') await own.read({ op: 'text.range', nodeId: id, ranges: textSegments });
      const written = await own.raw(id);
      for (const key of ['fills', 'strokes', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) if (key in source) close(written[key], source[key], `${source.name}.${key}`);
      if (textSegments) { // Fonts by name: Figma adds the place on the axes of a variable font, which the hand-written edge cases do not have.
        const [now, then] = [written, source].map(item => item.textSegments.map(({ characters, fontName: { family, style }, fills }) => [characters, family, style, fills]));
        close(now, then, source.name);
      }
      paints += source.fills.length + source.strokes.length;
    }
    assert.ok(paints > 10);
  });

  test(`every writable property read from the ${name} goes back into the same node`, async () => {
    const own = open(fromRaw(raw, { handoff })), writable = new Set([...own.evaluate('[...NODE_PROPS]'), 'padding']);
    for (const source of all(raw)) {
      const short = await own.read({ op: 'get', nodeId: source.id, depth: 0 }), before = await own.raw(source.id);
      const props = Object.fromEntries(Object.entries(short).filter(([key, value]) => writable.has(key) && !(source.type === 'TEXT' && value === 'MIXED')));
      await own.read({ op: 'node.update', nodeId: source.id, props });
      const after = await own.raw(source.id);
      for (const key of [...writable, 'boundVariables']) if (key in before) close(after[key], before[key], `${source.name}.${key}`);
    }
  });
}

test('what styles returns gives the same raw styles, bound, hidden, blended and gradient paints included', async () => {
  const own = open(fromRaw(live, { handoff })), paints = all(edge).flatMap(item => Array.isArray(item.fills) ? item.fills : []);
  const source = await own.figma.createPaintStyle(); source.name = 'Edge'; source.paints = paints;
  const styles = async () => (await own.read({ op: 'handoff', nodeId: live.id })).styles, before = await styles();
  for (const { id: _id, type, name, ...props } of await own.read({ op: 'styles' })) await own.read({ op: 'style.upsert', kind: type, name: 'copy of ' + name, props });
  const after = await styles();
  assert.equal(after.length, 2 * before.length);
  for (const { id: _id, ...style } of before) { const { id: _copy, ...copy } = after.find(item => item.name === 'copy of ' + style.name); close(copy, { ...style, name: copy.name }, style.name); }
});

test('styles returns paints in the same form as get', async () => {
  const own = open(fromRaw(live, { handoff })), { ink } = await tokens(own.read);
  assert.deepEqual((await own.read({ op: 'styles', query: 'Bridge/Ink' }))[0].paints, ['#172622']);
  await own.read({ op: 'style.upsert', kind: 'PAINT', name: 'Bound', props: { paints: [{ color: '#17262266', var: ink }] } });
  assert.deepEqual((await own.read({ op: 'styles', query: 'Bound' }))[0].paints, [{ color: '#17262266', var: ink }]);
});

test('a text that follows a style keeps following it when its own reading is written back', async () => {
  const { read, raw } = open(), font = { family: 'Inter', style: 'Bold' };
  const { id: textStyleId } = await read({ op: 'style.upsert', kind: 'TEXT', name: 'Body', props: { fontName: font, fontSize: 16, lineHeight: { unit: 'PERCENT', value: 130.001 } } });
  const { id } = await read({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hello world', textStyleId } });
  const { fontName, fontSize, lineHeight, textStyleId: applied } = await read({ op: 'get', nodeId: id, fields: ['fontName', 'fontSize', 'lineHeight', 'textStyleId'] });
  assert.equal(applied, textStyleId); assert.equal(fontSize, 16);
  await read({ op: 'node.update', nodeId: id, props: { textStyleId, fontName, fontSize, lineHeight, name: 'Body' } });
  assert.equal((await raw(id)).textStyleId, textStyleId); assert.equal((await raw(id)).name, 'Body', 'the name of the style is not a name of the node');
  // An override still ends the link, as in Figma; '' is what a read shows for no style.
  await read({ op: 'node.update', nodeId: id, props: { textStyleId, fontSize: 20 } });
  assert.equal((await raw(id)).textStyleId, ''); assert.equal((await raw(id)).fontSize, 20);
  await read({ op: 'node.update', nodeId: id, props: { textStyleId: '' } });
  await read({ op: 'text.range', nodeId: id, ranges: [{ start: 0, end: 5, textStyleId }] });
  const { textSegments } = await read({ op: 'get', nodeId: id }), before = await raw(id);
  await read({ op: 'text.range', nodeId: id, ranges: textSegments });
  assert.deepEqual(await raw(id), before);
});

test('mixed corners are written with the four parts beside them, mixed text through text.range', async () => {
  const { read, run, raw } = open(), corners = { topLeftRadius: 4, topRightRadius: 8, bottomLeftRadius: 0, bottomRightRadius: 0 };
  const { id } = await read({ op: 'node.create', kind: 'RECTANGLE', props: { cornerRadius: 'MIXED', ...corners } });
  assert.equal((await raw(id)).cornerRadius, 'MIXED'); assert.equal((await raw(id)).topRightRadius, 8);
  assert.match((await run({ op: 'node.update', nodeId: id, props: { cornerRadius: 'MIXED' } })).error, /topLeftRadius/);
  assert.match((await run({ op: 'node.create', kind: 'TEXT', props: { fills: 'MIXED' } })).error, /text\.range/);
  await read({ op: 'node.create', kind: 'TEXT', props: { name: 'MIXED', characters: 'MIXED' } });
  const label = await read({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hello world' } });
  assert.match((await run({ op: 'text.range', nodeId: label.id, ranges: [{ start: 0, end: 5, characters: 'Howdy', fontSize: 20 }] })).error, /characters/, 'a range never replaces text');
});

test('a wrapping frame takes its row gap whatever the order of its properties', async () => {
  const { read, raw } = open(), own = open(fromRaw(live, { handoff }));
  const { id } = await read({ op: 'node.create', kind: 'FRAME', props: { counterAxisSpacing: 12, layoutWrap: 'WRAP', layoutMode: 'HORIZONTAL' } });
  assert.equal((await raw(id)).counterAxisSpacing, 12);
  // A frame that does not wrap reads 0 and refuses even that; written back it changes nothing.
  const { counterAxisSpacing } = await own.read({ op: 'get', nodeId: '1:21', depth: 0, fields: ['counterAxisSpacing'] });
  assert.equal(counterAxisSpacing, 0); await own.read({ op: 'node.update', nodeId: '1:21', props: { counterAxisSpacing } });
});

// --- paints ---
test('a paint can be a hex colour, a variable id, a $ref or an object with either, everywhere paints go', async () => {
  const { read, run, raw } = open(), { ink } = await tokens(read);
  const bound = { type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: rgb('#172622'), boundVariables: { color: alias(ink) } };
  const props = { fills: ['#FF0000', '#0000FF80', ink, { var: ink }, { color: '#00FF00', visible: false }], strokes: [{ var: ink, blendMode: 'MULTIPLY' }] };
  const { fills, strokes } = await raw((await read({ op: 'node.create', kind: 'FRAME', props })).id);
  assert.deepEqual(fills[0], { ...bound, color: { r: 1, g: 0, b: 0 }, boundVariables: {} }); assert.equal(fills[1].opacity, 128 / 255);
  assert.deepEqual(fills[2], bound); assert.deepEqual(fills[3], bound); assert.equal(fills[4].visible, false);
  assert.deepEqual(strokes, [{ ...bound, blendMode: 'MULTIPLY' }]);
  const result = await run(batch(
    { op: 'variable.upsert', collectionId: (await read({ op: 'variables' })).collections[0].id, name: 'accent', type: 'COLOR', value: '#C3EF72', ref: 'accent' },
    { op: 'style.upsert', kind: 'PAINT', name: 'Accent', ref: 'style', props: { paints: ['$accent'] } },
    { op: 'node.create', kind: 'TEXT', ref: 'text', props: { characters: 'Hello world', strokes: ['$accent'] } },
    { op: 'text.range', nodeId: '$text', ranges: [{ start: 0, end: 5, fills: ['$accent'] }, { start: 6, end: 11, fills: ['#FF0000'] }] }
  ));
  assert.equal(result.ok, true, result.error);
  const accent = { ...bound, color: rgb('#C3EF72'), boundVariables: { color: alias(result.refs.accent) } }, label = await raw(result.refs.text);
  assert.deepEqual(label.strokes, [accent]); assert.deepEqual(label.textSegments[0].fills, [accent]);
  assert.deepEqual((await read({ op: 'styles', query: 'Accent' }))[0].paints, [{ color: '#C3EF72', var: result.refs.accent }]);
});

test('{ color, var } with an eight-digit hex keeps its opacity after binding', async () => {
  const { read, raw } = open(), { ink } = await tokens(read);
  const { fills: [fill] } = await raw((await read({ op: 'node.create', kind: 'RECTANGLE', props: { fills: [{ color: '#17262266', var: ink }] } })).id);
  assert.equal(fill.opacity, 0.4); assert.deepEqual(fill.boundVariables, { color: alias(ink) });
});

test('gradient stops take hex colours and variables', async () => {
  const { read, raw } = open(), { ink } = await tokens(read);
  const fills = [{ type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [{ position: 0, color: '#FF000080' }, { position: 1, var: ink }] }];
  const [first, second] = (await raw((await read({ op: 'node.create', kind: 'RECTANGLE', props: { fills } })).id)).fills[0].gradientStops;
  assert.deepEqual(first.color, { r: 1, g: 0, b: 0, a: Math.fround(128 / 255) }); assert.deepEqual(second.boundVariables, { color: alias(ink) });
});

// --- { var } on a field ---
test('{ var } binds a field when the node is made, padding and fonts included', async () => {
  const { read, run, raw } = open(), { gap, family } = await tokens(read);
  const { itemSpacing, paddingTop, paddingLeft, width, boundVariables } = await raw((await read({ op: 'node.create', kind: 'FRAME', props: { itemSpacing: { var: gap }, width: { var: gap }, layoutMode: 'VERTICAL', padding: [8, { var: gap }] } })).id);
  assert.deepEqual([itemSpacing, paddingTop, paddingLeft, width], [24, 8, 24, 24]);
  assert.deepEqual(boundVariables, { itemSpacing: alias(gap), width: alias(gap), paddingRight: alias(gap), paddingLeft: alias(gap) });
  const label = await raw((await read({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hi', fontSize: { var: gap }, fontFamily: { var: family } } })).id);
  assert.equal(label.fontSize, 24); assert.deepEqual(label.boundVariables, { fontSize: [alias(gap)], fontFamily: [alias(family)] });
  const { id } = await read({ op: 'style.upsert', kind: 'TEXT', name: 'Body', props: { fontSize: { var: gap } } });
  assert.equal((await read({ op: 'styles' })).find(style => style.id === id).fontSize, 24);
  const refused = await run({ op: 'node.create', kind: 'FRAME', props: { name: { var: gap } } });
  assert.match(refused.error, /^name: .*cannot be bound/); assert.equal(refused.mayHaveChanges, true, 'only Figma can tell');
  assert.match((await run({ op: 'node.create', kind: 'FRAME', props: { itemSpacing: { var: 'VariableID:9:9' } } })).error, /Variable not found: VariableID:9:9/);
});

test('padding takes a number, a pair or four values, and a named side wins', async () => {
  const { read, run, raw } = open();
  const sides = async props => { const { paddingTop, paddingRight, paddingBottom, paddingLeft } = await raw((await read({ op: 'node.create', kind: 'FRAME', props })).id); return [paddingTop, paddingRight, paddingBottom, paddingLeft]; };
  assert.deepEqual(await sides({ padding: 12 }), [12, 12, 12, 12]); assert.deepEqual(await sides({ padding: [8, 16] }), [8, 16, 8, 16]);
  assert.deepEqual(await sides({ padding: [1, 2, 3, 4] }), [1, 2, 3, 4]); assert.deepEqual(await sides({ paddingTop: 0, padding: 12 }), [0, 12, 12, 12]);
  for (const padding of [[1], [1, 2, 3], '12', { top: 1 }, null, [1, '2']]) assert.match((await run({ op: 'node.create', kind: 'FRAME', props: { padding } })).error, /props\.padding.*\[top, right, bottom, left\]/);
});

test('a named side wins over padding, whichever of the two is a variable', async () => {
  const { read, raw } = open(), { gap } = await tokens(read), small = (await read({ op: 'variable.upsert', collectionId: (await read({ op: 'variables' })).collections[0].id, name: 'small', type: 'FLOAT', value: 4 })).id;
  for (const [padding, paddingTop, top, bound] of [[{ var: gap }, 0, 0], [12, { var: gap }, 24, gap], [{ var: gap }, { var: small }, 4, small], [12, 0, 0], [[{ var: gap }, 8], 5, 5]]) for (const props of [{ padding, paddingTop }, { paddingTop, padding }]) {
    const node = await raw((await read({ op: 'node.create', kind: 'FRAME', props })).id), label = JSON.stringify(props);
    assert.equal(node.paddingTop, top, label); assert.deepEqual(node.boundVariables.paddingTop, bound && alias(bound), label);
    const rest = [].concat(padding)[0]; assert.equal(node.paddingBottom, isNaN(rest) ? 24 : rest, label); assert.deepEqual(node.boundVariables.paddingBottom, isNaN(rest) ? alias(gap) : undefined, label);
  }
});

// --- three faults of 0.2.0 ---
test('a write below a page that was not loaded loads it first', async () => {
  const part = (figma, name) => { const component = figma.createComponent(); component.name = name; return component.id; }, box = figma => figma.createRectangle().id;
  for (const make of [
    () => ({ op: 'node.create', kind: 'FRAME' }), () => ({ op: 'svg.create', svg: '<svg></svg>' }), figma => ({ op: 'node.clone', nodeId: box(figma) }), figma => ({ op: 'node.update', nodeId: box(figma), index: 0 }),
    figma => ({ op: 'component.instance', componentId: part(figma, 'A') }), figma => ({ op: 'component.variants', componentIds: [part(figma, 'A=1'), part(figma, 'A=2')] }), figma => ({ op: 'node.group', nodeIds: [box(figma)] })
  ]) {
    const { figma, read, raw } = open(), parentId = figma.createPage().id, command = make(figma); // a fresh page that nothing has loaded
    const { id } = await read({ ...command, parentId });
    assert.equal((await raw(id)).parentId, parentId, command.op);
  }
});

test('grouping and ungrouping on a page that was not loaded', async () => {
  const elsewhere = () => open(fromRaw(live, { handoff: { ...handoff, components: handoff.components.map(source => ({ ...source, parentId: '0:2' })) } }));
  assert.ok((await elsewhere().read({ op: 'node.group', nodeIds: ['1:19'] })).id);
  const own = elsewhere(); // a group on the second page, then a session that has not opened that page
  const { id } = await own.read({ op: 'node.group', nodeIds: ['1:19'] }), group = await own.raw(id, 5);
  const fresh = open(fromRaw(live, { handoff: { ...handoff, components: [group] } }));
  assert.deepEqual((await fresh.read({ op: 'node.ungroup', nodeId: id })).childIds, ['1:19']);
});

test('the font of a text style is loaded before the style is applied', async () => {
  const bold = { family: 'Inter', style: 'Bold' };
  const styled = () => { // a style from an earlier session, whose font nothing has loaded
    const own = open(fromRaw({ ...live, children: [], childCount: 0 }, { handoff: { ...handoff, components: [], styles: [{ ...handoff.styles[3], id: 'S:1,', fontName: bold }] } }));
    return own;
  };
  const { read, raw } = styled(), { id } = await read({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hello', textStyleId: 'S:1,' } });
  assert.equal((await raw(id)).textStyleId, 'S:1,'); assert.deepEqual((await raw(id)).fontName, bold);
  const other = styled(), label = (await other.read({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hello' } })).id;
  await other.read({ op: 'text.range', nodeId: label, ranges: [{ start: 0, end: 5, textStyleId: 'S:1,' }] });
  assert.equal((await other.raw(label)).textStyleId, 'S:1,');
});

test('a line takes a width, with or without its height 0; other nodes still need a height', async () => {
  const { read, run, raw } = open();
  for (const props of [{ width: 200 }, { width: 200, height: 0 }]) { const { width, height } = await raw((await read({ op: 'node.create', kind: 'LINE', props })).id); assert.deepEqual([width, height], [200, 0]); }
  assert.match((await run({ op: 'node.create', kind: 'RECTANGLE', props: { height: 0 } })).error, /props\.height: found 0; needs a number above 0/);
});

test('a command that ends in an error outside its operations is answered, once and for all', async () => {
  const { fake, run } = open(), { figma } = fake, { commitUndo } = figma; let calls = 0;
  figma.commitUndo = () => { if (++calls === 2) throw new Error('commitUndo is out of order'); commitUndo(); }; // The one after the operation.
  const failed = { ok: false, error: 'commitUndo is out of order', mayHaveChanges: true, recovery: 'The plugin stopped outside an operation. Inspect the document before repeating it.' };
  for (let i = 0; i < 2; i++) assert.deepEqual(JSON.parse(JSON.stringify(await run({ op: 'node.create', kind: 'FRAME' }, 'same'))), failed);
  assert.equal(figma.currentPage.children.length, 1, 'the second time it only answers');
  assert.equal((await run({ op: 'node.create', kind: 'FRAME' })).ok, true, 'and the plugin is not busy');
});

// --- validation ---
const box = (ref, more) => ({ op: 'node.create', kind: 'FRAME', ref, ...more });
/** Runs a batch that has to be refused before anything happens and gives its answer. */
async function refused(commands) {
  const fake = createFake(), { figma } = fake; let undo = 0;
  figma.commitUndo = () => { undo++; };
  const { run } = loadPlugin(fake), result = await run(batch(...commands));
  assert.deepEqual(Object.keys(result).sort(), ['error', 'failedIndex', 'field', 'mayHaveChanges', 'ok'], JSON.stringify(result));
  assert.equal(result.ok, false); assert.equal(result.mayHaveChanges, false); assert.equal(undo, 0, 'no undo step');
  assert.equal(figma.currentPage.children.length, 0); assert.equal((await figma.variables.getLocalVariableCollectionsAsync()).length, 0);
  assert.ok(Buffer.byteLength(result.error) <= 200, `${Buffer.byteLength(result.error)} bytes: ${result.error}`);
  assert.ok(result.error.startsWith(`Operation ${result.failedIndex}`) && result.error.includes(result.field), result.error);
  return result;
}
const before = [box('a'), { op: 'collection.upsert', name: 'Tokens', ref: 'tokens' }];

test('a malformed operation fails at its index and field, and nothing runs', async () => {
  const long = 'x'.repeat(500);
  for (const [command, field, message] of [
    [{ op: 'node.updaet', nodeId: '1:1' }, 'op', /node\.update/], [{ op: long }, 'op', /found "xxx/], [{ op: 'constructor' }, 'op', /found/], [{}, 'op', /missing/], [{ op: 'batch', commands: [] }, 'op', /nested/i],
    [box('b', { props: { itemSpacng: 8 } }), 'props.itemSpacng', /itemSpacing/], [box('b', { props: { radius: 8 } }), 'props.radius', /cornerRadius/], [box('b', { props: { [long]: 8 } }), 'props.' + 'x'.repeat(40) + '…', /.*/],
    [box('b', { props: 'x' }), 'props', /object/], [box('b', { props: { boundVariables: { itemSpacing: 'VariableID:1:1' } } }), 'props.boundVariables', /"var"/],
    [box('b', { children: [{ kind: 'FRAME' }, { kind: 'TEXT', props: { colour: 1 } }] }), 'children[1].props.colour', /get shows/], [box('b', { children: {} }), 'children', /array/], [box('b', { children: ['x'] }), 'children[0]', /object/],
    [box('b', { kind: 'frame' }), 'kind', /FRAME/], [{ op: 'node.create' }, 'kind', /missing/], [box('b', { return: 'raw' }), 'return', /return can only be "node"/],
    [{ op: 'node.update', props: {} }, 'nodeId', /missing/], [{ op: 'node.update', nodeId: 7 }, 'nodeId', /found 7/], [{ op: 'node.delete', nodeId: '1:1' }, 'confirm', /true/],
    [{ op: 'style.upsert', kind: 'PAINT', name: 'x', props: { fills: [] } }, 'props.fills', /paints/], [{ op: 'style.upsert', kind: 'COLOR', name: 'x' }, 'kind', /PAINT/], [{ op: 'style.upsert', kind: 'TEXT' }, 'name', /missing/],
    [{ op: 'variable.upsert', collectionId: '$tokens', name: 'x', type: 'COLOR', value: '#FFF' }, 'value', /#RRGGBB/], [{ op: 'variable.upsert', collectionId: '$tokens', name: 'x', type: 'COLOR', value: { alias: '$no' } }, 'value.alias', /never/],
    [{ op: 'variable.upsert', collectionId: '$tokens', name: 'x', type: 'FLOAT' }, 'value', /missing/], [{ op: 'variable.bind', nodeId: '$a', field: 'fills' }, 'variableId', /missing/],
    [{ op: 'node.group', nodeIds: ['$a', '$b'] }, 'nodeIds[1]', /never/], [{ op: 'node.boolean', operation: 'UNION', nodeIds: ['$a'] }, 'nodeIds', /2/], [{ op: 'node.boolean', operation: 'ADD', nodeIds: ['$a', '1:2'] }, 'operation', /UNION/],
    [{ op: 'text.range', nodeId: '1:1', ranges: [{ start: 0, end: 1, opacity: 1 }] }, 'ranges[0].opacity', /fontSize, fills/], [{ op: 'text.range', nodeId: '1:1', ranges: [] }, 'ranges', /1–200/], [{ op: 'text.range', nodeId: '1:1', ranges: [{ end: 1 }] }, 'ranges[0].start', /missing/],
    [box('b', { props: { fills: '#FF0000' } }), 'props.fills', /array/], [box('b', { props: { fills: ['#FF0000', 'red'] } }), 'props.fills[1]', /#RRGGBB/], [box('b', { props: { strokes: [{ color: '#F00' }] } }), 'props.strokes[0]', /#RRGGBB/], [box('b', { props: { fills: [{ opacity: 1 }] } }), 'props.fills[0]', /color/],
    [box('b', { props: { fills: ['$no'] } }), 'props.fills[0]', /never/], [box('b', { props: { itemSpacing: { var: '$no' } } }), 'props.itemSpacing', /never/], [box('b', { props: { fillStyleId: '$no' } }), 'props.fillStyleId', /never/], [box('b', { parentId: '$no' }), 'parentId', /never/],
    [box('1b'), 'ref', /letter/], [box('a'), 'ref', /"a".*operation 0/], [box('b', { children: [{ kind: 'FRAME', ref: 'b' }] }), 'children[0].ref', /"b"/],
    [{ op: 'fonts' }, 'query', /missing/], ['x', 'op', /object/]
  ]) {
    const result = await refused([...before, command]);
    assert.equal(result.failedIndex, 2, result.error); assert.equal(result.field, field, result.error); assert.match(result.error, message);
  }
});

test('the whole batch is checked before its first operation runs, reads included', async () => {
  const { failedIndex } = await refused([{ op: 'document' }, box('a'), { op: 'get' }]);
  assert.equal(failedIndex, 2);
  for (const command of [null, 'x', [], batch(), { op: 'batch' }, batch(...Array(201).fill({ op: 'context' }))]) {
    const result = await open().run(command);
    assert.equal(result.ok, false); assert.equal(result.mayHaveChanges, false); assert.ok(result.error && result.field, JSON.stringify(result));
  }
});

test('a $ref used too early says where it is defined', async () => {
  const early = await refused([box('a'), { op: 'node.update', nodeId: '$b', props: { x: 1 } }, box('c'), box('b')]);
  assert.equal(early.failedIndex, 1); assert.equal(early.field, 'nodeId'); assert.match(early.error, /\$b.*operation 3/);
  assert.match((await refused([box('a', { children: [{ kind: 'TEXT', props: { textStyleId: '$b' } }, { kind: 'FRAME', ref: 'b' }] })])).error, /\$b.*later in this operation/);
  assert.match((await refused([box('screen'), { op: 'node.update', nodeId: '$sreen', props: {} }])).error, /never defined.*\$screen/);
  assert.match((await refused([{ op: 'node.update', nodeId: '1:1', ref: 'x' }])).error, /ref: unknown field/, 'node.update does not make a ref');
});

test('a $ref defined in nested children is known to later operations and later siblings', async () => {
  const { run, raw } = open();
  const result = await run(batch(
    { op: 'style.upsert', kind: 'TEXT', name: 'Body', ref: 'body' },
    box('screen', { children: [{ kind: 'FRAME', ref: 'row', children: [{ kind: 'TEXT', ref: 'label', props: { characters: '$literal', textStyleId: '$body' } }] }] }),
    { op: 'node.create', kind: 'RECTANGLE', parentId: '$row', ref: 'dot' }, { op: 'selection.set', nodeIds: ['$label'] }
  ));
  assert.equal(result.ok, true, result.error); assert.equal((await raw(result.refs.dot)).parentId, result.refs.row);
});

test('501 nodes are refused at the operation that crosses the limit, 500 are made', async () => {
  const many = count => ({ op: 'node.create', kind: 'FRAME', children: Array.from({ length: count - 1 }, () => ({ kind: 'RECTANGLE' })) });
  const { failedIndex, error } = await refused([many(300), many(201)]);
  assert.equal(failedIndex, 1); assert.match(error, /500/);
  assert.equal((await refused([many(500), { op: 'image.create', data: 'iVBORw==' }])).field, 'op');
  const { ok, error: none } = await open().run(batch(many(300), many(200)));
  assert.equal(ok, true, none);
});

test('validation knows exactly the operations the plugin runs, and passes what works today', () => {
  const { evaluate } = open(), source = readFileSync(new URL('../plugin/code.js', import.meta.url), 'utf8');
  const cases = [...source.slice(source.indexOf('async function operation(')).matchAll(/case '([a-z]+(?:\.[a-zA-Z]+)*)'/g)].map(match => match[1]);
  assert.deepEqual([...evaluate('Object.keys(OPERATIONS)')].sort(), cases.sort());
  const ink = [{ type: 'SOLID', color: '#17211B', boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:1:2' } } }], helpers = [
    { op: 'node.create', ...frame('card', { width: 320 }, [text('title', '$literal', { textStyleId: 'S:example,', fills: ink }), frame('empty')]), parentId: '1:2' },
    { op: 'component.instance', componentId: '1:3', ref: 'action', parentId: '$card', componentProperties: { 'Label#1:4': 'Go' }, props: {} }, { op: 'node.update', nodeId: '$card', props: { paddingTop: 24 } }
  ];
  for (const commands of [starter.commands, json('fixtures/starter-batch-0.2.0.json').commands, helpers]) evaluate('validate')(JSON.parse(JSON.stringify(commands)));
  evaluate('validate')([box('a', { props: null, children: [{ kind: 'FRAME' }] }), { op: 'image.create', data: 'iVBORw==', props: { fills: 'ignored' } }, { op: 'variable.bind', nodeId: '1:1', field: 'x', variableId: null }]);
});

test('new characters on a text with styled parts say that the parts lost their styles', async () => {
  // Seen in live Figma: a price with a large number and a small unit came back all large after its characters were changed, and the answer was ok.
  const { read, run } = open(), LOST = /^characters: .*; text\.range sets them again\.$/;
  const { id } = await read({ op: 'node.create', kind: 'TEXT', props: { characters: '€24 / month', fontSize: 16 } });
  await read({ op: 'text.range', nodeId: id, ranges: [{ start: 0, end: 3, fontSize: 52 }] });
  assert.deepEqual(await read({ op: 'node.update', nodeId: id, props: { characters: '€24 / month' } }), { id }, 'the same characters change nothing');
  assert.deepEqual(await read({ op: 'node.update', nodeId: id, props: { x: 10 } }), { id }, 'no characters, no warning');
  const changed = await read({ op: 'node.update', nodeId: id, props: { characters: '€29 / month' } });
  assert.deepEqual(Object.keys(changed), ['id', 'warnings']); assert.equal(changed.warnings.length, 1); assert.match(changed.warnings[0], LOST);
  assert.equal((await read({ op: 'get', nodeId: id, fields: ['fontSize'] })).fontSize, 52, 'all of it has the style of the first character');
  assert.deepEqual(await read({ op: 'node.update', nodeId: id, props: { characters: '€30 / month' } }), { id }, 'a text of one style has nothing to lose');
  const whole = await run({ op: 'batch', commands: [{ op: 'text.range', nodeId: id, ranges: [{ start: 0, end: 3, fontSize: 60 }] }, { op: 'node.update', nodeId: id, props: { characters: '€31' }, return: 'node' }] });
  assert.match(whole.data[1].warnings[0], LOST, 'also beside a full answer');
});

test('a font is asked of Figma once in a run of the plugin, however many texts use it', async () => {
  const { figma, read, run } = open(), load = figma.loadFontAsync;
  let asked = 0;
  figma.loadFontAsync = font => { asked++; return load(font); };
  await read(batch(...Array.from({ length: 5 }, (_, i) => ({ op: 'node.create', kind: 'TEXT', props: { characters: 'Text ' + i } }))));
  await read({ op: 'node.create', kind: 'TEXT', props: { characters: 'Later' } });
  assert.equal(asked, 1);
  // One that Figma does not have is asked for again: it may have been installed since.
  for (let i = 0; i < 2; i++) assert.equal((await run({ op: 'node.create', kind: 'TEXT', props: { fontName: { family: 'Missing', style: 'Regular' } } })).ok, false);
  assert.equal(asked, 3);
});
