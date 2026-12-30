// The cheap reads an agent starts with: tree, find, document, styles, variables and fonts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, fromRaw, loadPlugin } from './fake-figma.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const live = json('fixtures/starter-screen-raw.json'), handoff = json('fixtures/starter-handoff-0.2.0.json');
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const starter = () => loadPlugin(fromRaw(live, { handoff }));
/** An empty document and `read`, which runs a command that has to succeed. */
function empty() {
  const fake = createFake(), { run } = loadPlugin(fake);
  return { fake, figma: fake.figma, run, read: async command => { const { ok, error, data } = await run(command); assert.equal(ok, true, error); return data; } };
}
/** The starter document with its button components on a second page that was not opened. */
const elsewhere = () => loadPlugin(fromRaw(live, { handoff: { ...handoff, components: handoff.components.map(source => ({ ...source, parentId: '0:2' })) } }));

// --- snapshot warnings ---
test('a property whose getter throws is left out and named in warnings, raw and compact', async () => {
  const { figma, read } = empty(), box = figma.createRectangle(), text = figma.createText();
  Object.defineProperty(box, 'opacity', { get() { throw new Error('no opacity today'); } });
  Object.defineProperty(text, 'fontSize', { get() { throw new Error('no size today'); } });
  for (const raw of [true, false]) {
    const data = await read({ op: 'get', nodeId: box.id, raw });
    assert.ok(!('opacity' in data)); assert.deepEqual(data.warnings, ['opacity: no opacity today']);
    const label = await read({ op: 'get', nodeId: text.id, raw });
    assert.ok(!('fontSize' in label)); assert.deepEqual(label.warnings, ['fontSize: no size today']);
  }
});

test('one unreadable padding does not hide the other three', async () => {
  const { figma, read } = empty(), frame = figma.createFrame();
  Object.assign(frame, { paddingRight: 24, paddingBottom: 8 });
  Object.defineProperty(frame, 'paddingTop', { get() { throw new Error('broken'); } });
  const data = await read({ op: 'get', nodeId: frame.id });
  assert.ok(!('padding' in data)); assert.equal(data.paddingRight, 24); assert.equal(data.paddingBottom, 8);
  assert.deepEqual(data.warnings, ['paddingTop: broken']);
});

// --- tree ---
test('tree of the starter screen: one line per node, indented by depth, at most 120 bytes each', async () => {
  const { data } = await starter().run({ op: 'tree', nodeId: live.id });
  const lines = data.tree.split('\n');
  assert.equal(data.nodes, 18); assert.equal(lines.length, 18); assert.equal(data.truncated, false);
  assert.equal(lines[0], '1:20 FRAME "Design Bridge / Starter" 1040×705 V gap32');
  assert.equal(lines[1], '  1:21 FRAME "Header" 928×21 H');
  assert.equal(lines[2], '    1:22 TEXT "Wordmark" 153×21 "↔  DESIGN BRIDGE"');
  assert.ok(lines.includes('    1:36 INSTANCE "Bridge / Button" 193×53 H gap8 →"Bridge / Button/Style=Secondary"'));
  assert.ok(lines.includes('      I1:36;1:18 TEXT "Label" 145×21 "Istraži komponente"'));
  assert.ok(bytes(data) / data.nodes <= 120, `${bytes(data) / data.nodes} bytes per node`);
});

test('tree says how many children it left out, by depth and by budget', async () => {
  const plugin = starter(), tree = async command => (await plugin.run({ op: 'tree', nodeId: live.id, ...command })).data;
  const shallow = await tree({ depth: 1 });
  assert.equal(shallow.truncated, true); assert.equal(shallow.nodes, 6);
  assert.match(shallow.tree, /^ {2}1:28 FRAME "Actions" 407×53 H gap12 \(\+2\)$/m);
  assert.match((await tree({ depth: 0 })).tree, /^1:20 FRAME .* \(\+5\)$/);
  // The budget goes level by level: every section is listed before the content of the first one.
  const small = await tree({ maxNodes: 7 });
  assert.equal(small.nodes, 7); assert.equal(small.truncated, true);
  assert.match(small.tree, /1:21 FRAME "Header" .*\(\+1\)\n {4}1:22 /); assert.match(small.tree, /1:24 .*\(\+3\)/); assert.match(small.tree, /1:33 TEXT/);
  assert.match((await tree({ maxNodes: 3 })).tree, /^1:20 .*\(\+3\)\n/);
});

test('tree starts at the current page, which has no size, and checks its limits', async () => {
  const { figma, run, read } = empty();
  figma.createFrame().name = 'Home';
  const { tree, nodes } = await read({ op: 'tree' });
  assert.match(tree, /^0:1 PAGE "Page 1"\n {2}\S+ FRAME "Home" 100×100$/); assert.equal(nodes, 2);
  for (const bad of [{ depth: 21 }, { depth: -1 }, { maxNodes: 0 }, { maxNodes: 2001 }, { depth: 1.5 }]) assert.match((await run({ op: 'tree', ...bad })).error, /must be/);
});

