// What a command names is checked before its first change: every field, every ID, and what a new node of a kind can take.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createFake, loadPlugin } from './fake-figma.mjs';

const FIRST = { op: 'node.create', kind: 'FRAME', ref: 'first' };
const update = (nodeId, props, more) => ({ op: 'node.update', nodeId, props, ...more });
const clone = value => JSON.parse(JSON.stringify(value));
/** A document with one of everything that a command can name. */
async function open() {
  const fake = createFake(), { figma } = fake, plugin = loadPlugin(fake);
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const card = figma.createFrame(), box = figma.createRectangle(), text = figma.createText(), line = figma.createLine(), component = figma.createComponent(), style = figma.createPaintStyle();
  const tokens = figma.variables.createVariableCollection('Tokens'), ink = figma.variables.createVariable('ink', tokens, 'COLOR');
  text.characters = 'Hello world'; style.name = 'Ink'; ink.setValueForMode(tokens.defaultModeId, { r: 0, g: 0, b: 0, a: 1 });
  /** Runs the commands behind one that makes a frame. They have to be refused before that one runs. */
  const refused = async (field, message, ...commands) => {
    const before = fake.document(), result = await plugin.run({ op: 'batch', commands: [FIRST, ...commands] }), label = JSON.stringify(commands) + ': ' + result.error;
    assert.deepEqual(Object.keys(result), ['ok', 'error', 'failedIndex', 'field', 'mayHaveChanges'], label);
    assert.equal(result.mayHaveChanges, false); assert.equal(result.failedIndex, commands.length, label); assert.equal(result.field, field, label); assert.match(result.error, message, label);
    assert.ok(Buffer.byteLength(result.error) <= 220, label); assert.ok(isDeepStrictEqual(fake.document(), before), label);
  };
  return { fake, figma, ...plugin, refused, card, box, text, line, component, style, tokens, ink };
}

// --- fields ---
test('a field that an operation does not have is refused, never ignored', async () => {
  const { refused, box, card, component, ink, style, tokens } = await open();
  for (const [command, field, hint] of [
    [update(box.id, undefined, { width: 200 }), 'width', /allowed: nodeId, .*props/], [{ op: 'node.update', nodeId: box.id, prop: { x: 5 } }, 'prop', /nearest: props/], [{ op: 'node.create', kind: 'TEXT', characters: 'Hi' }, 'characters', /allowed: .*props/],
    ...['parent', 'parentID', 'parentNodeId'].map(key => [{ op: 'node.create', kind: 'RECTANGLE', [key]: card.id }, key, /nearest: parentId/]),
    [{ op: 'component.instance', componentId: component.id, properties: { a: 1 } }, 'properties', /nearest: componentProperties/], [{ op: 'node.clone', nodeId: box.id, index: 0 }, 'index', /./], [{ op: 'node.update', nodeId: box.id, ref: 'x' }, 'ref', /./],
    [{ op: 'variable.upsert', id: ink.id, valuesByMode: { [tokens.defaultModeId]: '#FF0000' } }, 'valuesByMode', /nearest: values/], [{ op: 'style.upsert', id: style.id, paints: ['#FF0000'] }, 'paints', /props/],
    [{ op: 'node.create', kind: 'FRAME', children: [{ kind: 'FRAME', children: [{ kind: 'TEXT', name: 'x' }] }] }, 'children[0].children[0].name', /./], [{ op: 'node.create', kind: 'FRAME', children: [{ kind: 'TEXT', parentId: card.id }] }, 'children[0].parentId', /allowed: kind, props, ref, children/],
    [{ op: 'get', nodeId: box.id, return: 'node' }, 'return', /./], [{ op: 'node.create', kind: 'FRAME', constructor: 1 }, 'constructor', /./], [{ op: 'node.create', kind: 'FRAME', atomic: true }, 'atomic', /beside "commands"/], [{ op: 'node.create', kind: 'FRAME', ['x'.repeat(300)]: 1 }, 'x'.repeat(40) + '…', /./]
  ]) await refused(field, hint, command);
});

