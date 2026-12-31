import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createFake, fromRaw, loadPlugin } from './fake-figma.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const load = async (figma, style = 'Regular') => figma.loadFontAsync({ family: 'Inter', style });

async function runStarter() {
  const plugin = loadPlugin(createFake()), result = await plugin.run(json('../examples/starter.json'));
  assert.equal(result.ok, true, result.error);
  return { plugin, screen: result.refs.screen };
}
const rawGet = async (plugin, nodeId) => {
  const result = await plugin.run({ op: 'get', nodeId, depth: 5, raw: true });
  assert.equal(result.ok, true, result.error);
  return result.data;
};

test('the plugin loads and answers document', async () => {
  const fake = createFake(), plugin = loadPlugin(fake);
  const result = await plugin.run({ op: 'document' });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.data.page.name, 'Page 1');
  assert.deepEqual(result.data.nodes, []);
  assert.equal(plugin.evaluate('typeof snapshot'), 'function', 'evaluate reaches the plugin scope');
  await fake.ui.send({ type: 'ready' });
  assert.deepEqual(fake.messages.slice(-2).map(m => m.type), ['context', 'settings']);
});

test('the window of the plugin: nothing before showUI, a resize keeps its corner, and it can stand off the screen', () => {
  const { figma, ui } = createFake();
  for (const call of [() => figma.ui.resize(10, 10), () => figma.ui.reposition(1, 1), () => figma.ui.getPosition()]) assert.throws(call, /No UI/);
  figma.showUI('', { width: 200, height: 0, position: { x: 5, y: 6 } });
  figma.ui.resize(360, 460);
  assert.deepEqual(ui.window, { width: 360, height: 460, x: 5, y: 6 });
  figma.ui.reposition(9000, 9000);
  assert.deepEqual(figma.ui.getPosition().canvasSpace, { x: 9000, y: 9000 });
});

test('a test can answer a message from the plugin', async () => {
  const { figma, ui } = createFake();
  figma.showUI('');
  const reply = new Promise(resolve => { figma.ui.onmessage = resolve; });
  ui.answer('pixels', message => ({ type: 'pixels', id: message.id, width: 1 }));
  figma.ui.postMessage({ type: 'pixels', id: 'a' });
  assert.deepEqual(await reply, { type: 'pixels', id: 'a', width: 1 });
  assert.throws(() => figma.ui.postMessage({ value: figma.mixed }), /could not be cloned/);
});

test('every factory creates a node that is findable by id', async () => {
  const fake = createFake(), plugin = loadPlugin(fake);
  for (const kind of plugin.evaluate('Object.keys(FACTORIES)')) {
    const result = await plugin.run({ op: 'node.create', kind, ref: 'made' });
    assert.equal(result.ok, true, `${kind}: ${result.error}`);
    assert.equal((await fake.figma.getNodeByIdAsync(result.refs.made)).type, kind);
  }
  assert.equal(await fake.figma.getNodeByIdAsync('9:9'), null);
  assert.equal(fake.figma.currentPage.findAll(n => n.type === 'TEXT').length, 1);
});

// --- undo: facts 1–13 recorded in live Figma ---
/** A person's rectangle `mine`, whose last step moved it from x = 0 to x = 1. */
function drawn() {
  const fake = createFake(), { figma } = fake; let mine;
  fake.person(() => { mine = figma.createRectangle(); });
  fake.person(() => { mine.x = 1; });
  return { fake, figma, mine, count: () => figma.currentPage.children.length };
}
const undo = figma => { figma.commitUndo(); figma.triggerUndo(); };

test('undo 1: a commit with nothing pending adds no step', () => {
  const { fake, figma, mine } = drawn();
  for (let i = 0; i < 4; i++) { figma.createFrame(); undo(figma); figma.commitUndo(); }
  fake.personUndo();
  assert.equal(mine.x, 0);
});

test('undo 2: one Ctrl+Z after a committed batch removes the batch and nothing else', () => {
  const { fake, figma, mine, count } = drawn();
  figma.commitUndo(); figma.createFrame(); figma.createFrame(); figma.commitUndo();
  fake.personUndo();
  assert.equal(count(), 1); assert.equal(mine.x, 1);
});