test('names and text from the document cannot break a line or fill the answer', async () => {
  const { figma, read } = empty();
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const nasty = 'a"b\\c\nd\r\te\u0000\u0085\u2028\u2029f';
  const text = figma.createText(); text.name = nasty; text.characters = nasty + '😀'.repeat(500);
  const plain = figma.createText(); plain.name = 'n'.repeat(500); plain.characters = 'x'.repeat(40);
  const component = figma.createComponent(); component.name = 'Icon\n9:9 FRAME "Fake" 1×1'; component.createInstance().name = 'icon';
  const { tree, nodes } = await read({ op: 'tree' });
  const lines = tree.split(/[\n\r\u0085\u2028\u2029]/);
  assert.equal(nodes, 5); assert.equal(lines.length, 5);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(tree), 'no control characters');
  const [name, shown] = lines[1].match(/"(?:[^"\\]|\\.)*"/g).map(part => JSON.parse(part));
  assert.equal(name, nasty); assert.equal(shown, [...text.characters].slice(0, 40).join('') + '…');
  assert.ok(lines[2].endsWith(`"${'x'.repeat(40)}"`), 'forty characters are whole'); assert.ok(lines[2].length < 160);
  assert.ok(lines[4].endsWith('→"Icon\\n9:9 FRAME \\"Fake\\" 1×1"'));
});

test('tree marks hidden nodes and an instance whose component cannot be read', async () => {
  const { figma, read } = empty(), box = figma.createRectangle(); box.name = 'Off'; box.visible = false;
  const component = figma.createComponent(), broken = component.createInstance(); component.remove();
  const { tree } = await read({ op: 'tree' });
  assert.match(tree, /RECTANGLE "Off" 100×100 hidden$/m); assert.match(tree, new RegExp(`${broken.id} INSTANCE .* →\\?`));
});

test('tree and find load a page that is not current', async () => {
  const tree = await elsewhere().run({ op: 'tree', nodeId: '0:2' });
  assert.equal(tree.ok, true, tree.error); assert.match(tree.data.tree, /^0:2 PAGE .*\n {2}1:19 COMPONENT_SET "Bridge \/ Button"/);
  const all = await elsewhere().run({ op: 'tree', nodeId: '0:0', depth: 1 });
  assert.match(all.data.tree, /^0:0 DOCUMENT .*\n {2}0:1 PAGE "Page 1" \(\+1\)\n {2}0:2 PAGE .* \(\+1\)$/);
  for (const nodeId of ['0:2', '1:19']) {
    const found = await elsewhere().run({ op: 'find', in: nodeId, text: 'istraži' });
    assert.equal(found.ok, true, found.error); assert.deepEqual(found.data.matches.map(match => match.id), ['1:18']);
  }
  const plugin = elsewhere(), sets = async command => (await plugin.run({ op: 'find', type: 'COMPONENT_SET', ...command })).data.matches;
  assert.deepEqual(await sets({}), [], 'only the current page');
  assert.deepEqual(await sets({ in: '0:0' }), [{ id: '1:19', type: 'COMPONENT_SET', name: 'Bridge / Button', path: 'Page 0:2' }], 'the document id searches every page');
});

// --- find ---
test('find by part of a name, by type, by text and by component', async () => {
  const plugin = starter(), find = async command => (await plugin.run({ op: 'find', ...command })).data, ids = async command => (await find(command)).matches.map(match => match.id);
  assert.deepEqual(await find({ name: 'WORDmark' }), { matches: [{ id: '1:22', type: 'TEXT', name: 'Wordmark', path: 'Design Bridge / Starter > Header' }], truncated: false });
  assert.deepEqual(await ids({ type: 'INSTANCE' }), ['1:34', '1:36']);
  assert.deepEqual(await ids({ text: 'istraži', in: live.id }), ['I1:36;1:18']);
  assert.deepEqual(await ids({ component: '1:17' }), ['1:36']);
  assert.deepEqual(await ids({ component: '1:19' }), ['1:34', '1:36'], 'a component set stands for all its variants');
  assert.deepEqual(await ids({ name: 'card', type: 'TEXT', text: 'auto layout' }), ['1:32'], 'filters combine');
  assert.deepEqual(await find({ name: 'nothing like it' }), { matches: [], truncated: false });
});

test('find stays inside `in` and never returns that node itself', async () => {
  const plugin = starter(), { data } = await plugin.run({ op: 'find', in: '1:29', name: 'e' });
  assert.deepEqual(data.matches.map(match => match.id), ['1:30', '1:31']); assert.equal(data.matches[0].path, '');
});

