// A failed atomic batch: rolledBack is true only when the document is what it was, and undo never reaches the person's own work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { examples } from './operations.mjs';

const starter = JSON.parse(readFileSync(new URL('../examples/starter.json', import.meta.url), 'utf8'));
const FAILS = { op: 'page.set', nodeId: '0:0' }; // Only the operation itself finds that this is no page.
const MODES = ['works', 'nothing', 'partial'];
const SPLIT = 'The document was edited while the batch ran, so only part of it was taken back. Inspect before retrying.';
const UNDONE = ['The document was changed by Undo while the batch ran. Inspect it before using these ids.'];
const MISSING = { family: 'Missing', style: 'Regular' };
const atomic = (...commands) => ({ op: 'batch', atomic: true, commands });
const update = (nodeId, props, more) => ({ op: 'node.update', nodeId, props, ...more });
const create = (kind, more) => ({ op: 'node.create', kind, ...more });
const remove = nodeId => ({ op: 'node.delete', nodeId, confirm: true });
const same = (a, b) => isDeepStrictEqual(a, b);
/** The document of one run as text, to compare with that of another run, whose plugin has its own Object: without these nodes and without the marks. */
const drawn = (fake, ...without) => JSON.stringify([...fake.document()].filter(([id]) => id !== '0:0' && !without.includes(id)), (_key, value) => typeof value === 'symbol' ? 'MIXED' : value);
/** The plugin data of the root as data: where an atomic batch keeps its mark. */
const marks = fake => fake.document().get('0:0').pluginData;
/** Replaces one member of the figma global, or of a node, and gives the original. */
function replace(target, name, make) { Object.defineProperty(target, name, { configurable: true, writable: true, value: make(target[name]) }); }
/** Counts the calls of these functions from here on. */
function counted(figma) {
  const calls = { commitUndo: 0, triggerUndo: 0, setPluginData: 0 };
  for (const name of Object.keys(calls)) replace(name in figma ? figma : figma.root, name, original => (...args) => { calls[name]++; return original(...args); });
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
  assert.deepEqual(marks(fake), marks({ document: () => before }), label + ': a mark was left in the document');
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
function both(name, run) { for (const merged of [false, true]) test(`${name} (${merged ? 'merged' : 'separate'})`, t => run(merged, t)); }
/** Lets the person do something by hand once, while the batch waits for `member` with an argument that `when` picks. */
function meanwhile(figma, member, when, action) {
  let done = false;
  replace(figma, member, original => async value => { if (!done && when(value)) { done = true; action(); } return original(value); });
}
/** For meanwhile(): the operation that fails looks for its node. The first look is the check of the IDs before the batch. */
function failing() { let looks = 0; return id => id === FAILS.nodeId && ++looks === 2; }

// --- the cases of the plan ---
test('a failure after a creation and an update takes the whole batch back', async () => {
  const own = await open(), { fake, run, card, before } = own;
  const result = await run(atomic(create('FRAME', { ref: 'new' }), update(card.id, { name: 'Changed', width: 300 }), FAILS));
  honest(result, fake, before);
  assert.equal(result.rolledBack, true); assert.equal(result.failedIndex, 2); assert.match(result.error, /Expected page/);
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
    assert.deepEqual(calls, { commitUndo: 2, triggerUndo: 0, setPluginData: 0 });
    assert.deepEqual(Object.keys(await run({ ...atomic(create('FRAME')), ...more, atomic: undefined })), ['ok', 'data', 'refs']);
    assert.equal((await run(create('FRAME'))).ok, true); assert.equal(calls.setPluginData, 0);
  }
});

test('a refused batch and a batch of reads never touch the undo history, and make no mark', async () => {
  const { fake, run, card, before, figma } = await open(), calls = counted(figma);
  assert.equal((await run(atomic(update(card.id, { name: 'x' }), { op: 'nope' }))).mayHaveChanges, false);
  const typo = await run({ ...atomic(update(card.id, { name: 'x' })), atomic: 'false' });
  assert.equal(typo.field, 'atomic'); assert.match(typo.error, /true or false/); assert.equal(typo.mayHaveChanges, false);
  assert.equal((await run(atomic({ op: 'get', nodeId: card.id }, { op: 'get', nodeId: '9:9' }))).mayHaveChanges, false);
  assert.equal((await run(atomic({ op: 'get', nodeId: card.id }))).ok, true);
  assert.deepEqual(calls, { commitUndo: 0, triggerUndo: 0, setPluginData: 0 }); assert.ok(same(fake.document(), before));
});

