// A failed atomic batch: rolledBack is true only when the document is what it was, and undo never reaches the person's own work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { examples } from './operations.mjs';

const starter = JSON.parse(readFileSync(new URL('../examples/starter.json', import.meta.url), 'utf8'));
const FAILS = { op: 'node.update', nodeId: '9:9' };
const MODES = ['works', 'nothing', 'partial'];
const SPLIT = 'The document was edited while the batch ran, so only part of it was taken back. Inspect before retrying.';
const MISSING = { family: 'Missing', style: 'Regular' };
const atomic = (...commands) => ({ op: 'batch', atomic: true, commands });
const update = (nodeId, props, more) => ({ op: 'node.update', nodeId, props, ...more });
const create = (kind, more) => ({ op: 'node.create', kind, ...more });
const remove = nodeId => ({ op: 'node.delete', nodeId, confirm: true });
const same = (a, b) => isDeepStrictEqual(a, b);
const marks = fake => [...fake.document().values()].filter(state => /undo mark/.test(state.props.name));
/** Replaces one member of the figma global and gives the original. */
function replace(figma, name, make) { const original = figma[name]; figma[name] = make(original); }
/** Counts the calls of these functions from here on. */
function counted(figma) {
  const calls = { commitUndo: 0, triggerUndo: 0, createRectangle: 0 };
  for (const name of Object.keys(calls)) replace(figma, name, original => () => { calls[name]++; return original(); });
  return calls;
}
/** A document with something of the person's in it: a hugging card with a title, a box, a text, and "mine", which no batch names. Their last step moved it to x = 1. */
async function open(undo, merged = false) {
  const fake = createFake({ undo }), { figma } = fake, plugin = loadPlugin(fake), own = {};
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const person = action => fake.person(action, { merged });
  person(() => {
    Object.assign(own, { card: figma.createFrame(), title: figma.createRectangle(), box: figma.createRectangle(), text: figma.createText(), mine: figma.createRectangle() });
    own.card.name = 'Card'; own.card.layoutMode = 'VERTICAL'; own.card.primaryAxisSizingMode = 'AUTO'; own.card.appendChild(own.title);
    own.box.name = 'Box'; own.text.characters = 'Hello world';
  });
  person(() => { own.mine.x = 1; });
  return { fake, figma, ...plugin, ...own, person, before: fake.document() };
}
/** What every answer to a failed atomic batch has to hold, whatever undo did. */
function honest(result, fake, before, label = '') {
  assert.equal(result.ok, false, label);
  assert.match(result.error, /\S/, label);
  assert.equal(marks(fake).length, 0, label + ': a mark was left in the document');
  if (result.rolledBack) {
    assert.ok(same(fake.document(), before), label + ': rolledBack is true but the document differs');
    assert.deepEqual(result, { ok: false, error: result.error, failedIndex: result.failedIndex, completed: [], refs: {}, rolledBack: true, mayHaveChanges: false }, label);
  } else {
    const { recovery = SPLIT, ...rest } = result;
    assert.deepEqual(Object.keys(rest), ['ok', 'error', 'failedIndex', 'completed', 'refs', 'rolledBack', 'leftovers', 'mayHaveChanges'], label);
    assert.equal(result.rolledBack, false, label); assert.equal(result.mayHaveChanges, true, label); assert.equal(recovery, SPLIT, label);
    for (const item of result.leftovers) { assert.deepEqual(Object.keys(item), ['id', 'kind'], label); assert.ok(['created', 'changed', 'deleted', 'unchecked'].includes(item.kind), label); }
  }
}
/** The batch left nothing in the history: one Ctrl+Z takes back the last thing the person did, and Redo brings it again. */
function historyIsTheirs({ fake, mine }, label) {
  assert.equal(mine.x, 1, label); fake.personUndo(); assert.equal(mine.x, 0, label); fake.personRedo(); assert.equal(mine.x, 1, label);
}
/** A test under both readings of what a step of the person's holds. */
function both(name, run) { for (const merged of [false, true]) test(`${name} (${merged ? 'merged' : 'separate'})`, () => run(merged)); }
/** Lets the person do something by hand once, while the batch waits for `member` with an argument that `when` picks. */
function meanwhile(figma, member, when, action) {
  let done = false;
  replace(figma, member, original => async value => { if (!done && when(value)) { done = true; action(); } return original(value); });
}
/** For meanwhile(): the operation that fails looks for its node. The first look is the recording. */
function failing() { let looks = 0; return id => id === FAILS.nodeId && ++looks === 2; }