test('a batch takes only commands and atomic, and a single command takes atomic', async () => {
  const { run, fake, box } = await open(), before = fake.document(), commands = [FIRST, update(box.id, { opacity: 5 })];
  const typo = await run({ op: 'batch', atomik: true, commands });
  assert.equal(typo.ok, false); assert.equal(typo.field, 'atomik'); assert.match(typo.error, /nearest: atomic/); assert.equal(typo.mayHaveChanges, false); assert.ok(isDeepStrictEqual(fake.document(), before));
  assert.equal((await run({ ...FIRST, atomic: 'yes' })).field, 'atomic'); assert.ok(isDeepStrictEqual(fake.document(), before));
  assert.equal((await run({ ...FIRST, atomic: true })).ok, true); assert.equal((await run({ op: 'get', nodeId: box.id, atomic: true })).ok, true);
  assert.equal((await run({ ...update(box.id, { opacity: 5 }), atomic: true })).rolledBack, true);
});

test('an ID that is given has to be one', async () => {
  const { refused, box, tokens } = await open();
  for (const value of [null, '', 0, false]) {
    await refused('parentId', /found .*needs an ID/, { op: 'node.create', kind: 'RECTANGLE', parentId: value }); await refused('parentId', /needs an ID/, update(box.id, {}, { parentId: value }));
    await refused('nodeId', /needs an ID/, { op: 'tree', nodeId: value }); await refused('in', /needs an ID/, { op: 'find', name: 'x', in: value }); await refused('id', /needs an ID/, { op: 'collection.upsert', id: value, name: 'x' });
    await refused('collectionId', /needs an ID/, { op: 'variable.upsert', collectionId: value, name: 'x', type: 'FLOAT', value: 1 }); await refused('modeId', /nonempty string/, { op: 'collection.mode', collectionId: tokens.id, name: 'x', modeId: value });
  }
});

test('what variables returns goes back into variable.upsert: its id, name, description, codeSyntax and scopes, and the values as values', async () => {
  const { run, ink, tokens } = await open(), read = async () => clone((await run({ op: 'variables' })).data.variables[0]);
  assert.equal((await run({ op: 'variable.upsert', id: ink.id, scopes: ['ALL_FILLS'], description: 'Text', codeSyntax: { WEB: 'ink' } })).ok, true);
  const before = await read(), { resolvedType, variableCollectionId, valuesByMode, ...same } = before;
  assert.deepEqual(Object.keys(same).sort(), ['codeSyntax', 'description', 'id', 'name', 'scopes']);
  const { ok, error } = await run({ op: 'variable.upsert', ...same, values: valuesByMode }); assert.equal(ok, true, error);
  assert.deepEqual(await read(), before);
  for (const [field, value] of Object.entries({ resolvedType, variableCollectionId, valuesByMode })) assert.equal((await run({ op: 'variable.upsert', ...same, [field]: value })).field, field);
  assert.deepEqual(await read(), before); assert.equal(variableCollectionId, tokens.id);
});