// --- every operation, every way undo may behave ---
for (const undo of MODES) test(`every mutating operation, then a failure, when undo is "${undo}"`, async () => {
  const count = (await examples()).made.length;
  for (let i = 0; i < count; i++) for (const extra of [[], [FAILS]]) {
    const { fake, plugin, made } = await examples({ undo }), [command] = made[i];
    fake.figma.commitUndo();
    const before = fake.document(), result = await plugin.run(atomic(command, ...extra)), label = `${undo}, ${command.op}`;
    if (!extra.length) { assert.deepEqual(Object.keys(result).sort(), ['data', 'ok', 'refs'], `${label}: ${result.error}`); assert.equal(marks(fake), undefined, label); continue; }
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
  assert.equal(marks(fake), undefined); assert.ok(!same(fake.document(), before));
  fake.personUndo();
  assert.ok(same(fake.document(), before)); historyIsTheirs(own);
});

test('children land in the order that a batch without atomic builds', async () => {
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
  'during a read after the last write': ({ title }) => { let looks = 0; return [[{ op: 'get', nodeId: title.id }, FAILS], 'getNodeByIdAsync', id => id === title.id && ++looks === 2]; }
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
  const { run, figma, fake, mine, box, card, person, before } = await open('works', merged); let looks = 0; // One checks the ID, two record the box.
  meanwhile(figma, 'getNodeByIdAsync', id => id === box.id && ++looks === 4, () => person(() => { mine.x = 77; }));
  const result = await run(atomic(create('RECTANGLE', { ref: 'first' }), update(box.id, { name: 'x' }), update(card.id, { name: 'x' }), create('RECTANGLE'), FAILS));
  honest(result, fake, before);
  assert.equal(mine.x, 77); assert.equal(box.name, 'Box'); assert.equal(card.name, 'Card');
  assert.deepEqual(result.leftovers, [{ id: result.refs.first, kind: 'created' }]); assert.equal(result.recovery, SPLIT);
});

both('a step of the person in the middle: what stayed is listed also when it is only the automatic name of a text', async merged => {
  const { run, figma, fake, mine, text, person, before } = await open('works', merged);
  meanwhile(figma, 'getNodeByIdAsync', failing(), () => person(() => { mine.x = 77; }));
  const result = await run(atomic(update(text.id, { name: text.name }), FAILS));
  honest(result, fake, before);
  assert.equal(fake.document().get(text.id).autoRename, false, 'it did stay');
  assert.equal(mine.x, 77); assert.equal(result.rolledBack, false); assert.deepEqual(result.leftovers, [{ id: text.id, kind: 'changed' }]); assert.equal(result.recovery, SPLIT);
});

// --- the person presses Undo or Redo ---
for (const undo of MODES) both(`Undo by the person in the middle of a batch that then fails, when undo is "${undo}"`, async merged => {
  const { run, figma, fake, mine, text, box, before } = await open(undo, merged); let looks = 0;
  meanwhile(figma, 'getNodeByIdAsync', id => id === box.id && ++looks === 4, () => fake.personUndo());
  const result = await run(atomic(update(text.id, { name: text.name }), update(box.id, { name: 'x' }), FAILS));
  honest(result, fake, before);
  assert.equal(mine.x, 0, 'their Undo took their step with the batch, and the rollback took no other');
  assert.equal(result.rolledBack, false); assert.equal(result.recovery, SPLIT); assert.equal(box.name, undo === 'works' ? 'Box' : 'x');
});

both('Undo by the person in the middle of a batch that succeeds is a warning', async merged => {
  for (const redo of [false, true]) {
    const { run, figma, fake, box, title } = await open('works', merged); let looks = 0;
    meanwhile(figma, 'getNodeByIdAsync', id => id === box.id && ++looks === 4, () => { fake.personUndo(); if (redo) fake.personRedo(); });
    const result = await run(atomic(create('FRAME', { ref: 'f' }), update(box.id, { name: 'x' }), update(title.id, { name: 'y' })));
    assert.equal(result.ok, true); assert.equal(await figma.getNodeByIdAsync(result.refs.f), null);
    assert.deepEqual(result.warnings, UNDONE); assert.equal(marks(fake), undefined);
  }
});

both('Undo by the person that takes a later part of a batch that succeeds is a warning too', async merged => {
  const { run, figma, fake, person, mine, box, title, card } = await open('works', merged);
  meanwhile(figma, 'getNodeByIdAsync', id => id === box.id && marks(fake), () => person(() => { mine.x = 50; }));
  meanwhile(figma, 'getNodeByIdAsync', id => id === title.id && marks(fake), () => fake.personUndo());
  const result = await run(atomic(create('FRAME', { ref: 'f' }), update(box.id, { name: 'x' }), update(title.id, { name: 'y' }), update(card.id, { name: 'z' })));
  assert.equal(result.ok, true); assert.equal(box.name, 'Box', 'their Undo took this write, and the start of the batch stayed');
  assert.deepEqual(result.warnings, UNDONE); assert.equal(marks(fake), undefined);
});

both('Undo by the person inside one operation is a warning', async merged => {
  const { run, figma, fake, text, mine, person } = await open('works', merged), bold = { family: 'Inter', style: 'Bold' };
  await figma.loadFontAsync(bold); figma.commitUndo();
  meanwhile(figma, 'loadFontAsync', () => true, () => person(() => { mine.x = 50; })); // Before the first write: a step for the Undo to take.
  meanwhile(figma, 'loadFontAsync', font => font.style === 'Bold', () => fake.personUndo());
  const result = await run(atomic({ op: 'context' }, { op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 5, fontSize: 24 }, { start: 0, end: 5, fontName: bold }] }));
  assert.equal(result.ok, true, result.error); assert.equal(fake.document().get(text.id).props.fontSize, 12, 'their Undo took the size');
  assert.deepEqual(result.warnings, UNDONE); assert.equal(marks(fake), undefined);
});

