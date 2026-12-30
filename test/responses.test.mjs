// What every mutating operation answers: the id and what only that operation knows, or one compact node on request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFake, loadPlugin } from './fake-figma.mjs';

const PNG = [137, 80, 78, 71];

/** One example per mutating operation, on a document prepared so that each one succeeds. */
async function examples() {
  const fake = createFake(), { figma } = fake, plugin = loadPlugin(fake);
  const frame = () => figma.createFrame(), box = () => figma.createRectangle(), made = [];
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const text = figma.createText(); text.characters = 'Hello world';
  const [one, two] = ['A', 'B'].map(name => { const component = figma.createComponent(); component.name = 'Kind=' + name; return component; });
  const single = figma.createComponent(), instance = single.createInstance();
  const label = single.addComponentProperty('Label', 'TEXT', 'x');
  const collection = figma.variables.createVariableCollection('Tokens'), gap = figma.variables.createVariable('gap', collection, 'FLOAT');
  gap.setValueForMode(collection.defaultModeId, 8);
  const add = (command, expected) => made.push([command, expected]);
  const page = figma.currentPage, doomed = box(), updated = box(), bound = frame(), pair = [box(), box()], group = figma.group([box(), box()], page), kids = group.children.map(n => n.id);
  add({ op: 'node.create', kind: 'RECTANGLE' });
  add({ op: 'image.create', bytes: PNG });
  add({ op: 'svg.create', svg: '<svg></svg>' });
  add({ op: 'component.fromNode', nodeId: frame().id });
  add({ op: 'node.update', nodeId: updated.id, props: { x: 5 } }, { id: updated.id });
  add({ op: 'node.delete', nodeId: doomed.id, confirm: true }, { id: doomed.id });
  add({ op: 'node.clone', nodeId: updated.id });
  add({ op: 'component.instance', componentId: single.id });
  add({ op: 'component.variants', componentIds: [one.id, two.id] });
  add({ op: 'component.property', nodeId: single.id, name: 'On', type: 'BOOLEAN', defaultValue: true }, data => { assert.deepEqual(Object.keys(data), ['id', 'propertyName']); assert.equal(data.id, single.id); assert.match(data.propertyName, /^On#/); });
  add({ op: 'instance.properties', nodeId: instance.id, properties: { [label]: 'Send' } }, { id: instance.id });
  add({ op: 'style.upsert', kind: 'TEXT', name: 'Body' });
  add({ op: 'collection.upsert', name: 'Tokens' }, { id: collection.id });
  add({ op: 'variable.upsert', collectionId: collection.id, name: 'gap', type: 'FLOAT', value: 12 }, { id: gap.id });
  add({ op: 'variable.bind', nodeId: bound.id, field: 'itemSpacing', variableId: gap.id }, { id: bound.id });
  add({ op: 'selection.set', nodeIds: [bound.id, updated.id] }, { ids: [bound.id, updated.id] });
  add({ op: 'node.group', nodeIds: [pair[0].id] });
  add({ op: 'node.flatten', nodeIds: [box().id] });
  add({ op: 'node.boolean', operation: 'UNION', nodeIds: [box().id, box().id] });
  add({ op: 'node.ungroup', nodeId: group.id }, { id: group.id, childIds: kids });
  add({ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 5, fontSize: 20 }] }, { id: text.id });
  add({ op: 'page.create', name: 'Second' });
  add({ op: 'page.set', nodeId: page.id }, { id: page.id });
  return { fake, plugin, made };
}

test('every mutating operation returns only its short result', async () => {
  const { plugin, made } = await examples();
  const source = readFileSync(new URL('../plugin/code.js', import.meta.url), 'utf8');
  const reads = plugin.evaluate('[...READ_OPS]'), known = [...source.matchAll(/case '([a-z]+(?:\.[a-zA-Z]+)?)'/g)].map(match => match[1]).filter(op => !reads.includes(op));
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
  const others = ['style.upsert', 'collection.upsert', 'variable.upsert'];
  for (const [command] of made) {
    const { ok, error, data } = await plugin.run({ ...command, return: 'node' });
    assert.equal(ok, true, `${command.op}: ${error}`);
    if (others.includes(command.op)) { assert.deepEqual(Object.keys(data), ['id'], command.op + ' has no node to return'); continue; }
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
