// What 0.3 adds to the operations: shapes, paths, instances of a set, properties of components, deletes, renames by id, modes and pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createFake, loadPlugin } from './fake-figma.mjs';

const smoke = JSON.parse(readFileSync(new URL('../examples/smoke.json', import.meta.url), 'utf8'));
const FAILS = { op: 'node.update', nodeId: '9:9' };
const batch = (...commands) => ({ op: 'batch', commands });
const clone = value => JSON.parse(JSON.stringify(value));
function open(options) {
  const fake = createFake(options), { run } = loadPlugin(fake);
  /** The data of a command that has to succeed. */
  const does = async command => { const { ok, error, data } = await run(command); assert.equal(ok, true, error); return clone(data); };
  /** The error of a command that has to fail and to leave the document alone. */
  const fails = async (command, message) => {
    const before = fake.document(), result = await run(command);
    assert.equal(result.ok, false, 'it was accepted'); assert.match(result.error, message); assert.ok(isDeepStrictEqual(fake.document(), before), 'something changed: ' + result.error);
    return result;
  };
  return { fake, figma: fake.figma, run, does, fails, get: (nodeId, fields) => does({ op: 'get', nodeId, depth: 0, fields }) };
}
/** Component set "Button" with Style=Primary|Secondary and Size=S|L, of which Secondary, L is missing; Primary, L is top left. */
function button(figma) {
  const made = {};
  for (const [key, name, x] of [['primary', 'Style=Primary, Size=S', 200], ['large', 'Style=Primary, Size=L', 0], ['secondary', 'Style=Secondary, Size=S', 400]]) {
    made[key] = figma.createComponent(); made[key].name = name; made[key].x = x;
  }
  made.set = figma.combineAsVariants(Object.values(made), figma.currentPage); made.set.name = 'Button';
  return made;
}
const mainOf = async (figma, id) => (await (await figma.getNodeByIdAsync(id)).getMainComponentAsync()).id;

// --- the smoke example ---
test('examples/smoke.json runs as one batch, uses everything that is new, and removes only what it made', async () => {
  const { fake, figma, does, run } = open({}), home = figma.currentPage;
  const kept = figma.createPaintStyle(), mine = figma.createRectangle(); kept.name = 'Mine';
  const before = fake.document(), data = await does(smoke);
  assert.equal(data.length, smoke.commands.length);
  for (const [id, state] of before) if (id !== '0:0') assert.deepEqual(fake.document().get(id), state, id);
  assert.equal((await figma.getLocalPaintStylesAsync()).length, 1); assert.equal((await figma.variables.getLocalVariableCollectionsAsync()).length, 0);
  assert.deepEqual(home.children.map(node => node.id), [mine.id]);
  const text = JSON.stringify(smoke);
  for (const word of ['POLYGON', 'STAR', 'vectorPaths', 'cornerSmoothing', 'arcData', 'pointCount', 'innerRadius', 'strokeMiterLimit', 'overflowDirection', 'counterAxisAlignContent', 'description', 'exportSettings', 'variant', 'values', 'codeSyntax',
    'instance.swap', 'instance.detach', 'component.property.update', 'component.property.delete', 'style.delete', 'variable.delete', 'collection.delete', 'collection.mode', 'page.update']) assert.ok(text.includes(`"${word}"`), word);
  const again = await run(smoke); assert.equal(again.ok, true, 'a second time: ' + again.error);
});

test('examples/smoke.json as an atomic batch that fails at its end is taken back', async () => {
  const { fake, figma, run } = open(); figma.createRectangle(); figma.commitUndo();
  const before = fake.document(), result = await run({ ...smoke, atomic: true, commands: [...smoke.commands, FAILS] });
  assert.equal(result.failedIndex, smoke.commands.length, result.error); assert.equal(result.rolledBack, true); assert.ok(isDeepStrictEqual(fake.document(), before));
});

