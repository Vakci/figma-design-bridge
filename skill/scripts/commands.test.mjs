import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFake, loadPlugin } from '../../test/fake-figma.mjs';
import { frame, paletteCommands, text } from './commands.mjs';

test('frame hugs its height in both directions, and given props win', () => {
  assert.deepEqual(frame('card', { width: 320 }).props, {
    name: 'card', height: 1, fills: [], clipsContent: false, layoutMode: 'VERTICAL', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'FIXED', width: 320
  });
  const row = frame('row', { layoutMode: 'HORIZONTAL' }).props;
  assert.equal(row.primaryAxisSizingMode, 'FIXED'); assert.equal(row.counterAxisSizingMode, 'AUTO');
  const fixed = frame('fixed', { name: 'Hero', height: 52, primaryAxisSizingMode: 'FIXED' }).props;
  assert.equal(fixed.name, 'Hero'); assert.equal(fixed.height, 52); assert.equal(fixed.primaryAxisSizingMode, 'FIXED');
});

test('text keeps its characters literally', () => {
  const characters = '$literal — Čuvaj "tekst"\nDrugi red';
  assert.deepEqual(text('title', characters, { width: 320, fills: ['$ink'] }), { kind: 'TEXT', ref: 'title', props: { name: 'title', textAutoResize: 'HEIGHT', width: 320, fills: ['$ink'], characters } });
});

const RULES = ['monochromatic', 'analogous', 'complementary', 'split-complementary', 'triad', 'square'];
async function open(base = '#BE9070') {
  const fake = createFake(), { run } = loadPlugin(fake), node = id => fake.figma.getNodeByIdAsync(id);
  const send = async command => { const { ok, error, data, refs } = await run(JSON.parse(JSON.stringify(command))); assert.equal(ok, true, error); return { data, refs }; };
  return { figma: fake.figma, node, send, harmony: JSON.parse(JSON.stringify((await send({ op: 'palette', base })).data.harmony)) };
}

test('paletteCommands makes one set that switches between the rules, and an instance of it', async () => {
  const { figma, node, send, harmony } = await open(), commands = paletteCommands(harmony, { name: 'Dogs', rule: 'square' });
  assert.ok(commands.length <= 200);
  const { refs } = await send({ op: 'batch', atomic: true, commands }), set = await node(refs.palette), instance = await node(refs.paletteInstance);
  assert.equal(set.type, 'COMPONENT_SET'); assert.equal(set.name, 'Dogs'); assert.equal(instance.name, 'Dogs');
  assert.deepEqual([set.x, set.y, instance.x, instance.y], [0, 480, 0, 0]); assert.equal(set.parent.id, figma.currentPage.id); assert.equal(instance.parent.id, figma.currentPage.id);
  assert.deepEqual([...set.componentPropertyDefinitions.Harmony.variantOptions], ['Monochromatic', 'Analogous', 'Complementary', 'Split-complementary', 'Triad', 'Square']);
  assert.equal((await instance.getMainComponentAsync()).name, 'Harmony=Square');
  set.children.forEach((variant, i) => {
    const [title, row] = variant.children;
    assert.equal(title.characters, ['Monochromatic', 'Analogous', 'Complementary', 'Split-complementary', 'Triad', 'Square'][i]);
    assert.deepEqual(row.children.map(swatch => swatch.name), harmony[RULES[i]]); assert.ok(row.children.every(swatch => swatch.children[0].characters === swatch.name && swatch.width === 156 && swatch.height === 295));
  });
});

test('paletteCommands takes the whole answer too', async () => {
  const { harmony } = await open();
  assert.deepEqual(paletteCommands({ colors: [{ hex: '#FFFFFF', share: 1 }], harmony }, { rule: 'square' }), paletteCommands(harmony, { rule: 'square' }));
});

test('the hex of a swatch is dark or white, whichever is easier to read', () => {
  const colors = ['#BE9070', '#4E3D31', '#FFFFFF', '#000000', '#E94E4E', '#1E7A9E'], [create] = paletteCommands({ base: '#BE9070', triad: colors, square: colors });
  assert.deepEqual(create.children[1].children.map(swatch => swatch.children[0].props.fills[0]), ['#1A1A1A', '#FFFFFF', '#1A1A1A', '#FFFFFF', '#1A1A1A', '#FFFFFF']);
});

test('the set can stand on a page of its own, with the instance where the user works', async () => {
  const { figma, node, send, harmony } = await open(), home = figma.currentPage.id;
  const { refs } = await send({ op: 'batch', atomic: true, commands: [
    { op: 'page.create', name: 'Palettes', ref: 'palettes' },
    ...paletteCommands(harmony, { set: { parentId: '$palettes', x: 40, y: 80 }, instance: { parentId: home, x: 1200 } }),
    { op: 'page.set', nodeId: home }
  ] }), set = await node(refs.palette), instance = await node(refs.paletteInstance);
  assert.equal(set.parent.id, refs.palettes); assert.deepEqual([set.x, set.y], [40, 80]); assert.equal(set.parent.children.length, 1, 'only the set');
  assert.equal(instance.parent.id, home); assert.deepEqual([instance.x, instance.y], [1200, 0]);
  assert.equal((await instance.getMainComponentAsync()).name, 'Harmony=Triad'); assert.equal(figma.currentPage.id, home);
});

test('paletteCommands says when there is nothing to switch', () => {
  const colors = Array(6).fill('#BE9070');
  for (const harmony of [undefined, { base: '#BE9070', triad: colors }]) assert.throws(() => paletteCommands(harmony), /two rules/);
  for (const rule of ['analogous', 'constructor']) assert.throws(() => paletteCommands({ base: '#BE9070', triad: colors, square: colors }, { rule }), new RegExp(`No rule ${rule} .*triad, square`));
  for (const answer of [{ colors: [{ hex: '#FFFFFF', share: 1 }], warnings: ['none'] }, { harmony: { base: '#BE9070', triad: colors, square: ['white'] } }]) assert.throws(() => paletteCommands(answer), /needs the harmony of a palette answer/);
  assert.equal(paletteCommands({ base: '#BE9070', analogous: colors, square: colors }).at(-1).variant.Harmony, 'Analogous', 'the first rule where there is no triad');
});