test('undo 3: undo with uncommitted changes takes the last committed step as well', () => {
  const { figma, mine, count } = drawn();
  figma.createFrame(); figma.triggerUndo();
  assert.equal(count(), 1); assert.equal(mine.x, 0);
});

test('undo 4: a commit and then undo take back exactly what followed the last commit, at once', () => {
  const { figma, mine, count } = drawn();
  figma.createFrame(); undo(figma);
  assert.equal(count(), 1); assert.equal(mine.x, 1);
});

for (const merged of [false, true]) test(`undo 5: a step of the person ends the step of the plugin (${merged ? 'merged' : 'separate'})`, () => {
  const { fake, figma, mine } = drawn(), earlier = figma.createFrame();
  fake.person(() => { mine.x = 77; }, { merged });
  const later = figma.createFrame(); undo(figma);
  assert.equal(mine.x, 77); assert.equal(earlier.removed, false); assert.equal(later.removed, true);
  fake.personUndo();
  assert.equal(mine.x, 1); assert.equal(earlier.removed, merged, 'whether it is one step with theirs is not known');
});

test('undo 6: everything is back with the same ids, and what was created is gone', async () => {
  const { fake, figma, mine } = drawn(), home = figma.currentPage; let card, inner, doomed;
  fake.person(() => { card = figma.createFrame(); inner = figma.createRectangle(); doomed = figma.createRectangle(); });
  const before = fake.document();
  card.appendChild(inner); card.name = 'After'; doomed.remove(); figma.group([mine], home); figma.createComponentFromNode(card); card.clone();
  const style = figma.createPaintStyle(), collection = figma.variables.createVariableCollection('Tokens'), page = figma.createPage();
  await figma.setCurrentPageAsync(page);
  undo(figma);
  assert.deepEqual(fake.document(), before); assert.equal(doomed.removed, false);
  assert.equal(style.removed, true); assert.equal(await figma.variables.getVariableCollectionByIdAsync(collection.id), null);
  assert.throws(() => style.name, /does not exist/); assert.equal(figma.currentPage, home, 'the open page returns');
});

test('undo 7: Redo after a rollback brings the undone step of the person first, then the batch', () => {
  const { fake, figma, mine, count } = drawn();
  figma.createFrame(); undo(figma);
  fake.personUndo(); assert.equal(mine.x, 0);
  fake.personRedo(); assert.equal(mine.x, 1); assert.equal(count(), 1);
  fake.personRedo(); assert.equal(count(), 2);
  fake.personRedo(); assert.equal(count(), 2, 'nothing more to redo');
  fake.personUndo(); fake.person(() => { mine.x = 5; }); fake.personRedo();
  assert.equal(count(), 1, 'a new step ends Redo');
});

test('undo 8: a creation alone is a step, and the node is gone right after the undo', () => {
  const { figma, mine } = drawn(), frame = figma.createFrame(); undo(figma);
  assert.equal(frame.removed, true); assert.equal(mine.x, 1);
});

test('undo 9: plugin data alone, on a page or on the root, is a step, and goes together with a node made in the same one', () => {
  const { figma, mine } = drawn();
  for (const holder of [figma.currentPage, figma.root]) for (const make of [() => {}, () => figma.createFrame()]) {
    holder.setPluginData('key', 'old'); figma.commitUndo();
    const frame = make(); holder.setPluginData('key', 'new'); undo(figma);
    assert.equal(holder.getPluginData('key'), 'old'); if (frame) assert.equal(frame.removed, true);
    undo(figma); assert.equal(holder.getPluginData('key'), ''); assert.equal(mine.x, 1);
  }
});

test('undo 10: a node created and removed in one step makes no step', () => {
  const { figma, mine } = drawn(); figma.createFrame().remove(); undo(figma);
  assert.equal(mine.x, 0, 'the undo took the step before');
});