// --- the cases of the plan ---
test('a failure after a creation and an update takes the whole batch back', async () => {
  const own = await open(), { fake, run, card, before } = own;
  const result = await run(atomic(create('FRAME', { ref: 'new' }), update(card.id, { name: 'Changed', width: 300 }), FAILS));
  honest(result, fake, before);
  assert.equal(result.rolledBack, true); assert.equal(result.failedIndex, 2); assert.match(result.error, /Node not found: 9:9/);
  historyIsTheirs(own);
});

test('undo that does nothing: the changed and the created objects are listed, and no mark stays', async () => {
  let own = await open('nothing');
  let result = await own.run(atomic(update(own.card.id, { name: 'Changed' }), FAILS));
  honest(result, own.fake, own.before);
  assert.deepEqual(result.leftovers, [{ id: own.card.id, kind: 'changed' }]); assert.ok(!('recovery' in result), 'nobody edited the document');
  own = await open('nothing');
  result = await own.run(atomic(create('FRAME', { ref: 'a', children: [{ kind: 'RECTANGLE' }] }), { op: 'page.create', name: 'P', ref: 'p' }, create('FRAME', { parentId: '$p' }), FAILS));
  honest(result, own.fake, own.before);
  assert.deepEqual(result.leftovers, [{ id: result.refs.a, kind: 'created' }, { id: result.refs.p, kind: 'created' }], 'what lies inside a listed node is not repeated');
  result = await (own = await open('nothing')).run(atomic(FAILS));
  honest(result, own.fake, own.before);
  assert.equal(result.rolledBack, false, 'undo is known not to work, so nothing is promised');
});

test('without atomic a failure keeps what ran, as before', async () => {
  for (const more of [{}, { atomic: false }]) {
    const { fake, run, before, figma } = await open(), calls = counted(figma);
    const result = await run({ ...atomic({ op: 'node.create', kind: 'FRAME', ref: 'a' }, FAILS), atomic: undefined, ...more });
    assert.deepEqual(Object.keys(result), ['ok', 'error', 'failedIndex', 'completed', 'refs', 'mayHaveChanges', 'recovery']);
    assert.equal(result.mayHaveChanges, true); assert.equal(result.completed.length, 1); assert.ok(!same(fake.document(), before));
    assert.deepEqual(calls, { commitUndo: 2, triggerUndo: 0, createRectangle: 0 });
  }
});

test('a refused batch and a batch of reads never touch the undo history, and make no mark', async () => {
  const { fake, run, card, before, figma } = await open(), calls = counted(figma);
  assert.equal((await run(atomic(update(card.id, { name: 'x' }), { op: 'nope' }))).mayHaveChanges, false);
  const typo = await run({ ...atomic(update(card.id, { name: 'x' })), atomic: 'false' });
  assert.equal(typo.field, 'atomic'); assert.match(typo.error, /true or false/); assert.equal(typo.mayHaveChanges, false);
  assert.equal((await run(atomic({ op: 'get', nodeId: card.id }, { op: 'get', nodeId: '9:9' }))).mayHaveChanges, false);
  assert.equal((await run(atomic({ op: 'get', nodeId: card.id }))).ok, true);
  assert.deepEqual(calls, { commitUndo: 0, triggerUndo: 0, createRectangle: 0 }); assert.ok(same(fake.document(), before));
});

// --- every operation, every way undo may behave ---
for (const undo of MODES) test(`every mutating operation, then a failure, when undo is "${undo}"`, async () => {
  const count = (await examples()).made.length;
  for (let i = 0; i < count; i++) for (const extra of [[], [FAILS]]) {
    const { fake, plugin, made } = await examples({ undo }), [command] = made[i];
    fake.figma.commitUndo();
    const before = fake.document(), result = await plugin.run(atomic(command, ...extra)), label = `${undo}, ${command.op}`;
    if (!extra.length) { assert.deepEqual(Object.keys(result).sort(), ['data', 'ok', 'refs'], `${label}: ${result.error}`); assert.equal(marks(fake).length, 0, label); continue; }
    honest(result, fake, before, label);
    assert.equal(result.rolledBack, undo !== 'nothing' && same(fake.document(), before), label + ': says no although everything is back');
    if (undo === 'works') assert.equal(result.rolledBack, true, label);
  }
});

