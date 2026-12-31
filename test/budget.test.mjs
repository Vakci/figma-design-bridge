// What an agent reads and writes for the starter document, in bytes of the CLI's own output. The limits come from the
// 0.2.0 answers in CHANGELOG.md, "Baseline 0.2.0"; the measured figures stand next to them. Raising a limit needs a reason there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFake, fromRaw, loadPlugin } from './fake-figma.mjs';
import { openCli, TARGET } from './open-cli.mjs';
import { openPanel, png } from './open-panel.mjs';

const path = name => fileURLToPath(new URL(name, import.meta.url)), json = name => JSON.parse(readFileSync(path(name), 'utf8'));
const screen = json('fixtures/starter-screen-raw.json'), handoff = json('fixtures/starter-handoff-0.2.0.json'), before = json('fixtures/starter-run-0.2.0.json');
const starter = json('../examples/starter.json');
const bytes = value => Buffer.byteLength(value);
/** Runs one command against `fake` and gives what a terminal shows. */
async function printed(t, fake, ...args) {
  const { cli } = await openCli(t, loadPlugin(fake).run), { code, out, err } = await cli([...args, '--target', TARGET]);
  assert.equal(code, 0, out + err);
  return out;
}
function within(name, measured, limit) { assert.ok(measured <= limit, `${name}: ${measured} bytes, the limit is ${limit}`); }

test('the answer to the starter batch: at most 8% of 0.2.0', async t => {
  let out = await printed(t, createFake(), 'run', path('../examples/starter.json'));
  // The IDs of the fake are as long as Figma's, but count with the ones Figma gave.
  const { refs } = JSON.parse(out);
  assert.deepEqual(Object.keys(refs), Object.keys(before.refs));
  for (const [ref, id] of Object.entries(refs)) out = out.replaceAll(`"${id}"`, `"=${before.refs[ref]}"`);
  within('answer', bytes(out.replaceAll('"=', '"')), 1723);
});

test('the skill: at most 8 KB', () => { within('skill', bytes(readFileSync(path('../skill/SKILL.md'))), 8192); });

test('the starter batch itself, written without indentation', () => { within('request', bytes(JSON.stringify(starter)), 6100); });

test('the answer to a starter batch that was taken back: at most 400 bytes', async t => {
  const { run } = loadPlugin(createFake()), commands = [...starter.commands.slice(0, -1), { op: 'page.set', nodeId: '0:0' }];
  const result = await run({ ...starter, atomic: true, commands });
  assert.equal(result.rolledBack, true); assert.equal(result.failedIndex, commands.length - 1);
  t.diagnostic(bytes(JSON.stringify(result)) + ' bytes'); within('answer', bytes(JSON.stringify(result)), 400);
});

test('get of the starter screen: at most 20% of 0.2.0 and 305 bytes per node', async t => {
  const out = await printed(t, fromRaw(screen, { handoff }), 'get', screen.id), count = node => 1 + (node.children || []).reduce((sum, child) => sum + count(child), 0);
  const nodes = count(JSON.parse(out));
  assert.equal(nodes, 16);
  t.diagnostic(bytes(out) + ' bytes'); within('get', bytes(out), 4880); within('get per node', bytes(out) / nodes, 305);
});

test('tree of the starter screen: at most 120 bytes per node', async t => {
  const out = await printed(t, fromRaw(screen, { handoff }), 'tree', screen.id), nodes = out.trimEnd().split('\n').length;
  assert.equal(nodes, 18);
  within('tree per node', bytes(out) / nodes, 120);
});

test('colors of the starter screen', async t => {
  const out = await printed(t, fromRaw(screen, { handoff }), 'colors', screen.id);
  t.diagnostic(bytes(out) + ' bytes'); within('colors', bytes(out), 728);
});

test('colors of the starter screen, one of them with all its nodes', async t => {
  const { colors } = JSON.parse(await printed(t, fromRaw(screen, { handoff }), 'colors', screen.id)), cut = colors.find(item => item.more);
  const out = await printed(t, fromRaw(screen, { handoff }), 'colors', screen.id, '--hex', cut.hex);
  assert.equal(JSON.parse(out).colors[0].nodes.length, 3 + cut.more);
  t.diagnostic(bytes(out) + ' bytes'); within('colors --hex', bytes(out), 228);
});

test('palette of a picture with six colours', async t => {
  const fake = createFake(), colors = [[244, 242, 236], [23, 33, 27], [228, 87, 46], [189, 251, 102], [122, 63, 242], [255, 200, 0]];
  openPanel(fake);
  const { cli, dir } = await openCli(t, loadPlugin(fake).run), path = join(dir, 'logo.png');
  writeFileSync(path, png(10, colors.flatMap((color, i) => Array([40, 20, 15, 12, 8, 5][i]).fill(color))));
  const { out } = await cli(['palette', path, '--target', TARGET]);
  assert.equal(JSON.parse(out).colors.length, 6);
  within('palette', bytes(out), 216);
});

test('palette of a colour, all six harmonies', async t => {
  const out = await printed(t, createFake(), 'palette', '--base', 'F4B98F');
  assert.equal(Object.keys(JSON.parse(out).harmony).length, 7);
  t.diagnostic(bytes(out) + ' bytes'); within('palette --base', bytes(out), 520);
});

test('an exported picture costs at most 1.4 bytes on the wire per byte, plus 200, and the CLI prints its path', async t => {
  const fake = createFake(), node = fake.figma.createFrame(), picture = randomBytes(49081); // The size of the picture that took 171,400 bytes in 0.2.0.
  Object.defineProperty(node, 'exportAsync', { value: async () => Uint8Array.from(picture) });
  const { run } = loadPlugin(fake), { cli, dir, answers } = await openCli(t, run), path = join(dir, 'a.png');
  for (const command of ['export', 'preview']) assert.equal((await cli([command, node.id, path, '--target', TARGET])).out, path + '\n');
  assert.deepEqual(readFileSync(path), picture);
  assert.equal(answers.length, 2);
  for (const size of answers) within('export', size, 1.4 * picture.length + 200);
});

test('the starter batch builds the same document as the one 0.2.0 was measured with, its texts aside', async () => {
  async function build(batch) {
    const { run } = loadPlugin(createFake()), read = async command => { const { ok, error, data } = await run(command); assert.equal(ok, true, error); return JSON.parse(JSON.stringify(data)); };
    const { ok, error, refs } = await run(batch);
    assert.equal(ok, true, error);
    return { refs, screen: await read({ op: 'get', nodeId: refs.screen, depth: 5, raw: true }), buttons: await read({ op: 'get', nodeId: refs.buttons, depth: 5, raw: true }), styles: await read({ op: 'styles' }), variables: await read({ op: 'variables' }), selection: await read({ op: 'selection' }) };
  }
  const old = json('fixtures/starter-batch-0.2.0.json');
  assert.equal(bytes(JSON.stringify(old)), 7041);
  // The starter is in English now and the recording stays as it was measured, so it is built with today's texts.
  const texts = /(?<="characters":)"(?:[^"\\]|\\.)*"/g, copy = JSON.stringify(starter).match(texts);
  const reworded = JSON.parse(JSON.stringify(old).replace(texts, () => copy.shift()));
  assert.equal(copy.length, 0);
  assert.deepEqual(await build(starter), await build(reworded));
});