test('undo 11: after a nudge by hand, undo takes the nudge and leaves what the plugin did before it, unless a mark comes in between', () => {
  for (const mark of ['', 'end']) {
    const { fake, figma, mine } = drawn(), earlier = figma.createFrame();
    fake.person(() => { mine.x = 77; });
    figma.root.setPluginData('key', mark); undo(figma);
    assert.equal(mine.x, mark ? 77 : 1); assert.equal(earlier.removed, false); assert.equal(figma.root.getPluginData('key'), '');
  }
});

for (const merged of [false, true]) test(`undo 12: a click that changes the selection, or typing, ends the step of the plugin, and time does not (${merged ? 'merged' : 'separate'})`, async () => {
  const { fake, figma, mine } = drawn(); let text;
  await load(figma); fake.person(() => { text = figma.createText(); });
  for (const act of [() => { figma.currentPage.selection = [mine]; }, () => { text.characters = 'typed'; }]) {
    const earlier = figma.createFrame(); fake.person(act, { merged });
    const later = figma.createFrame(); undo(figma);
    assert.deepEqual([earlier.removed, later.removed], [false, true]);
  }
  assert.equal(text.characters, 'typed');
  const earlier = figma.createFrame(); await new Promise(resolve => setTimeout(resolve, 5)); undo(figma);
  assert.equal(earlier.removed, true);
});

test('undo 13: a drag still held ends no step, and the undo puts the node back', () => {
  const { fake, figma, mine } = drawn(), earlier = figma.createFrame();
  fake.person(() => { mine.x = 77; }, { pending: true });
  assert.equal(mine.x, 77, 'the plugin sees where it is dragged'); undo(figma);
  assert.equal(mine.x, 1); assert.equal(earlier.removed, true);
});

test('a name ends the automatic name of a text, and a filling child fixes a hugging parent', () => {
  const { fake, figma } = drawn(), text = figma.createText(), card = figma.createFrame(), child = figma.createRectangle(), automatic = () => fake.document().get(text.id).autoRename;
  assert.equal(automatic(), true); text.name = text.name; assert.equal(automatic(), false);
  card.layoutMode = 'VERTICAL'; card.counterAxisSizingMode = 'AUTO'; card.appendChild(child);
  child.layoutSizingVertical = 'FILL'; assert.deepEqual([card.primaryAxisSizingMode, card.counterAxisSizingMode], ['FIXED', 'AUTO']);
  child.layoutSizingHorizontal = 'FILL'; assert.equal(card.counterAxisSizingMode, 'FIXED');
});

test('fromRaw rebuilds the starter screen from its raw snapshot', async () => {
  const { plugin, screen } = await runStarter();
  const raw = await rawGet(plugin, screen);
  assert.ok(JSON.stringify(raw).includes('"INSTANCE"'));
  assert.deepEqual(await rawGet(loadPlugin(fromRaw(raw)), screen), raw);
  const cut = (await plugin.run({ op: 'get', nodeId: screen, depth: 1, raw: true })).data;
  assert.deepEqual((await loadPlugin(fromRaw(cut)).run({ op: 'get', nodeId: screen, depth: 1, raw: true })).data, cut, 'children cut by depth still count');
});

test('fromRaw takes main components, styles and variables from a handoff', async () => {
  const { plugin, screen } = await runStarter();
  const raw = await rawGet(plugin, screen), handoff = (await plugin.run({ op: 'handoff', nodeId: screen })).data;
  const again = await loadPlugin(fromRaw(raw, { handoff })).run({ op: 'handoff', nodeId: screen });
  assert.equal(again.ok, true, again.error);
  assert.deepEqual({ ...again.data, capturedAt: null }, { ...handoff, capturedAt: null });
  const named = fromRaw(raw), main = async fake => fake.figma.currentPage.findAll(n => n.type === 'INSTANCE')[0].getMainComponentAsync();
  assert.equal((await main(named)).id, handoff.root.children.flatMap(n => n.children || []).find(n => n.type === 'INSTANCE').mainComponentId, 'the raw snapshot names it');
  const old = JSON.parse(JSON.stringify(raw, (key, value) => key === 'mainComponent' ? undefined : value)), bare = fromRaw(old);
  await assert.rejects(main(bare), /pass \{ handoff \}/);
});

