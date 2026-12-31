// Shared by the tests that go through every mutating operation.
import assert from 'node:assert/strict';
import { createFake, loadPlugin } from './fake-figma.mjs';

const PNG = 'iVBORw==';

/** One example per mutating operation, on a document prepared so that each one succeeds. A test keeps the list complete. */
export async function examples(options) {
  const fake = createFake(options), { figma } = fake, plugin = loadPlugin(fake);
  const frame = () => figma.createFrame(), box = () => figma.createRectangle(), made = [];
  await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
  const text = figma.createText(); text.characters = 'Hello world';
  const [one, two] = ['A', 'B'].map(name => { const component = figma.createComponent(); component.name = 'Kind=' + name; return component; });
  const single = figma.createComponent(), instance = single.createInstance();
  const label = single.addComponentProperty('Label', 'TEXT', 'x');
  const collection = figma.variables.createVariableCollection('Tokens'), gap = figma.variables.createVariable('gap', collection, 'FLOAT');
  gap.setValueForMode(collection.defaultModeId, 8);
  const add = (command, expected) => made.push([command, expected]);
  const other = figma.createComponent(), swapped = single.createInstance(), detached = single.createInstance(), [old, unused] = ['Old', 'Unused'].map(name => single.addComponentProperty(name, 'TEXT', 'x'));
  const ink = figma.createPaintStyle(), spare = figma.variables.createVariableCollection('Spare'), lone = figma.variables.createVariable('lone', collection, 'FLOAT');
  ink.name = 'Ink'; figma.variables.createVariable('gone', spare, 'FLOAT');
  const page = figma.currentPage, doomed = box(), updated = box(), bound = frame(), pair = [box(), box()], group = figma.group([box(), box()], page), kids = group.children.map(n => n.id);
  add({ op: 'node.create', kind: 'RECTANGLE' });
  add({ op: 'image.create', data: PNG });
  add({ op: 'svg.create', svg: '<svg></svg>' });
  add({ op: 'component.fromNode', nodeId: frame().id });
  add({ op: 'node.update', nodeId: updated.id, props: { x: 5 } }, { id: updated.id });
  add({ op: 'node.delete', nodeId: doomed.id, confirm: true }, { id: doomed.id });
  add({ op: 'node.clone', nodeId: updated.id });
  add({ op: 'component.instance', componentId: single.id });
  add({ op: 'component.variants', componentIds: [one.id, two.id] });
  add({ op: 'component.property', nodeId: single.id, name: 'On', type: 'BOOLEAN', defaultValue: true }, data => { assert.deepEqual(Object.keys(data), ['id', 'propertyName']); assert.equal(data.id, single.id); assert.match(data.propertyName, /^On#/); });
  add({ op: 'component.property.update', nodeId: single.id, propertyName: old, name: 'New', defaultValue: 'y' }, data => { assert.deepEqual(Object.keys(data), ['id', 'propertyName']); assert.match(data.propertyName, /^New#/); });
  add({ op: 'component.property.delete', nodeId: single.id, propertyName: unused, confirm: true }, { id: single.id, propertyName: unused });
  add({ op: 'instance.swap', nodeId: swapped.id, componentId: other.id }, { id: swapped.id });
  add({ op: 'instance.detach', nodeId: detached.id });
  add({ op: 'instance.properties', nodeId: instance.id, properties: { [label]: 'Send' } }, { id: instance.id });
  add({ op: 'style.upsert', kind: 'TEXT', name: 'Body' });
  add({ op: 'collection.upsert', name: 'Tokens' }, { id: collection.id });
  add({ op: 'variable.upsert', collectionId: collection.id, name: 'gap', type: 'FLOAT', value: 12 }, { id: gap.id });
  add({ op: 'collection.mode', collectionId: collection.id, modeId: 'Mode 1', name: 'Light' }, { id: collection.id, modeId: collection.defaultModeId });
  add({ op: 'style.delete', styleId: ink.id, confirm: true }, { id: ink.id, name: 'Ink' });
  add({ op: 'variable.delete', variableId: lone.id, confirm: true }, { id: lone.id, name: 'lone' });
  add({ op: 'collection.delete', collectionId: spare.id, confirm: true }, { id: spare.id, name: 'Spare', variables: 1 });
  add({ op: 'variable.bind', nodeId: bound.id, field: 'itemSpacing', variableId: gap.id }, { id: bound.id });
  add({ op: 'selection.set', nodeIds: [bound.id, updated.id] }, { ids: [bound.id, updated.id] });
  add({ op: 'node.group', nodeIds: [pair[0].id] });
  add({ op: 'node.flatten', nodeIds: [box().id] });
  add({ op: 'node.boolean', operation: 'UNION', nodeIds: [box().id, box().id] });
  add({ op: 'node.ungroup', nodeId: group.id }, { id: group.id, childIds: kids });
  add({ op: 'text.range', nodeId: text.id, ranges: [{ start: 0, end: 5, fontSize: 20 }] }, { id: text.id });
  add({ op: 'page.create', name: 'Second' });
  add({ op: 'page.update', nodeId: page.id, name: 'Home' }, { id: page.id });
  add({ op: 'page.set', nodeId: page.id }, { id: page.id });
  return { fake, plugin, made };
}
