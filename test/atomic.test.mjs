// A failed atomic batch: rolledBack is true only when the document is what it was, and undo never reaches the person's own work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { examples } from './operations.mjs';

const starter = JSON.parse(readFileSync(new URL('../examples/starter.json', import.meta.url), 'utf8'));
const FAILS = { op: 'node.update', nodeId: '9:9' };
const MODES = ['works', 'nothing', 'partial', 'previous'];
const atomic = (...commands) => ({ op: 'batch', atomic: true, commands });
const update = (nodeId, props, more) => ({ op: 'node.update', nodeId, props, ...more });
const same = (a, b) => isDeepStrictEqual(a, b);
/** Replaces one member of the figma global and gives the original. */
function replace(figma, name, make) { const original = figma[name]; figma[name] = make(original); }
/** Counts the calls of both undo functions from here on. */
function counted(figma) {
  const calls = { commitUndo: 0, triggerUndo: 0 };
  for (const name of Object.keys(calls)) replace(figma, name, original => () => { calls[name]++; return original(); });
  return calls;
}
/** A document with something of the person's in it: a card with a title, and a loose box. Their last step is the box. */
function open(undo) {
  const fake = createFake({ undo }), { figma } = fake, plugin = loadPlugin(fake);
  const card = figma.createFrame(), title = figma.createRectangle(); card.name = 'Card'; card.appendChild(title);
  figma.commitUndo();
  const box = figma.createRectangle(); box.name = 'Box';
  figma.commitUndo();
  return { fake, figma, ...plugin, card, title, box, before: fake.document(), calls: counted(figma) };
}
/** What every answer to a failed atomic batch has to hold, whatever undo did. */
function honest(result, fake, before, label) {
  assert.equal(result.ok, false, label);
  assert.match(result.error, /\S/, label);
  if (result.rolledBack) {
    assert.ok(same(fake.document(), before), label + ': rolledBack is true but the document differs');
    assert.deepEqual(result, { ok: false, error: result.error, failedIndex: result.failedIndex, completed: [], refs: {}, rolledBack: true, mayHaveChanges: false }, label);
  } else {
    assert.deepEqual(Object.keys(result), ['ok', 'error', 'failedIndex', 'completed', 'refs', 'rolledBack', 'leftovers', 'mayHaveChanges'], label);
    assert.equal(result.rolledBack, false, label); assert.equal(result.mayHaveChanges, true, label);
    assert.ok(result.leftovers.length > 0, label);
    for (const item of result.leftovers) { assert.deepEqual(Object.keys(item), ['id', 'kind'], label); assert.ok(['created', 'changed', 'deleted', 'unchecked'].includes(item.kind), label); }
  }
}

// --- the cases of the plan ---
test('a failure after a creation and an update takes the whole batch back', async () => {
  const { fake, run, card, before, calls } = open();
  const result = await run(atomic({ op: 'node.create', kind: 'FRAME', ref: 'new' }, update(card.id, { name: 'Changed', width: 300 }), FAILS));
  honest(result, fake, before);
  assert.equal(result.rolledBack, true); assert.equal(result.failedIndex, 2); assert.match(result.error, /Node not found: 9:9/);
  assert.deepEqual(calls, { commitUndo: 1, triggerUndo: 1 }, 'no closing step after a complete undo');
});

test('a failure of the first operation never undoes, and says that nothing changed', async () => {
  const { fake, run, before, calls } = open('previous');
  const result = await run(atomic(FAILS));
  honest(result, fake, before);
  assert.equal(result.mayHaveChanges, false); assert.equal(calls.triggerUndo, 0);
});

test('undo that does nothing: the changed and the created objects are listed', async () => {
  let own = open('nothing');
  let result = await own.run(atomic(update(own.card.id, { name: 'Changed' }), FAILS));
  honest(result, own.fake, own.before);
  assert.deepEqual(result.leftovers, [{ id: own.card.id, kind: 'changed' }]); assert.deepEqual(own.calls, { commitUndo: 2, triggerUndo: 1 }, 'undo is not repeated, and what is left is one step');
  own = open('nothing');
  result = await own.run(atomic({ op: 'node.create', kind: 'FRAME', ref: 'a', children: [{ kind: 'RECTANGLE' }] }, { op: 'page.create', name: 'P', ref: 'p' }, { op: 'node.create', kind: 'FRAME', parentId: '$p' }, FAILS));
  honest(result, own.fake, own.before);
  assert.deepEqual(result.leftovers, [{ id: result.refs.a, kind: 'created' }, { id: result.refs.p, kind: 'created' }], 'what lies inside a listed node is not repeated');
});