test('fromRaw keeps mixed text and getter warnings', async () => {
  const fake = createFake(), plugin = loadPlugin(fake);
  const { data: { id } } = await plugin.run({ op: 'node.create', kind: 'TEXT', props: { characters: 'Hello world' } });
  await plugin.run({ op: 'text.range', nodeId: id, ranges: [{ start: 0, end: 5, fontSize: 20 }] });
  Object.defineProperty(await fake.figma.getNodeByIdAsync(id), 'boundVariables', { get() { throw new Error('broken: getter'); } });
  const raw = await rawGet(plugin, id);
  assert.equal(raw.textSegments.length, 2); assert.deepEqual(raw.warnings, ['boundVariables: broken: getter']);
  assert.deepEqual(await rawGet(loadPlugin(fromRaw(raw)), id), raw);
});

const live = new URL('fixtures/starter-screen-raw.json', import.meta.url);
test('fromRaw rebuilds the live-captured starter screen', { skip: existsSync(live) ? false : 'test/fixtures/starter-screen-raw.json is not captured yet (owner session L0)' }, async () => {
  const raw = json('fixtures/starter-screen-raw.json'), handoff = json('fixtures/starter-handoff-0.2.0.json');
  const again = await rawGet(loadPlugin(fromRaw(raw, { handoff })), raw.id), names = [];
  // 0.2.0 did not name the main components.
  assert.deepEqual(JSON.parse(JSON.stringify(again, (key, value) => { if (key !== 'mainComponent') return value; names.push(value.name); })), raw);
  assert.deepEqual(names, ['Style=Primary', 'Style=Secondary']);
});

// Captured live from a batch that makes one of each. Ignored: the IDs. Nothing else depends on the document: on an empty page every node is at 0, 0.
test('new nodes read raw like those captured from live Figma', async () => {
  const captured = json('fixtures/fresh-nodes-raw.json'), plugin = loadPlugin(createFake()), made = (kind, ref, props) => ({ op: 'node.create', kind, ref, props });
  const { ok, error, refs } = await plugin.run({ op: 'batch', commands: [
    { op: 'page.create', name: 'Fresh nodes', ref: 'page' },
    ...['FRAME', 'RECTANGLE', 'ELLIPSE', 'TEXT', 'COMPONENT', 'LINE', 'VECTOR', 'SECTION'].map(kind => made(kind, kind.toLowerCase())),
    made('FRAME', 'autoLayout', { layoutMode: 'VERTICAL' }), made('TEXT', 'textWithCharacters', { characters: 'Sample' }),
    { op: 'component.instance', componentId: '$component', ref: 'instance' }, made('LINE', 'wideLine', { width: 200 })
  ] });
  assert.equal(ok, true, error);
  const { page, ...nodes } = refs;
  assert.deepEqual(Object.keys(nodes), Object.keys(captured));
  const named = ({ id, parentId, mainComponent, ...raw }, own, ids) => {
    assert.equal(id, own); assert.equal(parentId, ids.page);
    return { ...raw, ...(mainComponent && { mainComponent: { ...mainComponent, id: mainComponent.id === ids.component } }) };
  };
  const live = { page: captured.frame.parentId, component: captured.component.id };
  for (const [ref, id] of Object.entries(nodes)) assert.deepEqual(named(await rawGet(plugin, id), id, refs), named(captured[ref], captured[ref].id, live), ref);
});

test('an Auto Layout frame says how it is sized under two names', () => {
  const { figma } = createFake(), frame = figma.createFrame(), names = () => [frame.layoutSizingHorizontal, frame.primaryAxisSizingMode, frame.layoutSizingVertical, frame.counterAxisSizingMode];
  frame.layoutMode = 'HORIZONTAL'; assert.deepEqual(names(), ['HUG', 'AUTO', 'FIXED', 'FIXED']);
  frame.primaryAxisSizingMode = 'FIXED'; frame.layoutSizingVertical = 'HUG'; assert.deepEqual(names(), ['FIXED', 'FIXED', 'HUG', 'AUTO']);
});