both('a step of the person while Figma applies a style, and their Undo later, is a warning', async merged => {
  const { run, figma, fake, box, title, mine, person } = await open('works', merged), ink = figma.createPaintStyle(), apply = box.setFillStyleIdAsync; ink.name = 'Ink'; figma.commitUndo();
  replace(box, 'setFillStyleIdAsync', () => async id => { person(() => { mine.x = 50; }); await apply(id); }); // The write lands after their step, apart from the mark before it.
  let looks = 0; meanwhile(figma, 'getNodeByIdAsync', id => id === title.id && ++looks === 2, () => fake.personUndo());
  const result = await run(atomic(update(box.id, { fillStyleId: ink.id }), { op: 'get', nodeId: title.id }));
  assert.equal(result.ok, true, result.error); assert.equal(box.fillStyleId, ''); assert.deepEqual(result.warnings, UNDONE);
});

test('every operation, with a step of the person at its first wait and their Undo at each later one: without a warning the result is what it is without the Undo', async () => {
  const count = (await examples()).made.length; let tried = 0, warned = 0;
  /** Runs one example. The person makes a step at its first wait after the mark, and presses Undo at the n-th one. Gives the document without the rectangle that only they touch, and how often it waited. */
  const act = async (i, merged, n) => {
    const { fake, plugin, made } = await examples(), { figma } = fake, mine = figma.createRectangle(), person = action => fake.person(action, { merged }); let waits = 0;
    for (const x of [1, 2, 3]) person(() => { mine.x = x; });
    const wait = async () => { if (!marks(fake)) return; if (++waits === 1) person(() => { mine.x = 50; }); if (waits === n) fake.personUndo(); };
    for (const [target, names] of [[figma, ['getNodeByIdAsync', 'getStyleByIdAsync', 'loadFontAsync', 'setCurrentPageAsync']], [figma.variables, ['getVariableByIdAsync', 'getVariableCollectionByIdAsync', 'getLocalVariablesAsync', 'getLocalVariableCollectionsAsync']]]) {
      for (const name of names) replace(target, name, original => async (...args) => { await wait(); return original(...args); });
    }
    const result = await plugin.run(atomic(made[i][0], { op: 'get', nodeId: mine.id }));
    return { result, waits, document: drawn(fake, mine.id) };
  };
  for (let i = 0; i < count; i++) for (const merged of [false, true]) for (let n = 1; ; n++) {
    const own = await act(i, merged, n); if (own.waits < n) break;
    tried++; if (own.result.warnings) { warned++; assert.deepEqual(own.result.warnings, UNDONE); continue; }
    if (own.result.ok) assert.equal(own.document, (await act(i, merged)).document, JSON.stringify({ i, n, merged, result: own.result }));
  }
  assert.ok(tried > 120 && warned > 60, tried + ' ' + warned);
});