test('without atomic a failure keeps what ran, as before', async () => {
  for (const more of [{}, { atomic: false }]) {
    const { fake, run, before, calls } = open();
    const result = await run({ ...atomic({ op: 'node.create', kind: 'FRAME', ref: 'a' }, FAILS), atomic: undefined, ...more });
    assert.deepEqual(Object.keys(result), ['ok', 'error', 'failedIndex', 'completed', 'refs', 'mayHaveChanges', 'recovery']);
    assert.equal(result.mayHaveChanges, true); assert.equal(result.completed.length, 1); assert.ok(!same(fake.document(), before));
    assert.deepEqual(calls, { commitUndo: 2, triggerUndo: 0 });
  }
});

test('a refused batch and a batch of reads never touch the undo history', async () => {
  const { fake, run, card, before, calls } = open('previous');
  assert.equal((await run(atomic(update(card.id, { name: 'x' }), { op: 'nope' }))).mayHaveChanges, false);
  const typo = await run({ ...atomic(update(card.id, { name: 'x' })), atomic: 'false' });
  assert.equal(typo.field, 'atomic'); assert.match(typo.error, /true or false/); assert.equal(typo.mayHaveChanges, false);
  assert.equal((await run(atomic({ op: 'get', nodeId: card.id }, { op: 'get', nodeId: '9:9' }))).mayHaveChanges, false);
  assert.deepEqual(calls, { commitUndo: 0, triggerUndo: 0 }); assert.ok(same(fake.document(), before));
});

// --- every operation, every way undo may behave ---
for (const undo of MODES) test(`every mutating operation, then a failure, when undo is "${undo}"`, async () => {
  const count = (await examples()).made.length, views = ['selection.set', 'page.set'];
  for (let i = 0; i < count; i++) for (const extra of [[], [FAILS]]) {
    const { fake, plugin, made } = await examples({ undo }), [command] = made[i];
    fake.figma.commitUndo();
    const before = fake.document(), calls = counted(fake.figma);
    const result = await plugin.run(atomic(command, ...extra)), label = `${undo}, ${command.op}`;
    if (!extra.length) { assert.deepEqual(Object.keys(result).sort(), ['data', 'ok', 'refs'], `${label}: ${result.error}`); assert.equal(calls.triggerUndo, 0); continue; }
    honest(result, fake, before, label);
    assert.equal(result.rolledBack, same(fake.document(), before), label + ': says no although everything is back');
    if (undo === 'works' || undo === 'previous') assert.equal(result.rolledBack, true, label);
    // The same collection and page are named again: nothing to take back.
    assert.equal(calls.triggerUndo, views.includes(command.op) || command.op === 'collection.upsert' ? 0 : 1, label);
  }
});

test('the whole starter batch, failing at its end, when undo works and when it does not', async () => {
  for (const undo of MODES) {
    const { fake, run, before } = open(undo);
    const result = await run({ ...starter, atomic: true, commands: [...starter.commands, FAILS] });
    honest(result, fake, before, undo);
    assert.equal(result.rolledBack, undo !== 'nothing', undo);
  }
});

// --- undo must not reach the person's work: each of these changed nothing ---
const HARMLESS = {
  'an operation that throws before it changes anything': () => [FAILS],
  'an update that writes what is already there': ({ card, box }) => [update(card.id, { name: 'Card', width: card.width, visible: true }), update(box.id, {}), FAILS],
  'a value that Figma refuses': ({ card }) => [update(card.id, { opacity: 5 })],
  'a change that the batch itself takes back': ({ card }) => [update(card.id, { name: 'x' }), update(card.id, { name: 'Card' }), FAILS],
  'a node that is removed again because its own properties fail': () => [{ op: 'node.create', kind: 'FRAME', props: { opacity: 5 } }],
  'a node that is moved to where it already is': ({ card, title }) => [update(title.id, {}, { parentId: card.id }), FAILS],
  'a selection and the page that is already open': ({ card, figma }) => [{ op: 'selection.set', nodeIds: [card.id] }, { op: 'page.set', nodeId: figma.currentPage.id }, FAILS]
};
for (const [name, commands] of Object.entries(HARMLESS)) test('no undo after ' + name, async () => {
  const own = open('previous'), result = await own.run(atomic(...commands(own)));
  assert.equal(own.calls.triggerUndo, 0);
  honest(result, own.fake, own.before);
  assert.equal(result.rolledBack, true); assert.equal(own.box.removed, false);
});