test('an instance refuses a synchronous mainComponent read', async () => {
  const { figma } = createFake(), component = figma.createComponent(), instance = component.createInstance();
  assert.throws(() => instance.mainComponent, /getMainComponentAsync/);
  assert.equal((await instance.getMainComponentAsync()).id, component.id);
  const lenient = createFake({ dynamicPage: false }).figma.createComponent();
  assert.equal(lenient.createInstance().mainComponent, lenient);
});

test('a page that was not loaded refuses access to its children', async () => {
  const { figma } = createFake(), page = figma.createPage(), rectangle = figma.createRectangle();
  assert.deepEqual(figma.currentPage.children, [rectangle], 'the current page counts as loaded');
  assert.throws(() => page.children, /loadAsync/);
  assert.throws(() => page.findAll(), /loadAsync/);
  assert.throws(() => page.appendChild(rectangle), /loadAsync/);
  await page.loadAsync();
  page.appendChild(rectangle);
  assert.deepEqual(page.children, [rectangle]);
  const other = figma.createPage();
  await figma.setCurrentPageAsync(other);
  assert.deepEqual(other.children, []);
  assert.throws(() => { figma.currentPage = page; }, /setCurrentPageAsync/);
  assert.throws(() => figma.createPage(), /only comes with 3 pages/);
  assert.deepEqual(createFake({ dynamicPage: false }).figma.createPage().children, []);
});

test('loadFontAsync rejects a missing font and text needs a loaded one', async () => {
  const { figma } = createFake(), text = figma.createText();
  await assert.rejects(figma.loadFontAsync({ family: 'Missing', style: 'Regular' }), /could not be loaded/);
  assert.throws(() => { text.characters = 'x'; }, /unloaded font/);
  await load(figma);
  text.characters = 'x';
  assert.throws(() => { text.fontName = { family: 'Inter', style: 'Bold' }; }, /unloaded font/);
  assert.ok((await figma.listAvailableFontsAsync()).some(font => font.fontName.family === 'Inter'));
});

test('members outside the model and invalid values fail loudly', () => {
  const { figma } = createFake(), frame = figma.createFrame(), [paint] = frame.fills;
  assert.throws(() => frame.vectorNetwork, /not modelled/);
  assert.throws(() => 'vectorNetwork' in frame, /not modelled/);
  assert.throws(() => figma.closePlugin, /not modelled/);
  assert.throws(() => assert.deepEqual(frame, figma.createFrame()), /compare ids/);
  assert.equal('characters' in frame, false);
  assert.throws(() => { frame.characters = 'x'; }, /not extensible/);
  assert.throws(() => { frame.width = 10; }, /read-only/);
  assert.throws(() => { frame.fillStyleId = 'S:1,'; }, /async setter/);
  assert.throws(() => { frame.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }]; }, /Unrecognized key/);
  assert.throws(() => { frame.layoutMode = 'ROW'; }, /failed validation/);
  assert.throws(() => { frame.layoutSizingHorizontal = 'FILL'; }, /FILL/);
  assert.throws(() => { frame.layoutSizingHorizontal = 'HUG'; }, /HUG/);
  assert.throws(() => frame.resize(0, 10), /0.01/);
  paint.color.r = 0;
  assert.equal(frame.fills[0].color.r, 1, 'returned values are copies');
});

