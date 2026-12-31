// The person works in the document while a command runs, or has arranged it before: nothing of theirs is moved or deleted without being asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFake, loadPlugin } from './fake-figma.mjs';

const MISSING = { family: 'Missing', style: 'Regular' }, SVG = '<svg></svg>', PNG = 'iVBORw==';
const batch = (...commands) => ({ op: 'batch', commands });
const create = (kind, more) => ({ op: 'node.create', kind, ...more });
/** A document with "mine", a rectangle that no command names, and a second page. */
async function open(options) {
  const fake = createFake(options), { figma } = fake, { run } = loadPlugin(fake);
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const text = figma.createText(), box = figma.createRectangle(), mine = figma.createRectangle(), other = figma.createPage(); text.characters = 'Hello world'; mine.name = 'Mine'; other.name = 'Other';
  const does = async command => { const result = await run(command); assert.equal(result.ok, true, `${command.op}: ${result.error}`); return result; };
  return { fake, figma, run, does, text, box, mine, other, home: figma.currentPage, node: id => figma.getNodeByIdAsync(id) };
}
/** Lets the person act once, while the command waits for a font. */
function duringFont(figma, action) { let done = false; const load = figma.loadFontAsync; figma.loadFontAsync = async font => { if (!done) { done = true; await action(); } return load(font); }; }
/** Two components in a section of their own. */
function pair(figma, home) {
  const section = figma.createSection(), parts = ['State=Default', 'State=Hover'].map(name => { const component = figma.createComponent(); component.name = name; section.appendChild(component); return component; });
  section.name = 'Buttons'; home.appendChild(section);
  return { section, parts, componentIds: parts.map(part => part.id) };
}

// --- a variant set stays where its components are ---
test('component.variants without parentId keeps the set where the components were', async () => {
  const { figma, does, home, other, node } = await open(), { section, componentIds } = pair(figma, home);
  await figma.setCurrentPageAsync(other); // Not the page they are on.
  const { data } = await does({ op: 'component.variants', componentIds });
  assert.equal((await node(data.id)).parent.id, section.id); assert.deepEqual(section.children.map(child => child.id), [data.id]); assert.equal(other.children.length, 0);
  const third = figma.createComponent(); third.name = 'State=Off'; section.appendChild(third);
  assert.equal((await node((await does({ op: 'component.variants', componentIds: [componentIds[0], componentIds[1]] })).data.id)).parent.id, section.id, 'out of a set, the new one stands beside it');
  assert.equal((await node((await does({ op: 'component.variants', componentIds: [third.id, figma.createComponent().id], parentId: section.id })).data.id)).parent.id, section.id);
});

test('component.variants of components in different places goes onto the page of the batch', async () => {
  const { figma, does, home, node } = await open(), { componentIds: [first] } = pair(figma, home), loose = figma.createComponent(); loose.name = 'State=Loose';
  assert.equal((await node((await does({ op: 'component.variants', componentIds: [first, loose.id] })).data.id)).parent.id, home.id);
});

// --- one page per batch ---
test('everything a batch puts on the open page goes to the page that was open when it started', async () => {
  for (const atomic of [true, false]) {
    const { figma, does, text, box, home, other, node } = await open(), component = figma.createComponent(), { componentIds: [first] } = pair(figma, home), loose = figma.createComponent(); loose.name = 'State=Loose';
    figma.commitUndo(); duringFont(figma, () => figma.setCurrentPageAsync(other));
    const { refs } = await does({ ...batch({ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 2, fontSize: 20 }] },
      create('FRAME', { ref: 'frame', children: [{ kind: 'TEXT' }] }), { op: 'node.clone', nodeId: box.id, ref: 'clone' }, { op: 'svg.create', svg: SVG, ref: 'svg' }, { op: 'image.create', data: PNG, ref: 'image' },
      { op: 'component.instance', componentId: component.id, ref: 'instance' }, { op: 'component.variants', componentIds: [first, loose.id], ref: 'set' }, { op: 'selection.set', nodeIds: ['$frame'] }), atomic });
    for (const [ref, id] of Object.entries(refs)) assert.equal((await node(id)).parent.id, home.id, ref);
    assert.equal(other.children.length, 0); assert.equal(figma.currentPage.id, other.id, 'the person stays where they went'); assert.deepEqual(home.selection.map(item => item.id), [refs.frame]);
  }
});

test('find and tree in a batch look at the page of the batch, not at the one the person opened since', async () => {
  const { figma, does, home, other } = await open(), theirs = figma.createRectangle(); theirs.name = 'Button of theirs'; await other.loadAsync(); other.appendChild(theirs);
  duringFont(figma, () => figma.setCurrentPageAsync(other));
  const { refs, data: [, found, { tree }, context] } = await does(batch(create('TEXT', { ref: 'button', props: { name: 'Button' } }), { op: 'find', name: 'button' }, { op: 'tree', depth: 1 }, { op: 'context' }));
  assert.deepEqual(found.matches.map(item => item.id), [refs.button]); assert.equal(tree.split(' ')[0], home.id);
  assert.equal(context.page.id, other.id, 'context says what the person has open');
});