test('Redo by the person while the rollback compares, or puts the open page back, brings the batch back and ends in rolledBack false', async () => {
  for (const wait of ['getNodeByIdAsync', 'setCurrentPageAsync']) {
    const { run, figma, fake, text } = await open(), home = figma.currentPage; let other, undone = false;
    fake.person(() => { other = figma.createPage(); });
    const before = fake.document();
    replace(figma, 'triggerUndo', original => () => { original(); undone = true; });
    // Also after their own Undo: Redo then first brings back what that one took.
    meanwhile(figma, wait, value => undone && (value === text.id || value === home), () => { fake.personUndo(); fake.personRedo(); fake.personRedo(); });
    const result = await run(atomic({ op: 'page.set', nodeId: other.id }, update(text.id, { name: text.name }), FAILS));
    honest(result, fake, before, wait);
    assert.equal(fake.document().get(text.id).autoRename, false, 'it is back');
    assert.equal(result.rolledBack, false, wait); assert.deepEqual(result.leftovers, wait === 'getNodeByIdAsync' ? [{ id: text.id, kind: 'changed' }] : [], 'after the comparison only the mark tells'); assert.equal(result.recovery, SPLIT, wait);
  }
});

// --- a drag in progress ---
// Figma ends no step for a drag that is still held, so nothing the plugin can do keeps it. This is why atomic is not the default.
test('a drag held at the moment of the rollback is taken back with the batch, and rolledBack true still holds for the document', async () => {
  const own = await open(), { run, figma, fake, mine, card, person, before } = own;
  meanwhile(figma, 'getNodeByIdAsync', failing(), () => fake.person(() => { mine.x = 77; }, { pending: true }));
  const result = await run(atomic(create('FRAME'), update(card.id, { name: 'x' }), FAILS));
  honest(result, fake, before); assert.equal(result.rolledBack, true); historyIsTheirs(own);
});

// --- the mark itself ---
test('plugin data that throws, at whatever mark, never hides the error of the batch and never gives a wrong rolledBack true', async () => {
  let thrown = 0, restored = 0;
  for (const undo of MODES) for (const member of ['getPluginData', 'setPluginData']) for (const once of [true, false]) for (const fails of [true, false]) for (let nth = 1; ; nth++) {
    const { run, figma, fake, text, box, before } = await open(undo), label = JSON.stringify({ undo, member, once, fails, nth }); let calls = 0, threw = false, last = false;
    replace(figma.root, member, original => (...args) => { last = ++calls === nth || calls > nth && !once; if (last) { threw = true; throw new Error('NO DATA'); } return original(...args); });
    const result = await run(atomic(create('FRAME', { props: { width: 5 } }), update(text.id, { name: text.name }), update(box.id, { x: 5, opacity: 0.5 }), ...(fails ? [FAILS] : [])));
    if (!threw) { assert.ok(nth > 6, label); break; } // Past the last mark.
    thrown++;
    if (nth === 1) { // The mark of the start: the batch does not begin.
      assert.match(result.error, /NO DATA/, label); assert.equal(result.failedIndex, 0, label); assert.ok(!result.rolledBack, label); assert.ok(same(fake.document(), before), label);
    } else if (fails) {
      assert.match(result.error, /Expected page/, label); assert.equal(result.mayHaveChanges, !result.rolledBack, label); assert.ok(!('recovery' in result), label + ': nobody edited the document');
      if (result.rolledBack) { restored++; assert.ok(same(fake.document(), before), label); } else if (undo === 'works' && once && nth < calls - 2) assert.fail(label + ': one look less costs nothing else');
    } else { assert.equal(result.ok, true, label); assert.deepEqual(result.warnings, member === 'getPluginData' && last ? UNDONE : undefined, label); }
  }
  assert.ok(thrown > 100, String(thrown)); assert.ok(restored > 5, String(restored));
});

