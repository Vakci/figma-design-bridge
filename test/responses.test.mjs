// What every mutating operation answers: the id and what only that operation knows, or one compact node on request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { examples } from './operations.mjs';

test('every mutating operation returns only its short result', async () => {
  const { plugin, made } = await examples();
  const source = readFileSync(new URL('../plugin/code.js', import.meta.url), 'utf8');
  const reads = plugin.evaluate('[...READ_OPS]'), known = [...source.matchAll(/case '([a-z]+(?:\.[a-zA-Z]+)*)'/g)].map(match => match[1]).filter(op => !reads.includes(op));
  assert.deepEqual([...new Set(made.map(([command]) => command.op))].sort(), known.sort(), 'every operation has an example');
  for (const [command, expected] of made) {
    const { ok, error, data } = await plugin.run(command);
    assert.equal(ok, true, `${command.op}: ${error}`);
    if (typeof expected === 'function') expected(data);
    else if (expected) assert.deepEqual(data, expected, command.op);
    else { assert.deepEqual(Object.keys(data), ['id'], command.op); assert.equal(typeof data.id, 'string'); }
  }
});

test('"return": "node" gives the compact node instead', async () => {
  const { plugin, made } = await examples();
  const others = ['style.upsert', 'collection.upsert', 'variable.upsert', 'collection.mode', 'style.delete', 'variable.delete', 'collection.delete'];
  for (const [command] of made) {
    const { ok, error, data } = await plugin.run({ ...command, return: 'node' });
    assert.equal(ok, true, `${command.op}: ${error}`);
    if (others.includes(command.op)) { assert.ok(data.id && !('type' in data), command.op + ' has no node to return'); continue; }
    for (const node of [data].flat()) {
      assert.ok(node.id && node.type && node.name, command.op);
      assert.ok(!('visible' in node) && !('absoluteBoundingBox' in node), command.op + ' is compact');
    }
    if (command.op === 'node.update') assert.equal(data.x, 5);
    if (command.op === 'node.delete') assert.equal(data.type, 'RECTANGLE');
    if (command.op === 'component.property') assert.match(data.propertyName, /^On#/);
    if (command.op === 'selection.set' || command.op === 'node.ungroup') assert.equal(data.length, 2);
  }
  const before = await plugin.run({ op: 'document' });
  const refused = await plugin.run({ op: 'node.create', kind: 'FRAME', return: 'raw' });
  assert.match(refused.error, /return can only be "node"/); assert.equal(refused.mayHaveChanges, false);
  assert.equal((await plugin.run({ op: 'document' })).data.nodes.length, before.data.nodes.length);
});

test('a batch returns refs and short results; a failed one lists the short results of what ran', async () => {
  const plugin = loadPlugin(createFake());
  const create = ref => ({ op: 'node.create', kind: 'FRAME', ref });
  const done = await plugin.run({ op: 'batch', commands: [create('a'), { ...create('b'), return: 'node' }] });
  assert.deepEqual(Object.keys(done).sort(), ['data', 'ok', 'refs']);
  assert.deepEqual(done.data[0], { id: done.refs.a }); assert.equal(done.data[1].type, 'FRAME');
  const failed = await plugin.run({ op: 'batch', commands: [create('a'), create('b'), { op: 'node.update', nodeId: '9:9' }] });
  assert.equal(failed.ok, false); assert.equal(failed.failedIndex, 2);
  assert.deepEqual(failed.completed, [{ id: failed.refs.a }, { id: failed.refs.b }]);
});

test('the starter batch answers with one short result per command', async () => {
  const starter = JSON.parse(readFileSync(new URL('../examples/starter.json', import.meta.url), 'utf8'));
  const result = await loadPlugin(createFake()).run(starter);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.data.length, starter.commands.length);
  for (const item of result.data) assert.equal(Object.keys(item).length, 1);
});