test('the whole starter batch, failing at its end, when undo works and when it does not', async () => {
  for (const undo of MODES) {
    const { fake, run, before } = await open(undo);
    const result = await run({ ...starter, atomic: true, commands: [...starter.commands, FAILS] });
    honest(result, fake, before, undo);
    assert.equal(result.rolledBack, undo !== 'nothing', undo);
  }
});

test('a successful batch leaves no mark, and one Ctrl+Z takes it back', async () => {
  const own = await open(), { fake, run, card, before } = own;
  assert.equal((await run(atomic(create('FRAME', { ref: 'a' }), update(card.id, { name: 'x' }), { op: 'page.create', name: 'New' }))).ok, true);
  assert.equal(marks(fake).length, 0); assert.ok(!same(fake.document(), before));
  fake.personUndo();
  assert.ok(same(fake.document(), before)); historyIsTheirs(own);
});

test('the mark does not take the place of a child: the order is the one a batch without atomic builds', async () => {
  const names = [];
  for (const how of [true, false]) {
    const { run, figma, card, box, title } = await open(), page = figma.currentPage.id, count = figma.currentPage.children.length;
    const move = (id, index) => update(id, {}, { parentId: page, index });
    const result = await run({ ...atomic(create('FRAME', { ref: 'a', props: { name: 'a' } }), create('FRAME', { props: { name: 'b' } }), move(box.id, count), move(card.id, count + 1), move('$a', 0), { op: 'node.group', nodeIds: [title.id], parentId: page, index: count + 1, props: { name: 'g' } }), atomic: how });
    assert.equal(result.ok, true, result.error);
    names.push(figma.currentPage.children.map(node => node.name));
    assert.match((await run({ ...atomic(move(box.id, figma.currentPage.children.length + 1)), atomic: how })).error, /Invalid child index/);
  }
  assert.deepEqual(names[0], names[1]);
});

// --- undo must not reach the person's work: each of these changed nothing ---
const HARMLESS = {
  'an operation that throws before it changes anything': () => [FAILS],
  'an update that writes what is already there': ({ card, box }) => [update(card.id, { name: 'Card', width: card.width, visible: true }), update(box.id, {}), FAILS],
  'a value that Figma refuses': ({ card }) => [update(card.id, { opacity: 5 })],
  'a change that the batch itself takes back': ({ card }) => [update(card.id, { name: 'x' }), update(card.id, { name: 'Card' }), FAILS],
  'a node that is removed again because its own properties fail': () => [create('FRAME', { props: { opacity: 5 } })],
  'a node that is moved to where it already is': ({ card, title }) => [update(title.id, {}, { parentId: card.id }), FAILS],
  'a selection and the page that is already open': ({ card, figma }) => [{ op: 'selection.set', nodeIds: [card.id] }, { op: 'page.set', nodeId: figma.currentPage.id }, FAILS]
};
for (const [name, commands] of Object.entries(HARMLESS)) both('the step before the batch stays after ' + name, async merged => {
  const own = await open('works', merged), result = await own.run(atomic(...commands(own)));
  honest(result, own.fake, own.before);
  assert.equal(result.rolledBack, true); historyIsTheirs(own);
});

// --- the person works while the batch runs ---
const LATE = { // [the batch, what it waits for, which time]; everything it writes comes before that
  'while a missing font loads': ({ text }) => [[update(text.id, { fontName: MISSING })], 'loadFontAsync', font => font.family === MISSING.family],
  'while the operation that fails looks for its node': () => [[FAILS], 'getNodeByIdAsync', failing()],
  'during a read after the last write': ({ title }) => { let looks = 0; return [[{ op: 'get', nodeId: title.id }, FAILS], 'getNodeByIdAsync', id => id === title.id && ++looks === 1]; }
};
for (const [name, late] of Object.entries(LATE)) both('a step of the person ' + name + ' stays', async merged => {
  const { run, figma, fake, mine, card, person, before, ...own } = await open('works', merged), [commands, member, when] = late(own);
  meanwhile(figma, member, when, () => person(() => { mine.x = 77; }));
  const result = await run(atomic(create('FRAME', { ref: 'f' }), update(card.id, { name: 'x' }), ...commands));
  honest(result, fake, before);
  assert.equal(mine.x, 77); assert.equal(result.rolledBack, false); assert.equal(result.recovery, SPLIT);
  assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }, { id: result.refs.f, kind: 'created' }], 'their step holds the batch, so it stays');
});