// --- shapes and properties ---
test('the new properties are written and read back, and a compact read shows them only when they are set', async () => {
  const { figma, does, get } = open();
  const written = {
    POLYGON: { pointCount: 6, cornerSmoothing: 0.6 }, STAR: { pointCount: 8, innerRadius: 0.5 }, ELLIPSE: { arcData: { startingAngle: 0, endingAngle: 3, innerRadius: 0.5 } }, RECTANGLE: { strokeMiterLimit: 2, exportSettings: [{ format: 'PDF', suffix: '-x', contentsOnly: true }] },
    FRAME: { overflowDirection: 'BOTH', layoutMode: 'HORIZONTAL', counterAxisAlignContent: 'SPACE_BETWEEN', layoutWrap: 'WRAP' }, COMPONENT: { description: 'Main action' }
  };
  for (const [kind, props] of Object.entries(written)) {
    const plain = await does({ op: 'node.create', kind }), { id } = await does({ op: 'node.create', kind, props }), short = await get(id);
    for (const key of Object.keys(props)) assert.deepEqual(short[key], props[key], `${kind}.${key}`);
    for (const key of Object.keys(props).filter(name => !['pointCount', 'innerRadius'].includes(name))) assert.ok(!(key in await get(plain.id)), `${kind}.${key} at its default`);
    await does({ op: 'node.update', nodeId: id, props: Object.fromEntries(Object.keys(props).map(key => [key, short[key]])) });
  }
  assert.equal((await get(figma.createStar().id, ['pointCount', 'cornerSmoothing'])).cornerSmoothing, 0, 'a named field shows its default');
});

test('a raw read and a handoff name the rare properties only when they are set', async () => {
  const { figma, does } = open(), frame = figma.createFrame(), raw = await does({ op: 'get', nodeId: frame.id, raw: true });
  const rare = ['cornerSmoothing', 'strokeMiterLimit', 'overflowDirection', 'counterAxisAlignContent', 'exportSettings'];
  for (const key of rare) assert.ok(!(key in raw), key);
  assert.equal(raw.itemSpacing, 0, 'the others are all there');
  frame.cornerSmoothing = 0.6;
  assert.equal((await does({ op: 'get', nodeId: frame.id, raw: true })).cornerSmoothing, 0.6);
  assert.equal((await does({ op: 'handoff', nodeId: frame.id })).root.cornerSmoothing, 0.6);
});

test('a vector takes real paths, before its size, and shows them only when asked', async () => {
  const { does, get, fails } = open(), vectorPaths = [{ windingRule: 'EVENODD', data: 'M 0 100 L 100 100 L 50 0 Z' }];
  const { id } = await does({ op: 'node.create', kind: 'VECTOR', props: { width: 50, height: 40, vectorPaths } });
  const short = await get(id);
  assert.deepEqual([short.width, short.height], [50, 40]); assert.ok(!('vectorPaths' in short));
  assert.ok(!('vectorPaths' in await does({ op: 'get', nodeId: id, raw: true })));
  assert.deepEqual((await get(id, ['vectorPaths'])).vectorPaths, vectorPaths);
  assert.deepEqual((await get((await does({ op: 'node.create', kind: 'VECTOR', props: { vectorPaths } })).id)).height, 100);
  for (const data of ['M0 0 L 10 10', 'M 0,0 L 10,10', 'M 0 0 H 10', 'm 0 0 l 1 1', 'M 0 0  L 1 1', 'M 0 0 L 1']) await fails({ op: 'node.update', nodeId: id, props: { vectorPaths: [{ windingRule: 'NONZERO', data }] } }, /vectorPaths/);
});

test('values that Figma refuses for the new properties fail', async () => {
  const { figma, fails, get } = open(), star = figma.createStar(), frame = figma.createFrame(), ellipse = figma.createEllipse();
  for (const [node, props, message] of [
    [star, { pointCount: 2 }, /pointCount/], [star, { innerRadius: 1.5 }, /innerRadius/], [star, { cornerSmoothing: 2 }, /cornerSmoothing/], [ellipse, { arcData: { startingAngle: 0 } }, /arcData/], [ellipse, { pointCount: 5 }, /ELLIPSE does not support pointCount/],
    [frame, { counterAxisAlignContent: 'SPACE_BETWEEN' }, /wrap/], [frame, { overflowDirection: 'SCROLL' }, /overflowDirection/], [frame, { description: 'x' }, /FRAME does not support description/], [frame, { exportSettings: [{ format: 'GIF' }] }, /format/],
    [frame, { exportSettings: [{ format: 'SVG', constraint: { type: 'SCALE', value: 2 } }] }, /constraint/]
  ]) await fails({ op: 'node.update', nodeId: node.id, props }, message);
  assert.equal((await get(frame.id)).counterAxisAlignContent, undefined);
});