test('the tree refuses moves Figma refuses, and clone and variants keep their structure', async () => {
  const { figma } = createFake(), frame = figma.createFrame(), inner = figma.createFrame();
  frame.appendChild(inner);
  assert.throws(() => inner.appendChild(frame), /descendant/);
  assert.throws(() => frame.insertChild(3, figma.createLine()), /out of range/);
  const parts = ['Primary', 'Secondary'].map(name => { const c = figma.createComponent(); c.name = 'Style=' + name; c.appendChild(figma.createRectangle()); return c; });
  assert.throws(() => parts[0].appendChild(parts[1]), /within a COMPONENT/);
  const set = figma.combineAsVariants(parts, figma.currentPage);
  assert.deepEqual(set.componentPropertyDefinitions, { Style: { type: 'VARIANT', defaultValue: 'Primary', variantOptions: ['Primary', 'Secondary'] } });
  assert.throws(() => parts[0].componentPropertyDefinitions, /component set or non-variant/);
  const instance = parts[0].createInstance();
  assert.equal(instance.children[0].id, `I${instance.id};${parts[0].children[0].id}`);
  assert.throws(() => instance.children[0].remove(), /not allowed/);
  assert.throws(() => instance.appendChild(inner), /instance/);
  instance.setProperties({ Style: 'Secondary' });
  assert.equal((await instance.getMainComponentAsync()).id, parts[1].id);
  assert.throws(() => instance.setProperties({ Size: 'L' }), /Could not find/);
  frame.appendChild(instance);
  const twin = frame.clone(), copied = twin.children[1];
  assert.equal(twin.parent, figma.currentPage); assert.notEqual(copied.id, instance.id);
  assert.equal(copied.children[0].id, `I${copied.id};${parts[1].children[0].id}`);
  frame.remove();
  assert.equal(await figma.getNodeByIdAsync(inner.id), null);
});

test('grouping and ungrouping keep absolute positions', () => {
  const { figma } = createFake(), frame = figma.createFrame(), child = figma.createRectangle();
  frame.x = 100; frame.appendChild(child); child.x = 5;
  const at = () => child.absoluteBoundingBox.x;
  const group = figma.group([child], frame);
  assert.equal(at(), 105); assert.equal(child.x, 5, 'relative to the frame, not the group');
  group.x = 15;
  assert.equal(at(), 115);
  figma.ungroup(frame);
  assert.equal(at(), 115); assert.equal(group.parent, figma.currentPage);
  child.remove();
  assert.equal(group.removed, true, 'an emptied group disappears');
});

test('images, base64 and exports carry bytes', async () => {
  const { figma } = createFake(), bytes = await figma.createFrame().exportAsync({ format: 'PNG' });
  const image = figma.createImage(bytes);
  assert.deepEqual(await figma.getImageByHash(image.hash).getBytesAsync(), bytes);
  assert.deepEqual(figma.base64Decode(figma.base64Encode(bytes)), bytes);
  assert.throws(() => figma.createImage(Uint8Array.of(1, 2, 3)), /unsupported/);
  assert.throws(() => figma.base64Decode('%'), /Invalid base64/);
  assert.equal(figma.getImageByHash('none'), null);
});

test('variables bind by value and refuse wrong types', async () => {
  const { figma } = createFake(), { variables } = figma, frame = figma.createFrame();
  const collection = variables.createVariableCollection('Tokens'), mode = collection.defaultModeId;
  const gap = variables.createVariable('gap', collection, 'FLOAT'), ink = variables.createVariable('ink', collection, 'COLOR');
  assert.throws(() => ink.setValueForMode(mode, '#000000'), /Expected RGBA/);
  assert.throws(() => variables.createVariable('gap', collection, 'FLOAT'), /duplicate/);
  gap.setValueForMode(mode, 24); ink.setValueForMode(mode, { r: 1, g: 0, b: 0 });
  frame.setBoundVariable('topLeftRadius', gap);
  assert.equal(frame.topLeftRadius, 24); assert.equal(frame.cornerRadius, figma.mixed);
  assert.throws(() => frame.setBoundVariable('itemSpacing', ink), /expects a FLOAT/);
  assert.throws(() => frame.setBoundVariable('name', gap), /cannot be bound/);
  frame.fills = [variables.setBoundVariableForPaint(frame.fills[0], 'color', ink)];
  assert.deepEqual(frame.fills[0].color, { r: 1, g: 0, b: 0 });
  collection.remove();
  assert.equal(await variables.getVariableByIdAsync(gap.id), null);
});