both('a step of the person on a node the batch named, with nothing else left of the batch, stays', async merged => {
  const { run, figma, fake, box, card, person, before } = await open('works', merged);
  meanwhile(figma, 'getNodeByIdAsync', failing(), () => person(() => { box.x = 77; }));
  const result = await run(atomic(update(box.id, { name: 'Box' }), update(card.id, { name: 'tmp' }), update(card.id, { name: 'Card' }), FAILS));
  honest(result, fake, before);
  assert.equal(box.x, 77); assert.deepEqual(result.leftovers, [{ id: box.id, kind: 'changed' }], 'the document is not what the agent saw');
});

both('a step of the person in the middle: what the batch did before it is listed, what it did after it is gone', async merged => {
  const { run, figma, fake, mine, box, card, person, before } = await open('works', merged); let looks = 0; // Two of them record the box.
  meanwhile(figma, 'getNodeByIdAsync', id => id === box.id && ++looks === 3, () => person(() => { mine.x = 77; }));
  const result = await run(atomic(create('RECTANGLE', { ref: 'first' }), update(box.id, { name: 'x' }), update(card.id, { name: 'x' }), create('RECTANGLE'), FAILS));
  honest(result, fake, before);
  assert.equal(mine.x, 77); assert.equal(box.name, 'Box'); assert.equal(card.name, 'Card');
  assert.deepEqual(result.leftovers, [{ id: result.refs.first, kind: 'created' }]); assert.equal(result.recovery, SPLIT);
});

both('a step of the person in the middle, when no read shows what stayed', async merged => {
  const { run, figma, fake, mine, text, person, before } = await open('works', merged);
  meanwhile(figma, 'getNodeByIdAsync', failing(), () => person(() => { mine.x = 77; }));
  const result = await run(atomic(update(text.id, { name: text.name }), FAILS));
  honest(result, fake, before);
  assert.equal(fake.document().get(text.id).autoRename, false, 'it did stay');
  assert.equal(mine.x, 77); assert.equal(result.rolledBack, false); assert.deepEqual(result.leftovers, []); assert.equal(result.recovery, SPLIT);
});

both('a start mark that the person deleted does not make up for an undo that did nothing', async merged => {
  const { run, figma, fake, text, person, before } = await open('nothing', merged);
  meanwhile(figma, 'getNodeByIdAsync', failing(), () => person(() => { const [mark] = marks(fake); figma.currentPage.children.find(node => node.id === mark.id).remove(); }));
  const result = await run(atomic(update(text.id, { name: text.name }), FAILS));
  honest(result, fake, before); assert.equal(result.rolledBack, false);
});

both('a start mark that the person deleted never counts as taken back by the undo', async merged => {
  const { run, figma, fake, text, person, before } = await open('works', merged);
  meanwhile(figma, 'getNodeByIdAsync', failing(), () => person(() => { const [mark] = marks(fake); figma.currentPage.children.find(node => node.id === mark.id).remove(); }));
  const result = await run(atomic(update(text.id, { name: text.name }), FAILS));
  honest(result, fake, before);
  assert.equal(fake.document().get(text.id).autoRename, false, 'it did stay'); assert.equal(result.rolledBack, false);
});

test('an edit by hand to a node the batch changed, right after the undo, ends in rolledBack false', async () => {
  const { run, figma, fake, card, person, before } = await open();
  replace(figma, 'triggerUndo', original => () => { original(); person(() => { card.x = 77; }); });
  const result = await run(atomic(update(card.id, { name: 'x' }), FAILS));
  honest(result, fake, before);
  assert.equal(card.x, 77); assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }]);
});