// --- IDs ---
test('an ID that leads nowhere is refused with its field, before the first change', async () => {
  const { refused, box, card, text } = await open(), gone = /not found: 9:9/;
  for (const [command, field, message = gone] of [
    [update('9:9', { x: 1 }), 'nodeId'], [update(box.id, {}, { parentId: '9:9' }), 'parentId'], [{ op: 'node.create', kind: 'FRAME', parentId: '9:9' }, 'parentId'], [{ op: 'node.group', nodeIds: [box.id, '9:9'] }, 'nodeIds[1]'], [{ op: 'component.instance', componentId: '9:9' }, 'componentId'],
    [{ op: 'get', nodeId: '9:9' }, 'nodeId'], [{ op: 'find', name: 'x', in: '9:9' }, 'in'], [{ op: 'selection.set', nodeIds: ['9:9'] }, 'nodeIds[0]'],
    [update(box.id, { fillStyleId: 'S:9:9' }), 'props.fillStyleId', /Style not found: S:9:9/], [update(box.id, { width: { var: 'VariableID:9:9' } }), 'props.width', /Variable not found/], [update(box.id, { fills: ['VariableID:9:9'] }), 'props.fills[0]', /Variable not found/],
    [{ op: 'node.create', kind: 'FRAME', children: [{ kind: 'FRAME', props: { padding: [0, { var: 'VariableID:9:9' }] } }] }, 'children[0].props.padding', /Variable not found/], [{ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 1, textStyleId: 'S:9' }] }, 'ranges[0].textStyleId', /Style not found/],
    [{ op: 'style.delete', styleId: 'S:9', confirm: true }, 'styleId', /Style not found/], [{ op: 'style.upsert', id: 'S:9', name: 'x' }, 'id', /Style not found/], [{ op: 'collection.mode', collectionId: 'VariableCollectionId:9', name: 'x' }, 'collectionId', /Collection not found/],
    [{ op: 'variable.bind', nodeId: card.id, field: 'itemSpacing', variableId: 'VariableID:9:9' }, 'variableId', /Variable not found/], [{ op: 'variable.upsert', collectionId: '9:9', name: 'x', type: 'FLOAT', value: 1 }, 'collectionId', /Collection not found/]
  ]) await refused(field, message, command);
});

test('an ID is looked up once, and what cannot be told in advance is left to the operation', async () => {
  const { run, figma, box, component, card } = await open(), find = figma.getNodeByIdAsync, looks = [];
  figma.getNodeByIdAsync = id => { looks.push(id); return find(id); };
  assert.equal((await run({ op: 'batch', commands: [update(box.id, { x: 1 }), update(box.id, { x: 2 }), update(box.id, { x: 3 })] })).ok, true);
  assert.deepEqual(looks, Array(4).fill(box.id), 'one look, then one per operation');
  // A batch of reads leaves nothing half done, so the first answers are kept.
  const reads = await run({ op: 'batch', commands: [{ op: 'get', nodeId: box.id }, { op: 'get', nodeId: '9:9' }] });
  assert.equal(reads.completed.length, 1); assert.equal(reads.mayHaveChanges, false);
  // A layer that comes into an instance during the batch, a node that turns into a component, a lookup that fails, a component of a library.
  const instance = component.createInstance(), other = figma.createComponent(), layer = figma.createRectangle(), frame = figma.createFrame(); other.appendChild(layer); figma.commitUndo();
  const later = await run({ op: 'batch', commands: [{ op: 'instance.swap', nodeId: instance.id, componentId: other.id }, update(`I${instance.id};${layer.id}`, { opacity: 0.5 }), { op: 'component.fromNode', nodeId: frame.id }, update(frame.id, { description: 'Main' }), { op: 'find', component: '99:1' }] });
  assert.equal(later.ok, true, later.error); assert.equal(instance.children[0].opacity, 0.5); assert.equal(frame.description, 'Main');
  let failed = false;
  figma.getNodeByIdAsync = async id => { if (id === card.id && !failed) { failed = true; throw new Error('not now'); } return find(id); };
  assert.equal((await run(update(card.id, { x: 5 }))).ok, true); assert.ok(failed);
});

// --- what a node takes ---
test('node.update refuses a property that the node does not have', async () => {
  const { refused, run, box, text, line, card, component } = await open();
  await refused('props.layoutMode', /RECTANGLE does not support layoutMode/, update(box.id, { x: 1, layoutMode: 'VERTICAL' })); await refused('props.padding', /RECTANGLE does not support padding/, update(box.id, { padding: 8 }));
  await refused('props.cornerRadius', /TEXT does not support/, update(text.id, { cornerRadius: 2 })); await refused('props.height', /above 0/, update(box.id, { height: 0 }));
  await refused('props.description', /FRAME does not support/, update(card.id, { description: 'x' }));
  for (const command of [update(line.id, { width: 50, height: 0 }), update(component.id, { description: 'x' }), update(box.id, { cornerRadius: 'MIXED', topLeftRadius: 4, topRightRadius: 0, bottomLeftRadius: 0, bottomRightRadius: 0 })]) { const { ok, error } = await run(command); assert.equal(ok, true, error); }
});