test('a batch that opens a page goes on there, and a view the person left alone follows the selection', async () => {
  const { figma, does, home, other, node } = await open(); let shown = 0; figma.viewport.scrollAndZoomIntoView = () => { shown++; };
  duringFont(figma, () => figma.setCurrentPageAsync(home));
  const { refs } = await does(batch(create('FRAME', { ref: 'a' }), { op: 'page.set', nodeId: other.id }, create('TEXT', { ref: 'b' }), create('FRAME', { ref: 'c' }), { op: 'selection.set', nodeIds: ['$c'] }, { op: 'page.create', name: 'New', ref: 'page' }, create('FRAME', { ref: 'd' }), { op: 'selection.set', nodeIds: ['$d'] }));
  assert.deepEqual(await Promise.all(['a', 'b', 'c', 'd'].map(async ref => (await node(refs[ref])).parent.id)), [home.id, other.id, other.id, refs.page]);
  assert.equal(shown, 1, 'on the page the person had left, the view did not move');
  assert.equal((await does({ op: 'tree' })).data.tree.split(' ')[0], refs.page, 'a read without a node follows the open page');
});

test('after a rollback the page that was open at the start is open again, so the batch can be sent again', async () => {
  const { figma, run, home, other, text } = await open(), third = figma.createPage(); figma.commitUndo();
  duringFont(figma, () => figma.setCurrentPageAsync(third));
  const { rolledBack, error } = await run({ ...batch({ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 2, fontSize: 20 }] }, { op: 'page.set', nodeId: other.id }, { op: 'page.set', nodeId: '0:0' }), atomic: true });
  assert.equal(rolledBack, true, error); assert.equal(figma.currentPage.id, home.id);
});

// --- cleanup ---
/** Commands that make a node, look for the color and then fail: name → [command, what the person can put a layer into meanwhile]. */
const HALF = {
  'a frame': ({ late, home }) => [create('FRAME', { ref: 'half', props: late }), () => home.children.at(-1)],
  'a frame inside a frame': ({ late, home }) => [create('FRAME', { ref: 'half', children: [{ kind: 'FRAME', children: [{ kind: 'TEXT' }, { kind: 'RECTANGLE', props: late }] }] }), () => home.children.at(-1).children[0]],
  'a clone': ({ late, home, card }) => [{ op: 'node.clone', nodeId: card.id, ref: 'half', props: late }, () => home.children.at(-1)],
  'an SVG': ({ late, home }) => [{ op: 'svg.create', svg: SVG, ref: 'half', props: late }, () => home.children.at(-1)]
};
async function half(make, options) {
  const own = await open(options), { figma } = own, tokens = figma.variables.createVariableCollection('Tokens'), ink = figma.variables.createVariable('ink', tokens, 'COLOR'), card = figma.createFrame();
  ink.setValueForMode(tokens.defaultModeId, { r: 0, g: 0, b: 0, a: 1 }); card.appendChild(figma.createRectangle()); figma.commitUndo();
  const [command, target] = make({ ...own, card, late: { fills: [ink.id], opacity: 5 } }), find = figma.variables.getVariableByIdAsync; let looks = 0;
  /** The first look is the check of the IDs. */
  const meanwhile = action => { figma.variables.getVariableByIdAsync = async id => { if (++looks === 2) action(); return find(id); }; };
  return { ...own, command, target, meanwhile, before: own.fake.document() };
}

test('the cleanup of a failed creation leaves a node that the person has put something into, and names it', async () => {
  for (const [name, make] of Object.entries(HALF)) for (const atomic of [false, true]) for (const merged of [false, true]) {
    const { run, fake, mine, home, node, command, target, meanwhile } = await half(make), label = JSON.stringify({ name, atomic, merged }); let holder;
    meanwhile(() => fake.person(() => { holder = target(); holder.appendChild(mine); }, { merged }));
    const result = await run({ ...command, atomic }), top = home.children.at(-1);
    assert.equal(result.ok, false, label); assert.match(result.error, /opacity/, label); assert.equal(result.mayHaveChanges, true, label);
    assert.equal(mine.removed, false, label); assert.equal(mine.parent.id, holder.id, label); assert.equal(mine.name, 'Mine', label);
    assert.deepEqual(result.leftovers, [{ id: top.id, kind: 'created' }], label); if (!atomic) assert.deepEqual(result.refs, name.includes('frame') ? { half: top.id } : {}, label);
    assert.ok(await node(top.id));
  }
});

test('the cleanup still removes a half-made node, whatever else the person does', async () => {
  for (const [name, make] of Object.entries(HALF)) for (const act of [() => {}, ({ mine }) => { mine.x = 50; }, ({ target }) => { target().name = 'x'; }, ({ target, mine }) => { target().appendChild(mine); mine.remove(); }, ({ target }) => target().remove()]) {
    const own = await half(make), { run, home, command, meanwhile } = own, count = home.children.length;
    meanwhile(() => act(own));
    const result = await run(command);
    assert.match(result.error, /opacity|does not exist/, name); assert.ok(!('leftovers' in result), name); assert.deepEqual(result.refs, {}, name);
    assert.equal(home.children.length, count - own.mine.removed, name);
  }
});

test('a missing font: the rectangle that was moved into the frame while it loaded stays', async () => {
  const { figma, run, mine, home } = await open();
  duringFont(figma, () => { home.children.at(-1).appendChild(mine); });
  const result = await run(create('FRAME', { children: [{ kind: 'TEXT', props: { fontName: MISSING } }] }));
  assert.match(result.error, /Missing/); assert.equal(mine.removed, false); assert.deepEqual(result.leftovers, [{ id: mine.parent.id, kind: 'created' }]);
});

test('a page that could not be opened goes, unless something is on it', async () => {
  for (const used of [false, true]) {
    const { figma, run, mine } = await open(), { children } = figma.root;
    figma.setCurrentPageAsync = async page => { await page.loadAsync(); if (used) page.appendChild(mine); throw new Error('not now'); };
    const result = await run({ op: 'page.create', name: 'New' });
    assert.equal(result.error, 'not now'); assert.equal(figma.root.children.length, children.length + used); assert.equal(mine.removed, false); assert.equal('leftovers' in result, used);
  }
});