// --- a wrong "true" ---
test('what no read shows is taken back too: the name a text already has ends its automatic name', async () => {
  const { run, fake, text, before } = await open();
  assert.equal(before.get(text.id).autoRename, true);
  const result = await run(atomic(update(text.id, { name: text.name }), FAILS));
  honest(result, fake, before); assert.equal(result.rolledBack, true); assert.equal(fake.document().get(text.id).autoRename, true);
});

test('a parent that a filling child made fixed hugs again, and is listed when undo leaves it', async () => {
  const fill = { layoutSizingVertical: 'FILL' }, cases = {
    'filled through its ref, then deleted': ({ card }) => [create('RECTANGLE', { parentId: card.id, ref: 'r' }), update('$r', fill), remove('$r'), FAILS],
    'a creation that fails after it filled': ({ card }) => [create('FRAME', { parentId: card.id, props: fill, children: [{ kind: 'RECTANGLE', props: { opacity: 5 } }] })],
    'an old child, filled through the ref of its component': ({ title }) => [{ op: 'component.fromNode', nodeId: title.id, ref: 'c' }, update('$c', fill), FAILS]
  };
  for (const [name, commands] of Object.entries(cases)) for (const undo of MODES) {
    const own = await open(undo), { run, fake, card, before } = own, result = await run(atomic(...commands(own)));
    honest(result, fake, before, name);
    assert.equal(card.primaryAxisSizingMode, undo === 'works' ? 'AUTO' : 'FIXED', name);
    assert.equal(result.rolledBack, undo === 'works', name);
    if (undo !== 'works') assert.ok(result.leftovers.some(item => item.id === card.id && item.kind === 'changed'), name);
  }
});

test('children set free from a created container are still the batch\'s own', async () => {
  const { run, fake, before } = await open('nothing');
  const result = await run(atomic({ op: 'svg.create', svg: '<svg></svg>', ref: 's' }, { op: 'node.ungroup', nodeId: '$s' }, FAILS));
  honest(result, fake, before);
  assert.deepEqual(result.leftovers, result.completed[1].childIds.map(id => ({ id, kind: 'created' })));
});

test('nodes consumed by a container that the batch deletes are missed', async () => {
  for (const undo of MODES) {
    const { run, fake, before, card, box } = await open(undo);
    const result = await run(atomic({ op: 'node.group', nodeIds: [card.id, box.id], ref: 'g' }, { op: 'node.delete', nodeId: '$g', confirm: true }, FAILS));
    honest(result, fake, before, undo);
    assert.equal(result.rolledBack, undo === 'works', undo);
    if (!result.rolledBack) assert.deepEqual(result.leftovers, [card, box].map(({ id }) => ({ id, kind: 'deleted' })), undo);
  }
});

test('a change below or above the named node counts', async () => {
  const deep = await open(); // Undo brings the frame back, but not what lies in it.
  replace(deep.figma, 'triggerUndo', original => () => { original(); deep.title.opacity = 0.5; });
  assert.deepEqual((await deep.run(atomic({ op: 'node.delete', nodeId: deep.card.id, confirm: true }, FAILS))).leftovers, [{ id: deep.card.id, kind: 'changed' }]);
  const { figma, run, box, fake } = await open(), group = figma.group([box], figma.currentPage), before = fake.document();
  replace(figma, 'triggerUndo', original => () => { original(); group.opacity = 0.5; });
  const last = await run(atomic({ op: 'node.delete', nodeId: box.id, confirm: true }, FAILS)); // Figma removes the empty group with it.
  honest(last, fake, before);
  assert.deepEqual(last.leftovers, [{ id: group.id, kind: 'changed' }]);
});

test('what could not be read whole is named, never called restored', async () => {
  const broken = await open();
  Object.defineProperty(broken.card, 'effects', { configurable: true, get() { throw new Error('unreadable'); } });
  let result = await broken.run(atomic(update(broken.card.id, { name: 'x' }), FAILS));
  honest(result, broken.fake, broken.before);
  assert.deepEqual(result.leftovers, [{ id: broken.card.id, kind: 'unchecked' }]); assert.equal(broken.card.name, 'Card', 'undo ran all the same');
  const unread = await open(); let looks = 0;
  replace(unread.figma, 'getNodeByIdAsync', original => async id => { if (id === unread.card.id && !looks++) throw new Error('not now'); return original(id); });
  result = await unread.run(atomic(update(unread.card.id, { name: 'x' }), FAILS));
  honest(result, unread.fake, unread.before);
  assert.deepEqual(result.leftovers, [{ id: unread.card.id, kind: 'unchecked' }], 'its state before the batch is not known');
  const large = await open(), { figma, fake, card } = large;
  for (let i = 0; i < 2000; i++) card.appendChild(figma.createRectangle());
  const before = fake.document();
  result = await large.run(atomic({ op: 'node.delete', nodeId: card.id, confirm: true }, FAILS));
  honest(result, fake, before);
  assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'unchecked' }]); assert.equal(card.removed, false);
});