/** Lets the person do something by hand while the operation that fails looks for its node; the first look is the recording. */
function meanwhile(figma, action) {
  let looks = 0;
  replace(figma, 'getNodeByIdAsync', original => async id => { if (id === FAILS.nodeId && ++looks === 2) action(); return original(id); });
}
test('an edit the person makes to a named node is not taken for a change of the batch', async () => {
  const { run, figma, fake, card, before, calls } = open('previous');
  meanwhile(figma, () => { card.x = 77; });
  const result = await run(atomic(update(card.id, { name: 'Card' }), FAILS));
  honest(result, fake, before);
  assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }], 'the document is not what the agent saw');
  assert.equal(calls.triggerUndo, 0); assert.equal(card.x, 77);
});

test('an edit by hand to a node the batch changed ends in rolledBack false', async () => {
  const { run, figma, fake, card, before } = open('works');
  let edited = false;
  replace(figma, 'triggerUndo', original => () => { original(); card.x = 77; edited = true; });
  const result = await run(atomic(update(card.id, { name: 'x' }), FAILS));
  honest(result, fake, before);
  assert.ok(edited); assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }]);
});

// --- a wrong "true" ---
test('children set free from a created container are still the batch\'s own', async () => {
  const { run, fake, before } = open('nothing');
  const result = await run(atomic({ op: 'svg.create', svg: '<svg></svg>', ref: 's' }, { op: 'node.ungroup', nodeId: '$s' }, FAILS));
  honest(result, fake, before);
  assert.deepEqual(result.leftovers, result.completed[1].childIds.map(id => ({ id, kind: 'created' })));
});

test('nodes consumed by a container that the batch deletes are missed', async () => {
  for (const undo of MODES) {
    const { run, fake, before, card, box } = open(undo);
    const result = await run(atomic({ op: 'node.group', nodeIds: [card.id, box.id], ref: 'g' }, { op: 'node.delete', nodeId: '$g', confirm: true }, FAILS));
    honest(result, fake, before, undo);
    assert.equal(result.rolledBack, undo === 'works' || undo === 'previous', undo);
    if (!result.rolledBack) assert.deepEqual(result.leftovers, [card, box].map(({ id }) => ({ id, kind: 'deleted' })), undo);
  }
});

test('a change below or above the named node counts', async () => {
  const deep = open('works'); // Undo brings the frame back, but not what lies in it.
  replace(deep.figma, 'triggerUndo', original => () => { original(); deep.title.opacity = 0.5; });
  assert.deepEqual((await deep.run(atomic({ op: 'node.delete', nodeId: deep.card.id, confirm: true }, FAILS))).leftovers, [{ id: deep.card.id, kind: 'changed' }]);
  const { figma, run, box, fake } = open('works'), group = figma.group([box], figma.currentPage), before = fake.document();
  replace(figma, 'triggerUndo', original => () => { original(); group.opacity = 0.5; });
  const last = await run(atomic({ op: 'node.delete', nodeId: box.id, confirm: true }, FAILS)); // Figma removes the empty group with it.
  honest(last, fake, before);
  assert.deepEqual(last.leftovers, [{ id: group.id, kind: 'changed' }]);
});

test('a parent that a new filling child turns to a fixed size is checked too', async () => {
  const { figma, run, card, fake } = open('partial');
  card.layoutMode = 'VERTICAL'; const before = fake.document();
  replace(figma, 'createRectangle', original => () => { card.primaryAxisSizingMode = 'FIXED'; return original(); }); // What Figma may do; the fake has no layout engine.
  const result = await run(atomic({ op: 'node.create', kind: 'RECTANGLE', parentId: card.id, props: { layoutSizingVertical: 'FILL' } }, FAILS));
  honest(result, fake, before);
  assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }]);
});

test('what could not be read whole is named, never called restored', async () => {
  const broken = open();
  Object.defineProperty(broken.card, 'effects', { configurable: true, get() { throw new Error('unreadable'); } });
  let result = await broken.run(atomic(update(broken.card.id, { name: 'x' }), FAILS));
  honest(result, broken.fake, broken.before);
  assert.deepEqual(result.leftovers, [{ id: broken.card.id, kind: 'unchecked' }]); assert.equal(broken.card.name, 'Card', 'undo ran all the same');
  const large = open(), { figma, fake, card } = large;
  for (let i = 0; i < 2000; i++) card.appendChild(figma.createRectangle());
  const before = fake.document();
  result = await large.run(atomic({ op: 'node.delete', nodeId: card.id, confirm: true }, FAILS));
  honest(result, fake, before);
  assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'unchecked' }]); assert.equal(card.removed, false);
});