test('find says when its limit left matches out, and only then', async () => {
  const { figma, run, read } = empty();
  for (let i = 0; i < 51; i++) figma.createRectangle();
  const byDefault = await read({ op: 'find', type: 'RECTANGLE' });
  assert.equal(byDefault.matches.length, 50); assert.equal(byDefault.truncated, true);
  assert.equal((await read({ op: 'find', type: 'RECTANGLE', limit: 51 })).truncated, false);
  for (const limit of [0, 501, 'x']) assert.match((await run({ op: 'find', type: 'RECTANGLE', limit })).error, /limit must be 1–500/);
});

test('find refuses a search that cannot mean anything', async () => {
  const { figma, run } = empty(), box = figma.createRectangle();
  assert.match((await run({ op: 'find' })).error, /name, type, text or component/);
  assert.match((await run({ op: 'find', name: '' })).error, /name must be/);
  assert.match((await run({ op: 'find', component: box.id })).error, /component must be/);
  assert.match((await run({ op: 'find', in: box.id, name: 'x' })).error, /no children/);
});

test('find reports an instance whose component it could not read', async () => {
  const { figma, read } = empty(), component = figma.createComponent(), [good, bad] = [component.createInstance(), component.createInstance()];
  Object.defineProperty(bad, 'getMainComponentAsync', { value: async () => { throw new Error('library offline'); } });
  const data = await read({ op: 'find', component: component.id });
  assert.deepEqual(data.matches.map(match => match.id), [good.id]); assert.deepEqual(data.warnings, [`${bad.id} component: library offline`]);
});

test('reads never touch the undo history', async () => {
  const { figma, read } = empty(); let undo = 0;
  figma.createFrame(); figma.commitUndo = () => { undo++; };
  for (const command of [{ op: 'tree' }, { op: 'find', type: 'FRAME' }, { op: 'document' }, { op: 'styles' }, { op: 'variables' }, { op: 'fonts', query: 'i' }]) await read(command);
  assert.equal(undo, 0);
});

// --- document, styles, variables, fonts ---
test('document lists short items', async () => {
  const fake = fromRaw(live, { handoff }), plugin = loadPlugin(fake);
  fake.figma.currentPage.selection = [await fake.figma.getNodeByIdAsync('1:23')];
  const { data } = await plugin.run({ op: 'document' });
  assert.deepEqual(data, {
    name: handoff.document.name, page: { id: '0:1', name: 'Page 1' }, pages: [{ id: '0:1', name: 'Page 1' }],
    selection: [{ id: '1:23', type: 'TEXT', name: 'Edition', x: 805, y: 2.5, width: 123, height: 16 }],
    nodes: data.nodes, truncated: false
  });
  assert.deepEqual(data.nodes.find(node => node.id === '1:20'), { id: '1:20', type: 'FRAME', name: 'Design Bridge / Starter', x: 80, y: 80, width: 1040, height: 705 });
  const { figma, read } = empty();
  for (let i = 0; i < 201; i++) figma.createRectangle();
  const big = await read({ op: 'document' });
  assert.equal(big.nodes.length, 200); assert.equal(big.truncated, true);
});

test('styles and variables: hex colours, no defaults, filtered by part of the name', async () => {
  const plugin = starter(), read = async command => (await plugin.run(command)).data;
  const [ink, ...others] = await read({ op: 'styles', query: 'ink' });
  assert.deepEqual(ink, { id: handoff.styles[0].id, type: 'PAINT', name: 'Bridge/Ink', paints: [{ type: 'SOLID', color: '#172622' }] }); assert.equal(others.length, 0);
  const [heading] = await read({ op: 'styles', query: 'HEADING' });
  assert.deepEqual(Object.keys(heading), ['id', 'type', 'name', 'fontName', 'fontSize', 'lineHeight']); assert.deepEqual(heading.lineHeight, { unit: 'PERCENT', value: 130 });
  assert.equal((await read({ op: 'styles' })).length, handoff.styles.length);
  const all = await read({ op: 'variables' }), one = await read({ op: 'variables', query: 'accent' });
  assert.equal(all.variables.length, handoff.variables.variables.length);
  assert.deepEqual(one.variables, [{ id: 'VariableID:1:5', name: 'Color/Accent', resolvedType: 'COLOR', variableCollectionId: 'VariableCollectionId:1:2', valuesByMode: { '1:0': '#C3EF72' } }]);
  assert.deepEqual(one.collections, all.collections, 'collections stay, a new variable needs their ids');
  assert.deepEqual(all.collections, [{ id: 'VariableCollectionId:1:2', name: 'Bridge / Foundations', modes: [{ modeId: '1:0', name: 'Default' }], defaultModeId: '1:0' }]);
  for (const op of ['styles', 'variables']) assert.equal((await plugin.run({ op, query: '' })).ok, false);
});