test('an undo or a check that throws does not hide the error of the batch', async () => {
  const { figma, run, card, fake, before } = await open();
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
  const own = await open(), { run, card, title, fake, before } = own;
  for (const command of [update(card.id, { name: 'x', opacity: 5 }), { op: 'node.group', nodeIds: [title.id], props: { opacity: 5 } }]) {
    const result = await run(atomic(command)); honest(result, fake, before); assert.equal(result.rolledBack, true); historyIsTheirs(own);
  }
});

// --- resending ---
test('after a rollback the same batch builds in the same place', async () => {
  const { figma, fake, run, before } = await open(), home = figma.currentPage, other = figma.createPage();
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
  const { run, fake } = await open(), good = [
    { op: 'collection.upsert', name: 'Tokens', ref: 'c' }, { op: 'variable.upsert', collectionId: '$c', name: 'ink', type: 'COLOR', value: '#111111', ref: 'ink' },
    { op: 'style.upsert', kind: 'PAINT', name: 'Ink', props: { paints: ['$ink'] } }, { op: 'style.upsert', kind: 'TEXT', name: 'Body', props: { fontSize: 14 } }
  ];
  assert.equal((await run({ op: 'batch', commands: good })).ok, true);
  const before = fake.document(), again = [
    { ...good[0], modeName: 'Light' }, { ...good[1], value: '#EEEEEE', scopes: ['ALL_FILLS'] }, { op: 'variable.upsert', collectionId: '$c', name: 'gap', type: 'FLOAT', value: 8, ref: 'gap' },
    { op: 'style.upsert', kind: 'PAINT', name: 'Ink', props: { description: 'x' } }, { op: 'style.upsert', kind: 'TEXT', name: 'Body', props: { fontSize: { var: '$gap' } } }, FAILS
  ];
  const result = await run(atomic(...again)); honest(result, fake, before); assert.equal(result.rolledBack, true);
  const stuck = await open('nothing'); await stuck.run({ op: 'batch', commands: good });
  const kinds = (await stuck.run(atomic(...again))).leftovers.map(item => item.kind).sort();
  assert.deepEqual(kinds, ['changed', 'changed', 'changed', 'changed', 'created']);
});

// --- cost ---
test('recording costs nothing for a batch that only creates, and one read per updated leaf and per parent', async () => {
  const { run, evaluate, figma, card } = await open(), reads = () => evaluate('reads');
  evaluate('var reads = 0; { const read = ownProperties; ownProperties = value => { reads++; return read(value); }; }');
  assert.equal((await run({ ...starter, atomic: true })).ok, true);
  assert.equal(reads(), 0);
  const updates = Array.from({ length: 50 }, () => { const box = figma.createRectangle(); card.appendChild(box); return update(box.id, { width: 50 }); });
  assert.equal((await run({ op: 'batch', commands: updates })).ok, true); assert.equal(reads(), 0, 'nothing without atomic');
  updates.forEach(command => { command.props.width = 60; });
  assert.equal((await run(atomic(...updates))).ok, true);
  assert.equal(reads(), 51, 'before the batch; success needs no comparison');
  evaluate('reads = 0');
  updates.forEach(command => { command.props.width = 70; });
  assert.equal((await run(atomic(...updates, FAILS))).rolledBack, true);
  assert.equal(reads(), 102, 'a failure compares once, after the undo');
});