test('what a new node of a kind lacks is what the captured live nodes lack, and nothing is said about other kinds', () => {
  const { evaluate } = loadPlugin(createFake()), lacks = evaluate('lacks'), props = [...evaluate('[...NODE_PROPS]')];
  const nodes = Object.values(JSON.parse(readFileSync(new URL('fixtures/fresh-nodes-raw.json', import.meta.url), 'utf8'))), seen = new Set(nodes.flatMap(Object.keys));
  let missing = 0;
  for (const kind of evaluate('Object.keys(FACTORIES)')) {
    const own = new Set(nodes.filter(node => node.type === kind).flatMap(Object.keys));
    for (const key of props) { const expected = own.size > 0 && seen.has(key) && !own.has(key); assert.equal(lacks(kind, key), expected, `${kind}.${key}`); missing += expected; }
  }
  assert.ok(missing > 200, String(missing));
});

test('node.create refuses what its kind cannot take, also inside children', async () => {
  const { refused, run } = await open(), make = (kind, more) => ({ op: 'node.create', kind, ...more });
  await refused('props.layoutMode', /RECTANGLE does not support layoutMode/, make('RECTANGLE', { props: { layoutMode: 'VERTICAL' } })); await refused('props.characters', /FRAME does not support/, make('FRAME', { props: { characters: 'x' } }));
  await refused('children[0].props.opacity', /SECTION does not support/, make('SECTION', { children: [{ kind: 'SECTION', props: { opacity: 0.5 } }] })); await refused('props.fontFamily', /FRAME does not support fontFamily/, make('FRAME', { props: { fontFamily: { var: '$first' } } }));
  await refused('props.padding', /RECTANGLE does not support/, { op: 'image.create', data: 'iVBORw==', props: { padding: 5 } });
  for (const kind of ['TEXT', 'RECTANGLE', 'ELLIPSE', 'LINE', 'VECTOR', 'POLYGON', 'STAR']) await refused('children', /cannot contain children/, make(kind, { children: [{ kind: 'TEXT' }] }));
  for (const kind of ['FRAME', 'COMPONENT', 'SECTION']) { const { ok, error } = await run(make(kind, { children: [{ kind: 'TEXT' }] })); assert.equal(ok, true, error); }
  const late = await run(make('STAR', { props: { characters: 'x' } })); assert.match(late.error, /^STAR does not support characters/); assert.equal(late.mayHaveChanges, true, 'no captured node tells');
});

test('sizes, places, ranges and doubled IDs', async () => {
  const { refused, run, box, card, text, component } = await open(), range = (start, end) => ({ op: 'text.range', nodeId: text.id, ranges: [{ start, end, fills: ['#000000'] }] });
  for (const width of [0, -1, '200', null, 0.001]) await refused('props.width', /a number above 0/, { op: 'node.create', kind: 'FRAME', props: { width } });
  await refused('props.width', /above 0/, update('$first', { width: 0 })); await refused('children[0].props.height', /above 0/, { op: 'node.create', kind: 'FRAME', children: [{ kind: 'FRAME', props: { height: 0 } }] });
  await refused('index', /needs parentId/, update(box.id, {}, { index: 0 })); for (const index of [-1, 1.5, '0', null]) await refused('index', /from 0/, update(box.id, {}, { parentId: card.id, index }));
  await refused('ranges[0].end', /after start/, range(4, 2)); await refused('ranges[0].end', /after start/, range(2, 2)); await refused('ranges[0].start', /offset/, range(-1, 2));
  await refused('nodeIds[1]', /twice/, { op: 'node.group', nodeIds: [box.id, box.id] }); await refused('nodeIds[2]', /"\$first" is there twice/, { op: 'node.flatten', nodeIds: ['$first', box.id, '$first'] }); await refused('componentIds[1]', /twice/, { op: 'component.variants', componentIds: [component.id, component.id] });
  assert.equal((await run({ op: 'selection.set', nodeIds: [box.id, box.id] })).ok, true, 'a selection takes a node twice');
});