// --- instances ---
test('component.instance of a set takes the default variant, or the one with these values', async () => {
  const { figma, does, fails } = open(), { set, primary, large, secondary } = button(figma);
  const main = async variant => mainOf(figma, (await does({ op: 'component.instance', componentId: set.id, variant })).id);
  assert.equal(await main(undefined), large.id, 'top left');
  assert.equal(await main({ Size: 'S' }), primary.id, 'the rest as in the default');
  assert.equal(await main({ Style: 'Secondary' }), secondary.id, 'or else the first that fits');
  assert.equal(await main({ Style: 'Primary', Size: 'S' }), primary.id);
  const instance = variant => ({ op: 'component.instance', componentId: set.id, variant });
  const { error } = await fails(instance({ Style: 'Primary', Size: 'XL' }), /^No variant of "Button" has Style=Primary, Size=XL; there is Size: S, L; Style: Primary, Secondary$/);
  assert.ok(error.length < 200, error);
  await fails(instance({ Style: 'Secondary', Size: 'L' }), /No variant/); await fails(instance({ Colour: 'Red' }), /Style: /);
  await fails({ ...instance({ Size: 'S' }), componentId: primary.id }, new RegExp('variant needs the ID of a component set, here ' + set.id));
  for (const [variant, field] of [[{}, 'variant'], ['Large', 'variant'], [{ On: true }, 'variant.On']]) assert.equal((await fails(instance(variant), /needs/)).field, field);
});

test('a set with many values gives a short error', async () => {
  const { figma, fails } = open(), set = figma.combineAsVariants(Array.from({ length: 80 }, (_, i) => { const component = figma.createComponent(); component.name = 'Icon=some-long-icon-name-' + i; return component; }), figma.currentPage);
  assert.ok((await fails({ op: 'component.instance', componentId: set.id, variant: { Icon: 'x' } }, /…$/)).error.length < 400);
});

test('instance.swap changes the component and keeps the instance', async () => {
  const { figma, does, fails } = open(), { set, primary, secondary } = button(figma), instance = primary.createInstance(), holder = figma.createComponent();
  instance.x = 7;
  assert.deepEqual(await does({ op: 'instance.swap', nodeId: instance.id, componentId: secondary.id }), { id: instance.id });
  assert.equal(await mainOf(figma, instance.id), secondary.id); assert.equal(instance.x, 7);
  await does({ op: 'instance.swap', nodeId: instance.id, componentId: set.id, variant: { Size: 'S' } });
  assert.equal(await mainOf(figma, instance.id), primary.id);
  holder.appendChild(instance);
  await fails({ op: 'instance.swap', nodeId: instance.id, componentId: holder.id }, /itself/);
  await fails({ op: 'instance.swap', nodeId: holder.id, componentId: primary.id }, /Expected instance/); await fails({ op: 'instance.swap', nodeId: instance.id, componentId: figma.createFrame().id }, /Expected a COMPONENT/);
});

test('instance.detach gives a frame in the same place, also around a nested instance', async () => {
  const { figma, does, run, get } = open(), inner = figma.createComponent(), outer = figma.createComponent(), row = figma.createFrame();
  inner.appendChild(figma.createRectangle()); outer.appendChild(inner.createInstance());
  const instance = outer.createInstance(); row.appendChild(instance); row.appendChild(figma.createRectangle());
  const { ok, error, refs } = await run(batch({ op: 'instance.detach', nodeId: instance.id, ref: 'frame' }, { op: 'node.update', nodeId: '$frame', props: { name: 'Free' } }));
  assert.equal(ok, true, error);
  const frame = await figma.getNodeByIdAsync(refs.frame);
  assert.deepEqual([frame.type, frame.name, row.children[0].id], ['FRAME', 'Free', frame.id]);
  assert.equal(frame.children[0].type, 'INSTANCE'); assert.equal(frame.children[0].children.length, 1);
  const second = outer.createInstance(), { id } = await does({ op: 'instance.detach', nodeId: second.children[0].id });
  assert.equal((await get(id)).type, 'FRAME'); assert.equal((await figma.getNodeByIdAsync(id)).parent.type, 'FRAME', 'the instance around it went too');
});

test('an atomic batch records the instances around a detached layer', async () => {
  for (const undo of ['works', 'nothing']) {
    const { fake, figma, run } = open({ undo }), inner = figma.createComponent(), outer = figma.createComponent();
    outer.appendChild(inner.createInstance()); const instance = outer.createInstance(); figma.commitUndo();
    const before = fake.document(), result = await run({ ...batch({ op: 'instance.detach', nodeId: instance.children[0].id }, FAILS), atomic: true });
    assert.equal(result.rolledBack, undo === 'works', result.error);
    if (result.rolledBack) assert.ok(isDeepStrictEqual(fake.document(), before)); else assert.ok(result.leftovers.some(item => item.id === instance.id && item.kind === 'deleted'));
  }
});