// --- random batches, with the person acting at random waits ---
const RUNS = 1000; // Of each kind: about 6 s together.
both(`${RUNS} random batches`, async merged => {
  let seed = merged ? 2 : 1; const tally = { restored: 0, 'restored, person acted': 0, split: 0, succeeded: 0 };
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; }, pick = list => list[rnd(list.length)];
  for (let i = 0; i < RUNS; i++) {
    const own = await open('works', merged), { fake, figma, run, person, card, title, box, text, mine } = own, refs = []; let other, ink, tokens;
    person(() => {
      other = figma.createPage(); ink = figma.createPaintStyle(); ink.name = 'Ink'; tokens = figma.variables.createVariableCollection('Tokens');
    });
    person(() => { mine.x = 2; });
    const ref = () => { refs.push('r' + refs.length); return refs.at(-1); }, any = () => refs.length && rnd(2) ? '$' + pick(refs) : pick([card, title, box]).id;
    const make = [
      () => create('FRAME', { ref: ref() }), () => create('RECTANGLE', { parentId: card.id, ref: ref() }),
      () => update(any(), { name: pick(['Card', 'x', 'Box']) }), () => update(any(), { opacity: pick([1, 0.5]) }), () => update(text.id, { name: pick([text.name, 't']) }),
      () => update(any(), { width: pick([100, 50]) }), () => update(any(), { layoutSizingVertical: 'FILL' }), () => update(any(), {}, { parentId: any() }),
      () => update(any(), {}, { parentId: figma.currentPage.id, index: rnd(3) }), () => remove(any()), () => ({ op: 'node.group', nodeIds: [any()], ref: ref() }),
      () => ({ op: 'node.flatten', nodeIds: [any()], ref: ref() }), () => ({ op: 'node.ungroup', nodeId: any() }), () => ({ op: 'node.clone', nodeId: any(), ref: ref() }),
      () => ({ op: 'component.fromNode', nodeId: any(), ref: ref() }), () => ({ op: 'page.set', nodeId: other.id }), () => ({ op: 'selection.set', nodeIds: [] }), () => ({ op: 'get', nodeId: any() }),
      () => ({ op: 'style.upsert', kind: 'PAINT', name: pick(['Ink', 'New']), props: { description: pick(['', 'd']) } }), () => ({ op: 'variable.upsert', collectionId: tokens.id, name: 'gap', type: 'FLOAT', value: pick([1, 2]) }),
      () => ({ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 5, fontSize: pick([12, 20]) }] })
    ];
    const commands = Array.from({ length: 1 + rnd(5) }, () => pick(make)());
    if (rnd(8)) commands.push(pick([FAILS, update(any(), { opacity: 5 }), update(text.id, { fontName: MISSING })]));
    const before = fake.document(), at = new Set(Array.from({ length: rnd(3) }, () => 1 + rnd(45))), log = []; let waits = 0;
    for (const name of ['getNodeByIdAsync', 'getStyleByIdAsync', 'loadFontAsync']) replace(figma, name, original => async value => {
      if (at.has(++waits)) {
        const [node, key] = rnd(3) || box.removed ? [mine, 'x'] : [box, 'y'];
        person(() => { node[key] = 100 + waits; });
        before.get(node.id).props[key] = 100 + waits; // What they did belongs to the document that has to come back.
        log.push([name, value, key]);
      }
      return original(value);
    });
    const result = await run(atomic(...commands)), label = JSON.stringify({ merged, commands, log, result }), after = fake.document();
    const kept = node => !after.has(node.id) || ['x', 'y'].every(key => after.get(node.id).props[key] === before.get(node.id).props[key]);
    if (log.length) assert.ok(kept(mine), 'a step of the person is gone: ' + label);
    if (result.ok) {
      assert.equal(marks(fake).length, 0, label); tally.succeeded++;
      if (!log.length && !same(after, before)) { fake.personUndo(); assert.ok(same(fake.document(), before), 'more than one step: ' + label); }
      continue;
    }
    honest(result, fake, before, label);
    if (!log.length) assert.equal(result.rolledBack, true, label);
    tally[result.rolledBack ? log.length ? 'restored, person acted' : 'restored' : 'split']++;
    if (result.rolledBack && !log.length) { fake.personUndo(); assert.equal(mine.x, 1, 'the last step is not theirs: ' + label); }
  }
  for (const [name, count] of Object.entries(tally)) assert.ok(count > RUNS / 30, `${name}: only ${count}`);
  return tally;
});