test('the mark of a batch that never finished does not disturb the next one', async () => {
  const own = await open(), { figma, fake, run, card } = own, wait = figma.getNodeByIdAsync; let looks = 0, stuck;
  const reached = new Promise(resolve => { stuck = resolve; });
  replace(figma, 'getNodeByIdAsync', original => id => { if (id !== FAILS.nodeId || ++looks !== 2) return original(id); stuck(); return new Promise(() => {}); });
  run(atomic(create('FRAME'), FAILS)); await reached;
  replace(figma, 'getNodeByIdAsync', () => wait);
  figma.commitUndo();
  await new Promise(resolve => setTimeout(resolve, 5)); // The plugin is opened again: its counter starts over, the time does not.
  const next = loadPlugin(fake), before = fake.document(), stale = marks(fake);
  assert.equal(Object.keys(stale).length, 1);
  for (let i = 0; i < 2; i++) {
    const result = await next.run(atomic(create('FRAME'), update(card.id, { name: 'x' }), FAILS));
    honest(result, fake, before); assert.equal(result.rolledBack, true);
  }
  assert.deepEqual(Object.keys(await next.run(atomic(create('FRAME')))), ['ok', 'data', 'refs']);
  assert.deepEqual(marks(fake), stale); fake.personUndo(); assert.ok(same(fake.document(), before));
});