test('the options of reads', async () => {
  const { refused, box, card } = await open(), get = more => ({ op: 'get', nodeId: box.id, ...more }), shot = more => ({ op: 'export', nodeId: box.id, ...more });
  for (const [command, field, message] of [
    [get({ depth: 9 }), 'depth', /0–5/], [get({ depth: '1' }), 'depth', /whole number/], [get({ fields: ['colour'] }), 'fields[0]', /unknown property/], [get({ fields: [] }), 'fields', /array/], [get({ fields: 'x' }), 'fields', /array/], [get({ raw: 'yes' }), 'raw', /true, false/],
    [{ op: 'tree', depth: 21 }, 'depth', /0–20/], [{ op: 'tree', maxNodes: 0 }, 'maxNodes', /1–2000/], [{ op: 'find' }, 'name', /name, type, text or component/], [{ op: 'find', name: 'x', limit: 0 }, 'limit', /1–500/], [{ op: 'find', type: 5 }, 'type', /string/],
    [shot({ format: 'WEBP' }), 'format', /PNG, JPG, SVG, PDF/], [shot({ scale: 9 }), 'scale', /0\.1–4/], [shot({ format: 'SVG', scale: 2 }), 'scale', /left out for SVG/], [shot({ max: 0 }), 'max', /at least 1/], [shot({ max: 5, scale: 1 }), 'max', /scale/],
    [{ op: 'handoff', nodeId: card.id, maxNodes: 0 }, 'maxNodes', /1–2000/], [{ op: 'palette', nodeId: card.id, count: 99 }, 'count', /1–16/], [{ op: 'colors', nodeId: card.id, hex: 'red' }, 'hex', /#RRGGBB/], [{ op: 'colors', nodeId: card.id, hex: ['#FFFFFF'] }, 'hex', /#RRGGBB/], [{ op: 'styles', query: '' }, 'query', /nonempty/]
  ]) await refused(field, message, command);
});

// --- refs ---
test('the refs of a failed batch name only what still exists', async () => {
  const { run, figma, box } = await open(), missing = { kind: 'TEXT', ref: 'd', props: { fontName: { family: 'Nope', style: 'Regular' } } };
  const { refs, error, mayHaveChanges } = await run({ op: 'batch', commands: [
    FIRST, { op: 'node.clone', nodeId: box.id, ref: 'copy' }, { op: 'node.delete', nodeId: '$copy', confirm: true }, { op: 'collection.upsert', name: 'New', ref: 'c' }, { op: 'variable.upsert', collectionId: '$c', name: 'v', type: 'FLOAT', value: 1, ref: 'v' }, { op: 'style.upsert', kind: 'PAINT', name: 'New', ref: 's' },
    { op: 'node.create', kind: 'FRAME', ref: 'b', children: [{ kind: 'RECTANGLE', ref: 'inner' }, missing] }
  ] });
  assert.match(error, /Nope/); assert.equal(mayHaveChanges, true); assert.deepEqual(Object.keys(refs), ['first', 'c', 'v', 's']);
  assert.equal((await figma.getNodeByIdAsync(refs.first)).type, 'FRAME'); assert.ok(await figma.getStyleByIdAsync(refs.s));
  assert.deepEqual((await run({ op: 'node.create', kind: 'FRAME', ref: 'b', props: { opacity: 7 } })).refs, {});
});
