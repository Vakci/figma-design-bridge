// The documentation cannot go stale in silence: its operation names and its JSON examples are checked against the plugin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const plugin = loadPlugin(createFake()), OPERATIONS = [...plugin.evaluate('Object.keys(OPERATIONS)')], READS = plugin.evaluate('READ_OPS');
/** The names in the first column of every operation table, without markup. */
const listed = text => [...text.matchAll(/\n\| Operation \|.*\n\|[ |-]+\n((?:\|.*\n)+)/g)].flatMap(([, rows]) => rows.trim().split('\n')).flatMap(row => row.split('|')[1].replace(/[`*]/g, '').split(',').map(name => name.trim()));
/** Every JSON example with an op: the fenced blocks, and the pieces of code inside a line. */
const examples = text => [...text.matchAll(/```json\n([\s\S]*?)```/g), ...text.replace(/```[\s\S]*?```/g, '').matchAll(/`(\{"op":[^`]*)`/g)].map(([, source]) => JSON.parse(source)).filter(value => value.op);

test('the skill names every operation that changes a document, and no other', () => {
  assert.deepEqual(listed(read('skill/SKILL.md')).sort(), OPERATIONS.filter(name => !READS.has(name)).sort());
});

test('the operation reference of the README names every operation of the plugin, and no other', () => {
  assert.deepEqual(listed(read('README.md')).sort(), OPERATIONS.toSorted());
});

for (const [path, least] of [['README.md', 1], ['skill/SKILL.md', 2], ['skill/recipes.md', 1]]) {
  test('the plugin accepts every JSON example in ' + path, () => {
    const commands = examples(read(path));
    assert.ok(commands.length >= least, commands.length + ' found');
    // Only what validate() refuses is an error of the text: whether an ID exists is up to the document.
    for (const command of commands) assert.doesNotThrow(() => plugin.evaluate('validate')(command.op === 'batch' ? command.commands : [command]), JSON.stringify(command));
  });
}

test('the first batch in the skill and in the README builds a card in an empty document', async () => {
  for (const path of ['skill/SKILL.md', 'README.md']) {
    const [card] = examples(read(path)), { ok, error, refs } = await loadPlugin(createFake()).run(card);
    assert.equal(ok, true, path + ': ' + error); assert.ok(refs.card);
  }
});