test('reads inside an atomic batch show what they show without atomic', async () => {
  const seen = [];
  for (const how of [true, false]) {
    const { run, figma, box } = await open(), page = figma.currentPage.id;
    seen.push(await run({ ...atomic(update(box.id, { name: 'q' }), { op: 'context' }, { op: 'document' }, { op: 'tree' }, { op: 'find', type: 'RECTANGLE' }, { op: 'get', nodeId: page }, { op: 'get', nodeId: page, raw: true, depth: 3 }), atomic: how }));
  }
  assert.equal(seen[0].ok, true, seen[0].error); assert.deepEqual(seen[0], seen[1]);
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

test('undo that leaves the automatic name of a text off is not called a rollback', async () => {
  const { run, fake, text, before } = await open('partial'), result = await run(atomic(update(text.id, { name: text.name }), FAILS));
  honest(result, fake, before); assert.equal(result.rolledBack, false); assert.deepEqual(result.leftovers, [{ id: text.id, kind: 'changed' }]);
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
  replace(unread.figma, 'getNodeByIdAsync', original => async id => { if (id === unread.card.id && ++looks === 2) throw new Error('not now'); return original(id); });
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
  honest(result, fake, before); assert.match(result.error, /Expected page/); assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'changed' }]);
  let broken = false;
  replace(figma, 'triggerUndo', () => () => { broken = true; });
  replace(figma, 'getNodeByIdAsync', original => async id => { if (broken) throw new Error('gone'); return original(id); });
  result = await run(atomic(update(card.id, { name: 'y' }), FAILS));
  honest(result, fake, before); assert.match(result.error, /Expected page/); assert.deepEqual(result.leftovers, [{ id: card.id, kind: 'unchecked' }]);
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
const RUNS = 1000; // Of each kind: about 9 s together.
/** One batch and what the person does meanwhile, all from this seed. `pressing` false: the same person, without the presses of Undo and Redo. */
async function play(seed, { merged, presses, pressing = true }) {
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; }, pick = list => list[rnd(list.length)];
  const own = await open('works', merged), { fake, figma, run, person, card, title, box, text, mine } = own, refs = []; let other, ink, tokens, tone;
  person(() => {
    other = figma.createPage(); ink = figma.createPaintStyle(); ink.name = 'Ink'; tokens = figma.variables.createVariableCollection('Tokens');
    tone = figma.variables.createVariable('tone', tokens, 'COLOR'); tone.setValueForMode(tokens.defaultModeId, { r: 1, g: 0, b: 0, a: 1 });
  });
  for (let x = 2; x <= 9; x++) person(() => { mine.x = x; }); // So that their own Undo never reaches further.
  const ref = () => { refs.push('r' + refs.length); return refs.at(-1); }, any = () => refs.length && rnd(2) ? '$' + pick(refs) : pick([card, title, box]).id;
  const make = [
    () => create('FRAME', { ref: ref() }), () => create('RECTANGLE', { parentId: card.id, ref: ref() }),
    () => update(any(), { name: pick(['Card', 'x', 'Box']) }), () => update(any(), { opacity: pick([1, 0.5]) }), () => update(text.id, { name: pick([text.name, 't']) }), () => update(any(), { x: 3, fillStyleId: ink.id }), () => update(any(), { opacity: 0.5, fills: [tone.id], strokes: [tone.id] }),
    () => update(any(), { width: pick([100, 50]) }), () => update(any(), { layoutSizingVertical: 'FILL' }), () => update(any(), {}, { parentId: any() }),
    () => update(any(), {}, { parentId: figma.currentPage.id, index: rnd(3) }), () => remove(any()), () => ({ op: 'node.group', nodeIds: [any()], ref: ref() }),
    () => ({ op: 'node.flatten', nodeIds: [any()], ref: ref() }), () => ({ op: 'node.ungroup', nodeId: any() }), () => ({ op: 'node.clone', nodeId: any(), ref: ref() }),
    () => ({ op: 'component.fromNode', nodeId: any(), ref: ref() }), () => ({ op: 'page.set', nodeId: other.id }), () => ({ op: 'selection.set', nodeIds: [] }), () => ({ op: 'get', nodeId: any() }),
    () => ({ op: 'style.upsert', kind: 'PAINT', name: pick(['Ink', 'New']), props: { description: pick(['', 'd']) } }), () => ({ op: 'variable.upsert', collectionId: tokens.id, name: 'gap', type: 'FLOAT', value: pick([1, 2]) }),
    () => ({ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 5, fontSize: pick([12, 20]) }, { start: 2, end: 8, fontName: { family: 'Inter', style: 'Bold' } }] })
  ];
  const commands = Array.from({ length: 1 + rnd(5) }, () => pick(make)());
  if (rnd(presses ? 2 : 8)) commands.push(pick([FAILS, update(any(), { opacity: 5 }), update(text.id, { fontName: MISSING })]));
  const page = figma.currentPage, acts = new Map(Array.from({ length: rnd(presses ? 7 : 3) }, () => [1 + rnd(presses ? 25 : 45), [pick(presses ? ['nudge', 'undo', 'redo', 'page'] : ['nudge', 'nudge', 'box']), pick([page, other])]]));
  const before = fake.document(), log = [], root = () => JSON.stringify(marks(fake)); let waits = 0, lost = false, unsure = false;
  for (const [target, name] of [[figma, 'getNodeByIdAsync'], [figma, 'getStyleByIdAsync'], [figma, 'loadFontAsync'], [figma.variables, 'getVariableByIdAsync']]) replace(target, name, original => async value => {
    const [act, to] = acts.get(++waits) || [], [node, key] = act !== 'box' || box.removed ? [mine, 'x'] : [box, 'y'], was = root();
    if (act === 'undo') { if (pressing) fake.personUndo(); } else if (act === 'redo') { if (pressing) fake.personRedo(); } else if (act === 'page') await figma.setCurrentPageAsync(to); else if (act) person(() => { node[key] = 100 + waits; });
    if (act) {
      // An Undo that took a mark took a part of the batch with it. After a Redo that brought one back, either answer is right.
      if (root() !== was) { if (act === 'undo') lost = true; else unsure = true; }
      before.get(node.id).props[key] = node[key]; // What they did belongs to the document that has to come back.
      log.push([act, waits, name, value]);
    }
    return original(value);
  });
  const result = await run(atomic(...commands));
  return { ...own, before, commands, log, lost, unsure, result, seed, after: fake.document(), pressed: log.some(([act]) => act === 'undo' || act === 'redo') };
}
both(`${RUNS} random batches`, async (merged, t) => {
  let seed = merged ? 2 : 1; const tally = { restored: 0, 'restored, person acted': 0, split: 0, succeeded: 0, 'pressed Undo or Redo': 0, 'warned of Undo': 0, 'same as its twin': 0 };
  for (let i = 0; i < RUNS; i++) {
    // In every other batch the person presses Undo and Redo as well, and touches only "mine", so that what they did is known.
    const how = { merged, presses: i % 2 }, start = seed, played = await play(start, how), { fake, mine, before, after, commands, log, lost, unsure, result, pressed } = played, label = JSON.stringify({ merged, start, commands, log, result }); seed = played.seed;
    if (pressed) tally['pressed Undo or Redo']++;
    const kept = node => !after.has(node.id) || ['x', 'y'].every(key => after.get(node.id).props[key] === before.get(node.id).props[key]);
    if (log.length) assert.ok(kept(mine), 'a step of the person is gone: ' + label);
    if (result.ok) {
      assert.equal(marks(fake), undefined, label); tally.succeeded++;
      if (!unsure) assert.deepEqual(result.warnings, lost ? UNDONE : undefined, label); if (result.warnings) tally['warned of Undo']++;
      if (pressed && !result.warnings) { // Told by the document alone, not by the mark: without the presses the same batch builds the same.
        const twin = await play(start, { ...how, pressing: false });
        assert.ok(twin.result.ok && drawn(fake, mine.id) === drawn(twin.fake, mine.id), 'a part of the batch is gone, and nothing says so: ' + label); tally['same as its twin']++;
      }
      if (!log.length && !same(after, before)) { fake.personUndo(); assert.ok(same(fake.document(), before), 'more than one step: ' + label); }
      continue;
    }
    honest(result, fake, before, label);
    if (!log.length) assert.equal(result.rolledBack, true, label);
    tally[result.rolledBack ? log.length ? 'restored, person acted' : 'restored' : 'split']++;
    if (result.rolledBack && !log.length) { fake.personUndo(); assert.equal(mine.x, 8, 'the last step is not theirs: ' + label); }
  }
  t.diagnostic(JSON.stringify(tally));
  for (const [name, count] of Object.entries(tally)) assert.ok(count > RUNS / (['warned of Undo', 'same as its twin'].includes(name) ? 200 : 30), `${name}: only ${count}`);
});
test('the check after a rollback asks Figma for no node that the batch made', async () => {
  // Seen in live Figma: asking for a node that an undo took away costs a third of a second, so a batch of 480 new nodes took two minutes to roll back.
  const asked = [];
  for (const rows of [3, 40]) {
    const { fake, figma, run, before } = await open('works');
    let lookups = 0;
    replace(figma, 'getNodeByIdAsync', original => id => { lookups++; return original(id); });
    const children = Array.from({ length: rows }, (_, i) => ({ kind: 'TEXT', props: { characters: 'Row ' + i } }));
    const result = await run(atomic(create('FRAME', { ref: 'card', children }), create('RECTANGLE', { ref: 'box' }), FAILS));
    honest(result, fake, before, rows + ' rows');
    assert.equal(result.rolledBack, true, rows + ' rows');
    asked.push(lookups);
  }
  assert.equal(asked[1], asked[0], 'the number of questions to Figma grows with the number of nodes made');
});

test('a failed batch without atomic asks Figma for none of the refs it made, and names only living nodes', async () => {
  const asked = [];
  for (const rows of [3, 40]) {
    const { figma, run } = await open();
    let lookups = 0;
    replace(figma, 'getNodeByIdAsync', original => id => { lookups++; return original(id); });
    const children = Array.from({ length: rows }, (_, i) => ({ kind: 'RECTANGLE', ref: 'row' + i }));
    const { ok, error, refs } = await run({ op: 'batch', commands: [create('RECTANGLE', { ref: 'box' }), create('FRAME', { ref: 'card', children: [...children, { kind: 'TEXT', props: { fontName: MISSING } }] })] });
    asked.push(lookups);
    assert.equal(ok, false); assert.match(error, /Missing/); assert.deepEqual(Object.keys(refs), ['box'], rows + ' rows');
    assert.equal((await figma.getNodeByIdAsync(refs.box)).type, 'RECTANGLE');
  }
  assert.equal(asked[1], asked[0], 'the number of questions to Figma grows with the number of refs');
});