// --- component properties ---
test('component.property.update renames, sets the default, and follows into layers and instances', async () => {
  const { figma, does, fails } = open(), component = figma.createComponent(), text = figma.createText(), key = component.addComponentProperty('Label', 'TEXT', 'Go');
  component.appendChild(text); text.componentPropertyReferences = { characters: key };
  const instance = component.createInstance(), update = more => ({ op: 'component.property.update', nodeId: component.id, propertyName: key, ...more });
  const { id, propertyName } = await does(update({ name: 'Caption', defaultValue: 'Send' }));
  assert.equal(id, component.id); assert.equal(propertyName, key.replace('Label', 'Caption'));
  assert.deepEqual(clone(component.componentPropertyDefinitions), { [propertyName]: { type: 'TEXT', defaultValue: 'Send' } });
  assert.equal(text.characters, 'Send'); assert.deepEqual(clone(text.componentPropertyReferences), { characters: propertyName }); assert.deepEqual(Object.keys(instance.componentProperties), [propertyName]);
  await fails(update({ name: 'x' }), /No property "Label#.*it has Caption#/);
  assert.equal((await does(update({ propertyName: 'Caption', name: 'Title' }))).propertyName, key.replace('Label', 'Title'), 'the name alone is enough');
  component.addComponentProperty('Title', 'TEXT', 'x'); await fails(update({ propertyName: 'Title', name: 'x' }), /More than one property "Title"/);
  for (const [more, field] of [[{}, 'name'], [{ name: '' }, 'name'], [{ defaultValue: 5 }, 'defaultValue'], [{ propertyName: undefined, name: 'x' }, 'propertyName']]) assert.equal((await fails(update(more), /needs/)).field, field);
});

test('a VARIANT property can be renamed, not deleted, and belongs to the set', async () => {
  const { figma, does, fails } = open(), { set, primary } = button(figma);
  assert.deepEqual(await does({ op: 'component.property.update', nodeId: set.id, propertyName: 'Size', name: 'Scale' }), { id: set.id, propertyName: 'Scale' });
  assert.equal(primary.name, 'Style=Primary, Scale=S');
  await fails({ op: 'component.property.update', nodeId: set.id, propertyName: 'Scal', name: 'x' }, /No property "Scal"/);
  await fails({ op: 'component.property.update', nodeId: set.id, propertyName: 'Scale', defaultValue: 'L' }, /VARIANT/);
  await fails({ op: 'component.property.delete', nodeId: set.id, propertyName: 'Scale', confirm: true }, /VARIANT/);
  await fails({ op: 'component.property.update', nodeId: primary.id, propertyName: 'Scale', name: 'x' }, new RegExp('component set, ' + set.id));
});

test('component.property.delete takes the property away from layers and instances', async () => {
  const { figma, does } = open(), component = figma.createComponent(), box = figma.createRectangle(), key = component.addComponentProperty('On', 'BOOLEAN', true);
  component.appendChild(box); box.componentPropertyReferences = { visible: key }; const instance = component.createInstance();
  assert.deepEqual(await does({ op: 'component.property.delete', nodeId: component.id, propertyName: key, confirm: true }), { id: component.id, propertyName: key });
  assert.deepEqual([component.componentPropertyDefinitions, instance.componentProperties, box.componentPropertyReferences].map(clone), [{}, {}, {}]);
});

// --- deletes ---
test('every delete needs confirm: true and says what it deleted', async () => {
  const { figma, does, fails } = open(), component = figma.createComponent(), key = component.addComponentProperty('Label', 'TEXT', 'x'), style = figma.createTextStyle();
  const collection = figma.variables.createVariableCollection('Tokens'), [gap, ink] = ['gap', 'ink'].map(name => figma.variables.createVariable(name, collection, 'FLOAT')); style.name = 'Body';
  for (const [command, data] of [
    [{ op: 'component.property.delete', nodeId: component.id, propertyName: key }, { id: component.id, propertyName: key }], [{ op: 'style.delete', styleId: style.id }, { id: style.id, name: 'Body' }],
    [{ op: 'variable.delete', variableId: gap.id }, { id: gap.id, name: 'gap' }], [{ op: 'collection.delete', collectionId: collection.id }, { id: collection.id, name: 'Tokens', variables: 1 }]
  ]) {
    for (const confirm of [undefined, false, 'true']) { const result = await fails({ ...command, confirm }, /confirm.*needs true/); assert.equal(result.field, 'confirm'); assert.equal(result.mayHaveChanges, false); }
    assert.deepEqual(await does({ ...command, confirm: true }), data);
    await fails({ ...command, confirm: true }, /not found|No property/i);
  }
  assert.equal(await figma.variables.getVariableByIdAsync(ink.id), null);
});

test('an atomic batch names what a delete, a mode or a page name left behind when undo does nothing', async () => {
  const { figma, run } = open({ undo: 'nothing' }), style = figma.createPaintStyle(), collection = figma.variables.createVariableCollection('A'), gone = figma.variables.createVariableCollection('B'), gap = figma.variables.createVariable('gap', gone, 'FLOAT');
  const { leftovers, rolledBack } = await run({ ...batch({ op: 'style.delete', styleId: style.id, confirm: true }, { op: 'collection.mode', collectionId: collection.id, modeId: 'Mode 1', name: 'Light' },
    { op: 'collection.delete', collectionId: gone.id, confirm: true }, { op: 'page.update', nodeId: figma.currentPage.id, name: 'Home' }, FAILS), atomic: true });
  assert.equal(rolledBack, false);
  assert.deepEqual(clone(leftovers), [{ id: style.id, kind: 'deleted' }, { id: collection.id, kind: 'changed' }, { id: gone.id, kind: 'deleted' }, { id: gap.id, kind: 'deleted' }, { id: figma.currentPage.id, kind: 'changed' }]);
});

// --- by id ---
test('an upsert by id renames and changes only what it is given', async () => {
  const { figma, does } = open(), collection = figma.variables.createVariableCollection('Tokens');
  const { id: style } = await does({ op: 'style.upsert', kind: 'PAINT', name: 'Ink', props: { paints: ['#172622'], description: 'Text' } });
  const { id: gap } = await does({ op: 'variable.upsert', collectionId: collection.id, name: 'gap', type: 'FLOAT', value: 8, description: 'Between', codeSyntax: { WEB: 'var(--gap)', iOS: 'gap' } });
  assert.deepEqual(await does({ op: 'style.upsert', id: style, name: 'Text/Ink' }), { id: style }); assert.deepEqual(await does({ op: 'variable.upsert', id: gap, name: 'Space/8' }), { id: gap }); assert.deepEqual(await does({ op: 'collection.upsert', id: collection.id, name: 'Base' }), { id: collection.id });
  assert.deepEqual((await does({ op: 'styles' })), [{ id: style, type: 'PAINT', name: 'Text/Ink', description: 'Text', paints: ['#172622'] }]);
  await does({ op: 'variable.upsert', id: gap, value: 12, description: '', codeSyntax: { WEB: null, ANDROID: null } });
  const { collections, variables: [variable] } = await does({ op: 'variables' });
  assert.equal(collections[0].name, 'Base'); assert.deepEqual(variable, { id: gap, name: 'Space/8', resolvedType: 'FLOAT', variableCollectionId: collection.id, valuesByMode: { [collection.defaultModeId]: 12 }, codeSyntax: { iOS: 'gap' } });
  await does({ op: 'style.upsert', id: style, props: { name: 'Again' } }); assert.equal((await figma.getStyleByIdAsync(style)).name, 'Again');
});

test('renaming by id onto a name that exists is refused', async () => {
  const { figma, does, fails } = open(), [one, two] = ['A', 'B'].map(name => figma.variables.createVariableCollection(name)), variable = (collectionId, name) => does({ op: 'variable.upsert', collectionId, name, type: 'FLOAT', value: 1 });
  const gap = await variable(one.id, 'gap'), space = await variable(one.id, 'space'), [ink, text] = [figma.createPaintStyle(), figma.createPaintStyle()]; ink.name = 'Ink'; text.name = 'Text';
  await variable(two.id, 'free');
  await fails({ op: 'variable.upsert', id: gap.id, name: 'space' }, new RegExp('"space" is already used by ' + space.id)); await fails({ op: 'collection.upsert', id: one.id, name: 'B' }, new RegExp('already used by ' + two.id));
  await fails({ op: 'style.upsert', id: ink.id, name: 'Text' }, new RegExp('already used by ' + text.id)); await fails({ op: 'style.upsert', id: ink.id, props: { name: 'Text' } }, /already used/);
  await does({ op: 'variable.upsert', id: gap.id, name: 'free' }); // Taken only in the other collection.
  text.name = 'Ink'; await does({ op: 'style.upsert', id: ink.id, props: { description: 'one of two' } }); // An id tells two of the same name apart.
  await fails({ op: 'variable.upsert', id: gap.id, type: 'COLOR', value: '#000000' }, /another type/); await fails({ op: 'variable.upsert', id: gap.id, collectionId: two.id, value: 1 }, /another collection/); await fails({ op: 'style.upsert', id: ink.id, kind: 'TEXT' }, /PAINT style/);
});

test('fields of a variable are checked before the batch runs', async () => {
  const { figma, fails } = open(), collection = figma.variables.createVariableCollection('Tokens'), command = more => ({ op: 'variable.upsert', collectionId: collection.id, name: 'ink', type: 'COLOR', ...more });
  for (const [more, field, message] of [
    [{}, 'value', /missing/], [{ value: '#000000', values: { 'Mode 1': '#000000' } }, 'value', /left out/], [{ values: {} }, 'values', /per mode/], [{ values: { Dark: 'red' } }, 'values.Dark', /#RRGGBB/], [{ values: { Dark: { alias: '$no' } } }, 'values.Dark.alias', /never/],
    [{ value: '#000000', description: 5 }, 'description', /string/], [{ value: '#000000', codeSyntax: { IOS: 'x' } }, 'codeSyntax.IOS', /WEB, ANDROID, iOS/], [{ value: '#000000', codeSyntax: { WEB: '' } }, 'codeSyntax.WEB', /null/], [{ id: 5 }, 'id', /ID/]
  ]) { const result = await fails(command(more), message); assert.equal(result.field, field); assert.equal(result.mayHaveChanges, false); }
  assert.equal((await fails(command({ values: { Dark: '#000000' } }), /Mode not found: Dark; the collection has Mode 1/)).ok, false);
});

// --- modes and pages ---
test('collection.mode adds and renames, and values are given per mode by name or id', async () => {
  const { figma, run, does, fails } = open({ modes: 4 }), { ok, error, data, refs } = await run(batch(
    { op: 'collection.upsert', name: 'Tokens', modeName: 'Light', ref: 'tokens' }, { op: 'collection.mode', collectionId: '$tokens', name: 'Dark' },
    { op: 'variable.upsert', collectionId: '$tokens', name: 'ink', type: 'COLOR', values: { Light: '#000000', Dark: '#FFFFFF' }, ref: 'ink' }
  ));
  assert.equal(ok, true, error); assert.deepEqual(Object.keys(data[1]), ['id', 'modeId']);
  const { modeId } = data[1], light = (await figma.variables.getVariableCollectionByIdAsync(refs.tokens)).defaultModeId, mode = more => ({ op: 'collection.mode', collectionId: refs.tokens, ...more });
  await does({ op: 'variable.upsert', id: refs.ink, values: { [modeId]: '#EEEEEE' } });
  assert.deepEqual((await does({ op: 'variables' })).variables[0].valuesByMode, { [light]: '#000000', [modeId]: '#EEEEEE' });
  assert.deepEqual(await does(mode({ modeId, name: 'Night' })), { id: refs.tokens, modeId });
  await fails(mode({ name: 'Night' }), /already used by mode/); await fails(mode({ modeId: 'Light', name: 'Night' }), /already used by mode/); await fails(mode({ modeId: '9:9', name: 'x' }), /Mode not found/);
});

test('the limit of the plan is passed on in the words of Figma, and one mode keeps working', async () => {
  const { figma, fails, does } = open(), collection = figma.variables.createVariableCollection('Tokens');
  assert.equal((await fails({ op: 'collection.mode', collectionId: collection.id, name: 'Dark' }, /./)).error, 'in addMode: Limited to 1 modes only');
  assert.deepEqual(Object.keys(await does({ op: 'variable.upsert', collectionId: collection.id, name: 'gap', type: 'FLOAT', value: 8 })), ['id']);
});

test('page.update renames a page, open or not, and nothing else', async () => {
  const { figma, does, fails } = open(), page = figma.createPage(), current = figma.currentPage.id;
  assert.deepEqual(await does({ op: 'page.update', nodeId: page.id, name: 'Archive' }), { id: page.id });
  assert.equal(page.name, 'Archive'); assert.equal(figma.currentPage.id, current);
  await fails({ op: 'page.update', nodeId: figma.createFrame().id, name: 'x' }, /Expected page/); assert.equal((await fails({ op: 'page.update', nodeId: page.id }, /missing/)).field, 'name');
});