test('an undo or a check that throws does not hide the error of the batch', async () => {
  const { figma, run, card, fake, before } = open();
  replace(figma, 'triggerUndo', () => () => { throw new Error('undo is broken'); });
  let result = await run(atomic(update(card.id, { name: 'x' }), FAILS));
  honest(result, fake, before); assert.match(result.error, /Node not found: 9:9/); assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }]);
  let broken = false;
  replace(figma, 'triggerUndo', () => () => { broken = true; });
  replace(figma, 'getNodeByIdAsync', original => async id => { if (broken) throw new Error('gone'); return original(id); });
  result = await run(atomic(update(card.id, { name: 'y' }), FAILS));
  honest(result, fake, before); assert.match(result.error, /Node not found: 9:9/); assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'unchecked' }]);
});

test('an operation that fails halfway is taken back like one that ran', async () => {
  const { run, card, title, fake, before, calls } = open('previous');
  for (const command of [update(card.id, { name: 'x', opacity: 5 }), { op: 'node.group', nodeIds: [title.id], props: { opacity: 5 } }]) {
    const result = await run(atomic(command)); honest(result, fake, before); assert.equal(result.rolledBack, true);
  }
  assert.equal(calls.triggerUndo, 2);
});

// --- resending ---
test('after a rollback the same batch builds in the same place', async () => {
  const { figma, fake, run, before } = open(), home = figma.currentPage, other = figma.createPage();
  figma.commitUndo(); const start = fake.document(), good = [{ op: 'node.create', kind: 'FRAME', ref: 'a' }, { op: 'page.set', nodeId: other.id }];
  assert.notDeepEqual(start, before);
  honest(await run(atomic(...good, FAILS)), fake, start);
  assert.equal(figma.currentPage.id, home.id);
  const { ok, refs } = await run(atomic(...good));
  assert.equal(ok, true); assert.equal((await figma.getNodeByIdAsync(refs.a)).parent.id, home.id);
  await figma.setCurrentPageAsync(home);
  const built = fake.document();
  honest(await run(atomic({ op: 'page.create', name: 'New' }, FAILS)), fake, built);
  assert.equal(figma.currentPage.id, home.id, 'the created page was the open one');
});

test('updates of styles and variables are checked against the state before the whole batch', async () => {
  const { run, fake } = open(), good = [
    { op: 'collection.upsert', name: 'Tokens', ref: 'c' }, { op: 'variable.upsert', collectionId: '$c', name: 'ink', type: 'COLOR', value: '#111111', ref: 'ink' },
    { op: 'style.upsert', kind: 'PAINT', name: 'Ink', props: { paints: ['$ink'] } }, { op: 'style.upsert', kind: 'TEXT', name: 'Body', props: { fontSize: 14 } }
  ];
  assert.equal((await run({ op: 'batch', commands: good })).ok, true);
  const before = fake.document(), again = [
    { ...good[0], modeName: 'Light' }, { ...good[1], value: '#EEEEEE', scopes: ['ALL_FILLS'] }, { op: 'variable.upsert', collectionId: '$c', name: 'gap', type: 'FLOAT', value: 8, ref: 'gap' },
    { op: 'style.upsert', kind: 'PAINT', name: 'Ink', props: { description: 'x' } }, { op: 'style.upsert', kind: 'TEXT', name: 'Body', props: { fontSize: { var: '$gap' } } }, FAILS
  ];
  const result = await run(atomic(...again)); honest(result, fake, before); assert.equal(result.rolledBack, true);
  const stuck = open('nothing'); await stuck.run({ op: 'batch', commands: good });
  const kinds = (await stuck.run(atomic(...again))).leftovers.map(item => item.kind).sort();
  assert.deepEqual(kinds, ['changed', 'changed', 'changed', 'changed', 'created']);
});

// --- cost ---
test('recording costs nothing for a batch that only creates, and one read per updated leaf', async () => {
  const { run, evaluate, figma } = open(), reads = () => evaluate('reads');
  evaluate('var reads = 0; { const read = ownProperties; ownProperties = value => { reads++; return read(value); }; }');
  assert.equal((await run({ ...starter, atomic: true })).ok, true);
  assert.equal(reads(), 0);
  const boxes = Array.from({ length: 50 }, () => figma.createRectangle()), updates = boxes.map(({ id }) => update(id, { width: 50 }));
  assert.equal((await run({ op: 'batch', commands: updates })).ok, true); assert.equal(reads(), 0, 'nothing without atomic');
  updates.forEach(command => { command.props.width = 60; });
  assert.equal((await run(atomic(...updates))).ok, true);
  assert.equal(reads(), 52, '50 before the batch, two around the first write');
  evaluate('reads = 0');
  updates.forEach(command => { command.props.width = 70; });
  assert.equal((await run(atomic(...updates, FAILS))).rolledBack, true);
  assert.equal(reads(), 152, 'a failure adds one read before the undo and one after it');
});