test('what variables returns for a colour, an alias and a number goes back into variable.upsert unchanged', async () => {
  const { read } = empty(), { id: collectionId } = await read({ op: 'collection.upsert', name: 'Tokens' });
  const upsert = (name, type, value, more) => read({ op: 'variable.upsert', collectionId, name, type, value, ...more });
  const base = await upsert('base', 'COLOR', '#11223380'); await upsert('solid', 'COLOR', '#C3EF72');
  await upsert('alias', 'COLOR', { alias: base.id }); await upsert('gap', 'FLOAT', 0.1, { scopes: ['GAP'] }); await upsert('label', 'STRING', '#112233'); await upsert('on', 'BOOLEAN', false);
  const { collections: [{ defaultModeId }], variables } = await read({ op: 'variables' });
  assert.deepEqual(variables.map(item => item.valuesByMode[defaultModeId]), ['#11223380', '#C3EF72', { alias: base.id }, 0.1, '#112233', false]);
  assert.deepEqual(variables.map(item => item.scopes), [undefined, undefined, undefined, ['GAP'], undefined, undefined]);
  const copyId = (await read({ op: 'collection.upsert', name: 'Copy' })).id;
  for (const { name, resolvedType, valuesByMode, scopes } of variables) await read({ op: 'variable.upsert', collectionId: copyId, name, type: resolvedType, value: valuesByMode[defaultModeId], scopes });
  const again = (await read({ op: 'variables' })).variables.filter(item => item.variableCollectionId === copyId);
  assert.deepEqual(again.map(item => Object.values(item.valuesByMode)[0]), variables.map(item => item.valuesByMode[defaultModeId]));
});

test('what styles returns goes back into style.upsert unchanged', async () => {
  const { figma, read } = empty(), { id: collectionId } = await read({ op: 'collection.upsert', name: 'Tokens' });
  const { id } = await read({ op: 'variable.upsert', collectionId, name: 'ink', type: 'COLOR', value: '#172622' });
  const stop = (position, r) => ({ position, color: { r, g: 0, b: 0, a: 0.5 } });
  const upsert = (kind, name, props) => read({ op: 'style.upsert', kind, name, props });
  await upsert('PAINT', 'all', { description: 'Every kind', paints: [
    { type: 'SOLID', color: '#11223380' }, { type: 'SOLID', color: '#FFFFFF', visible: false, blendMode: 'MULTIPLY' },
    { type: 'SOLID', color: '#172622', opacity: 0.4, boundVariables: { color: { type: 'VARIABLE_ALIAS', id } } },
    { type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [stop(0, 1), stop(1, 0.25)] }
  ] });
  await upsert('PAINT', 'none', { paints: [] });
  await upsert('EFFECT', 'shadow', { effects: [{ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, visible: true, blendMode: 'NORMAL' }] });
  await upsert('TEXT', 'body', { fontName: { family: 'Inter', style: 'Bold' }, fontSize: 16, letterSpacing: { unit: 'PIXELS', value: 1 } });
  const before = await read({ op: 'styles' });
  assert.deepEqual(before[0].paints.slice(0, 3), [{ type: 'SOLID', color: '#11223380' }, { type: 'SOLID', visible: false, blendMode: 'MULTIPLY', color: '#FFFFFF' }, { type: 'SOLID', color: '#17262266', boundVariables: { color: { type: 'VARIABLE_ALIAS', id } } }]);
  assert.deepEqual(before[1].paints, [], 'a style without paints says so');
  for (const { id: _id, type, name, ...props } of before) await upsert(type, 'copy of ' + name, props);
  const after = await read({ op: 'styles', query: 'copy of' });
  assert.deepEqual(after.map(({ id: _id, ...style }) => ({ ...style, name: style.name.slice(8) })), before.map(({ id: _id, ...style }) => style));
  assert.equal((await figma.getLocalPaintStylesAsync()).length, 4);
});

test('fonts needs a query, groups styles by family and stops at 100 families', async () => {
  const { figma, run, read } = empty();
  assert.match((await run({ op: 'fonts' })).error, /query/);
  assert.deepEqual(await read({ op: 'fonts', query: 'roboto m' }), { families: [{ family: 'Roboto Mono', styles: ['Regular', 'Bold'] }], truncated: false });
  assert.deepEqual(await read({ op: 'fonts', query: 'Papyrus' }), { families: [], truncated: false });
  figma.listAvailableFontsAsync = async () => Array.from({ length: 202 }, (_, i) => ({ fontName: { family: `Family ${i >> 1}`, style: i % 2 ? 'Bold' : 'Regular' } }));
  const broad = await read({ op: 'fonts', query: 'family' });
  assert.equal(broad.families.length, 100); assert.equal(broad.truncated, true); assert.deepEqual(broad.families[99].styles, ['Regular', 'Bold']);
});
