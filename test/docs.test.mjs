// The documentation cannot go stale in silence: its operation names and its JSON examples are checked against the plugin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const plugin = loadPlugin(createFake()), OPERATIONS = [...plugin.evaluate('Object.keys(OPERATIONS)')], READS = plugin.evaluate('READ_OPS');
/** The first cell of each row in the table below a column title, without markup. */
const firstCells = (text, title) => text.match(new RegExp(`\\n\\| ${title} \\|.*\\n\\|[ |-]+\\n((?:\\|.*\\n)+)`))[1].trim().split('\n').flatMap(row => row.split('|')[1].replace(/[`*]/g, '').split(',').map(name => name.trim()));
/** Every JSON example with an op: the fenced blocks, and the pieces of code inside a line. */
const examples = text => [...text.matchAll(/```json\n([\s\S]*?)```/g), ...text.replace(/```[\s\S]*?```/g, '').matchAll(/`(\{"op":[^`]*)`/g)].map(([, source]) => JSON.parse(source)).filter(value => value.op);

test('the skill names every operation that changes a document, and no other', () => {
  assert.deepEqual(firstCells(read('skill/SKILL.md'), 'Operation').sort(), OPERATIONS.filter(name => !READS.has(name)).sort());
});

for (const [path, least] of [['skill/SKILL.md', 2], ['skill/recipes.md', 1]]) {
  test('the plugin accepts every JSON example in ' + path, () => {
    const commands = examples(read(path));
    assert.ok(commands.length >= least, commands.length + ' found');
    // Only what validate() refuses is an error of the text: whether an ID exists is up to the document.
    for (const command of commands) assert.doesNotThrow(() => plugin.evaluate('validate')(command.op === 'batch' ? command.commands : [command]), JSON.stringify(command));
  });
}

test('the batch in the skill builds a card in an empty document', async () => {
  const [card] = examples(read('skill/SKILL.md')), { ok, error } = await loadPlugin(createFake()).run(card);
  assert.equal(ok, true, error);
});
