// Which colours a node paints with, and the main colours of a picture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { openCli, TARGET } from './open-cli.mjs';
import { openPanel, png } from './open-panel.mjs';

const target = ['--target', TARGET], plain = value => JSON.parse(JSON.stringify(value));
function open() {
  const fake = createFake(), plugin = loadPlugin(fake), { run, evaluate } = plugin;
  const read = async command => { const { ok, error, data } = await run(command); assert.equal(ok, true, error); return plain(data); };
  const refused = async (command, message) => { const result = await run(command); assert.equal(result.ok, false); assert.match(result.error, message); return result; };
  /** Runs a batch and gives its refs. */
  const make = async (...commands) => { const { ok, error, refs } = await run({ op: 'batch', commands }); assert.equal(ok, true, error); return plain(refs); };
  return { fake, figma: fake.figma, run, evaluate, read, refused, make };
}
const { evaluate } = open(), quantizer = evaluate('quantize');
const quantize = (pixels, count = 6) => plain(quantizer(Uint8Array.from(pixels.flatMap(([r, g, b, a = 255]) => [r, g, b, a])), count));
const fill = (count, pixel) => Array(count).fill(pixel);
const RED = [228, 87, 46], CREAM = [244, 242, 236], INK = [23, 33, 27];
const shown = ([r, g, b]) => '#' + Buffer.from([r, g, b]).toString('hex').toUpperCase();
/** `steps` colours between two, both ends left out. */
const between = (a, b, steps) => Array.from({ length: steps }, (_, i) => a.map((value, k) => Math.round(value + (b[k] - value) * (i + 1) / (steps + 1))));

// --- colors ---
const shape = (props, more) => ({ kind: 'RECTANGLE', props, ...more });
const shadow = (color, visible = true) => ({ type: 'DROP_SHADOW', color, offset: { x: 0, y: 2 }, radius: 4, visible, blendMode: 'NORMAL' });
const gradient = (...colors) => ({ type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: colors.map((color, position) => ({ position, ...(color[0] === '#' ? { color } : { var: color }) })) });

test('colors counts fills, strokes, parts of a text, gradient stops and shadows under their role', async () => {
  const { read, make } = open();
  const { root, box, text } = await make(
    { op: 'node.create', kind: 'FRAME', ref: 'root', props: { fills: ['#FFFFFF'] }, children: [
      shape({ fills: ['#E4572E', { color: '#00FF00', visible: false }], strokes: ['#17211B'], effects: [shadow({ r: 0, g: 0, b: 0, a: 0.2 }), shadow({ r: 1, g: 0, b: 1, a: 1 }, false), { type: 'LAYER_BLUR', radius: 2, visible: true }] }, { ref: 'box' }),
      shape({ fills: [gradient('#E4572E', '#FFFFFF'), { ...gradient('#00FF00', '#00FF00'), visible: false }] }),
      { kind: 'TEXT', ref: 'text', props: { characters: 'Hello world', fills: ['#17211B'] } }, { kind: 'TEXT', props: { fills: ['#00FF00'] } }
    ] },
    { op: 'text.range', nodeId: '$text', ranges: [{ start: 0, end: 5, fills: ['#E4572E80'] }] }
  );
  const { colors, ...rest } = await read({ op: 'colors', nodeId: root });
  assert.deepEqual(rest, { scanned: 5, truncated: false });
  const by = Object.fromEntries(colors.map(({ hex, ...entry }) => [hex, entry]));
  assert.deepEqual(Object.keys(by), ['#17211B', '#E4572E', '#FFFFFF', '#00000033', '#E4572E80'], 'by count, then by hex');
  assert.deepEqual(by['#17211B'], { count: 2, roles: { stroke: 1, text: 1 }, unbound: 2, nodes: [box, text] });
  assert.deepEqual(by['#E4572E'].roles, { fill: 1, gradient: 1 }); assert.deepEqual(by['#FFFFFF'].roles, { fill: 1, gradient: 1 });
  assert.deepEqual(by['#00000033'], { count: 1, roles: { effect: 1 }, unbound: 1, nodes: [box] }); assert.deepEqual(by['#E4572E80'].roles, { text: 1 });
});

test('colors tells a bound use from a raw one and names the raw ones first', async () => {
  const { read, make } = open(), tied = { fills: ['$ink'] }, raw = { fills: ['#17211B'] };
  const refs = await make(
    { op: 'collection.upsert', name: 'Tokens', ref: 'tokens' }, { op: 'variable.upsert', collectionId: '$tokens', name: 'ink', type: 'COLOR', value: '#17211B', ref: 'ink' },
    { op: 'style.upsert', kind: 'PAINT', name: 'Ink', ref: 'style', props: { paints: ['#17211B'] } },
    { op: 'node.create', kind: 'FRAME', ref: 'root', props: { fills: [] }, children: [shape(tied, { ref: 'a' }), shape(tied, { ref: 'b' }), shape(tied, { ref: 'c' }), shape({ fillStyleId: '$style' }, { ref: 'd' }), shape(raw, { ref: 'e' }), shape(raw, { ref: 'f' }), shape({ fills: [gradient('$ink', '#FFFFFF')] })] },
    { op: 'node.create', kind: 'FRAME', ref: 'other', props: { fills: [] }, children: [shape(tied)] }
  );
  const { colors: [ink, stop, white] } = await read({ op: 'colors', nodeId: refs.root });
  assert.deepEqual(white, { hex: '#FFFFFF', count: 1, roles: { gradient: 1 }, unbound: 1, nodes: white.nodes });
  // The fake keeps the colour a stop was written with, so the bound stop reads as black.
  assert.deepEqual(ink, { hex: '#17211B', count: 6, roles: { fill: 6 }, variables: [refs.ink], styles: [refs.style], unbound: 2, nodes: [refs.e, refs.f, refs.a], more: 3 });
  assert.deepEqual(stop, { hex: '#000000', count: 1, roles: { gradient: 1 }, variables: [refs.ink], unbound: 0, nodes: white.nodes });
  assert.equal((await read({ op: 'colors', nodeId: refs.other })).colors[0].unbound, 0);
});

test('colors leaves out what Figma never paints: masks and the parts of a boolean operation', async () => {
  const { read, make } = open(), { root } = await make(
    { op: 'node.create', kind: 'FRAME', ref: 'root', props: { fills: [] }, children: [shape({ fills: ['#00FF00'], isMask: true }), shape({ fills: ['#00FF00'] }, { ref: 'a' }), shape({ fills: ['#00FF00'] }, { ref: 'b' }), shape({ fills: ['#111111'], visible: false })] },
    { op: 'node.boolean', operation: 'UNION', nodeIds: ['$a', '$b'], parentId: '$root', props: { fills: ['#E4572E'] } }
  );
  assert.deepEqual((await read({ op: 'colors', nodeId: root })).colors.map(item => item.hex), ['#111111', '#E4572E']);
});

test('colors says what it cut: nodes, and colours after the first 50', async () => {
  const { read, refused, make } = open(), many = Array.from({ length: 60 }, (_, i) => shape({ fills: ['#' + (i + 1).toString(16).padStart(6, '0')] }));
  const { root } = await make({ op: 'node.create', kind: 'FRAME', ref: 'root', props: { fills: [] }, children: many });
  const all = await read({ op: 'colors', nodeId: root }), part = await read({ op: 'colors', nodeId: root, maxNodes: 11 });
  assert.equal(all.colors.length, 50); assert.equal(all.more, 10); assert.equal(all.scanned, 61); assert.equal(all.truncated, false);
  assert.equal(part.colors.length, 10); assert.equal(part.scanned, 11); assert.equal(part.truncated, true); assert.ok(!('more' in part));
  assert.equal((await read({ op: 'colors', nodeId: root, maxNodes: 61 })).truncated, false);
  assert.equal((await read({ op: 'colors', nodeId: '0:0' })).scanned, 63, 'the document and its page');
  for (const maxNodes of [0, 5001, 1.5]) await refused({ op: 'colors', nodeId: root, maxNodes }, /maxNodes: .*1–5000/);
});

test('colors says how many nodes it did not list, and with a hex lists them all, each once', async () => {
  const { read, make } = open(), both = shape({ fills: ['#E4572E'], strokes: ['#E4572E'] });
  const { root } = await make({ op: 'node.create', kind: 'FRAME', ref: 'root', props: { fills: [] }, children: [shape({ fills: ['#E4572E80'] }), both, shape({ fills: ['#E4572E'] }), shape({ fills: ['#E4572E'] })] });
  const listed = async more => (await read({ op: 'colors', nodeId: root, ...more })).colors;
  assert.ok((await listed()).every(item => !('more' in item)), 'three nodes are all of them');
  await make({ op: 'node.create', kind: 'RECTANGLE', parentId: root, props: { fills: ['#E4572E'] } });
  const [red] = await listed(); assert.equal(red.count, 5); assert.equal(red.nodes.length, 3); assert.equal(red.more, 1);
  for (const hex of ['#E4572E', '#e4572eFF']) {
    const { colors, ...rest } = await read({ op: 'colors', nodeId: root, hex }), [{ nodes, ...entry }] = colors;
    assert.deepEqual(rest, { scanned: 6, truncated: false }); assert.equal(colors.length, 1); assert.equal(nodes.length, 4); assert.equal(new Set(nodes).size, 4);
    assert.deepEqual(entry, { hex: '#E4572E', count: 5, roles: { fill: 4, stroke: 1 }, unbound: 5 });
  }
  assert.equal((await listed({ hex: '#E4572E80' }))[0].count, 1); assert.deepEqual(await listed({ hex: '#123456' }), []);
  for (let i = 0; i < 2; i++) await make({ op: 'node.create', kind: 'FRAME', parentId: root, props: { fills: [] }, children: Array(260).fill(shape({ fills: ['#E4572E'] })) });
  const [large] = await listed({ hex: '#E4572E' }); assert.equal(large.count, 525); assert.equal(large.nodes.length, 500); assert.equal(large.more, 24);
});

test('colors --hex reaches the plugin with or without #, which a shell takes for a comment', async t => {
  const { fake, run } = open(), { cli, commands } = await openCli(t, run), { id } = fake.figma.createFrame();
  for (const hex of ['ffffff', '#ffffff']) {
    const { code, json, err } = await cli(['colors', id, '--hex', hex, ...target]);
    assert.equal(code, 0, err); assert.deepEqual(json.colors[0].nodes, [id]); assert.deepEqual(commands.pop(), { op: 'colors', nodeId: id, hex: '#ffffff' });
  }
});

test('colors goes on past a node that Figma cannot read, and says so', async () => {
  const { figma, read, make } = open(), { root, bad, odd } = await make({ op: 'node.create', kind: 'FRAME', ref: 'root', props: { fills: ['#FFFFFF'] }, children: [shape({}, { ref: 'bad' }), shape({}, { ref: 'odd' }), shape({ fills: ['#E4572E'] })] });
  Object.defineProperty(await figma.getNodeByIdAsync(bad), 'fills', { get() { throw new Error('unreadable'); } });
  Object.defineProperty(await figma.getNodeByIdAsync(odd), 'fills', { value: figma.mixed });
  const { colors, warnings } = await read({ op: 'colors', nodeId: root });
  assert.equal(colors.length, 2); assert.equal(warnings.length, 2); assert.equal(warnings[0], bad + ': unreadable'); assert.ok(warnings[1].startsWith(odd + ' fills: '));
});

// --- quantize ---
test('two flat colours come back exactly, with their shares', () => {
  assert.deepEqual(quantize([...fill(75, CREAM), ...fill(25, RED)]), [{ hex: shown(CREAM), share: 0.75 }, { hex: shown(RED), share: 0.25 }]);
});

test('the blends of a soft edge are not colours of their own', () => {
  for (const [size, steps] of [[100, 10], [100, 5], [40, 4], [1000, 100], [4000, 40]]) {
    const blends = between(CREAM, RED, steps).flatMap(pixel => fill(size / 10 / steps, pixel)), label = `${size} pixels, ${steps} steps`;
    const colors = quantize([...fill(size * 0.6, CREAM), ...blends, ...fill(size * 0.3, RED)]);
    assert.deepEqual(colors.map(item => item.hex), [shown(CREAM), shown(RED)], label);
    assert.ok(Math.abs(colors[0].share - 0.65) <= 0.015 && Math.abs(colors[1].share - 0.35) <= 0.015, label + ': ' + JSON.stringify(colors));
  }
});

test('a flat colour on the line between two others stays, and so does a gradient', () => {
  const white = [255, 255, 255], black = [0, 0, 0], gray = [128, 128, 128], edges = between(white, black, 50).filter(([value]) => value !== 128);
  assert.deepEqual(quantize([...fill(600, white), ...fill(320, black), ...fill(30, gray), ...edges]).map(item => item.hex), ['#FFFFFF', '#000000', '#808080']);
  assert.equal(quantize([...fill(100, white), ...fill(50, black), ...between(white, black, 90)]).length, 6);
});

test('the faint shades that a JPEG leaves beside its shapes go to the flat colour, and a second flat colour that near stays', () => {
  // Seen in live Figma: a JPEG logo of three flat colours gave two near-whites of 2% each, 3 to 9 per channel from the background.
  const shade = (...offset) => CREAM.map((value, i) => value + offset[i]);
  const warm = [[3, 0, -4], [4, 0, -4], [3, 1, -5], [2, 0, -3]], cool = [[-6, 0, 9], [-5, 0, 8], [-6, 1, 9], [-7, 0, 9]];
  const shades = [...warm, ...cool].flatMap(offset => fill(5, shade(...offset))); // 4% of the picture, each shade 0.5%.
  assert.deepEqual(quantize([...fill(680, CREAM), ...fill(150, INK), ...fill(130, RED), ...shades]),
    [{ hex: shown(CREAM), share: 0.72 }, { hex: shown(INK), share: 0.15 }, { hex: shown(RED), share: 0.13 }]);
  assert.deepEqual(quantize([...fill(900, CREAM), ...fill(100, shade(5, 5, 5))]).map(item => item.hex), [shown(CREAM), shown(shade(5, 5, 5))]);
});

test('a noisy surface near a flat colour is a colour of its own, not the shades of that one', () => {
  let seed = 7;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647, noise = most => Math.round((random() + random() + random() - 1.5) / 1.5 * most);
  const noisy = (count, pixel, most) => Array.from({ length: count }, () => pixel.map(value => Math.min(255, value + noise(most))));
  const white = [255, 255, 255], card = [248, 248, 248], ink = [20, 20, 20], dark = [17, 17, 17], raised = [24, 24, 24];
  assert.deepEqual(quantize([...fill(2703, white), ...fill(164, ink), ...noisy(1229, card, 3)]), [{ hex: shown(white), share: 0.66 }, { hex: shown(card), share: 0.3 }, { hex: shown(ink), share: 0.04 }]);
  for (const most of [2, 3]) assert.deepEqual(quantize([...fill(2458, dark), ...noisy(1638, raised, most)]), [{ hex: shown(dark), share: 0.6 }, { hex: shown(raised), share: 0.4 }], 'noise of ' + most);
});

test('a faint shade goes to the nearest flat colour', () => {
  const gray = value => [value, value, value], near = quantize([...fill(600, gray(240)), ...fill(300, gray(229)), ...fill(91, INK), ...fill(9, gray(233))]);
  assert.deepEqual(near.map(item => item.share), [0.6, 0.31, 0.09]);
  // A flat colour that goes to the larger one itself is no nearer home, so the shades behind it go to the larger one too.
  const shade = (...offset) => CREAM.map((value, i) => value + offset[i]), cool = [[-6, 0, 9], [-5, 0, 8], [-6, 1, 9], [-7, 0, 9]].flatMap(offset => fill(9, shade(...offset)));
  assert.deepEqual(quantize([...fill(659, CREAM), ...fill(25, shade(-2, 0, 2)), ...fill(150, INK), ...fill(130, RED), ...cool]).map(item => item.share), [0.72, 0.15, 0.13]);
});

test('transparent pixels do not count, and an empty or tiny picture is no error', () => {
  assert.deepEqual(quantize([...fill(90, [255, 0, 0, 0]), ...fill(10, RED)]), [{ hex: shown(RED), share: 1 }]);
  assert.deepEqual(quantize(fill(10, [0, 0, 0, 0])), []); assert.deepEqual(quantize([]), []);
  assert.deepEqual(quantize([INK]), [{ hex: shown(INK), share: 1 }]);
});

test('a colour under 1% is dropped, at 1% it stays', () => {
  assert.deepEqual(quantize([...fill(991, CREAM), ...fill(9, RED)]).map(item => item.hex), [shown(CREAM)]);
  assert.deepEqual(quantize([...fill(990, CREAM), ...fill(10, RED)]).map(item => item.hex), [shown(CREAM), shown(RED)]);
});

test('at most `count` colours, never over 16, each one from the picture, whatever the order of its pixels', () => {
  let seed = 7;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647, pixels = Array.from({ length: 2000 }, () => [random(), random(), random()].map(value => Math.floor(value * 256)));
  const own = new Set(pixels.map(shown)), shuffled = [...pixels].sort((a, b) => a[2] - b[2]);
  for (const [count, length] of [[1, 1], [6, 6], [16, 16], [99, 16]]) {
    const colors = quantize(pixels, count);
    assert.equal(colors.length, length); assert.ok(colors.every(item => own.has(item.hex)));
    assert.deepEqual(colors.map(item => item.share), colors.map(item => item.share).sort((a, b) => b - a)); assert.ok(Math.abs(colors.reduce((sum, item) => sum + item.share, 0) - 1) < 0.09);
    assert.deepEqual(quantize(pixels, count), colors); assert.deepEqual(quantize(shuffled, count), colors);
  }
  assert.deepEqual(quantize([...fill(50, RED), ...fill(50, INK)]).map(item => item.hex), [shown(INK), shown(RED)], 'a tie goes by colour');
});

// --- palette ---
const base64 = bytes => bytes.toString('base64');
test('palette reads a picture through the panel, with the pixel at each point at full size', async () => {
  const { fake, read } = open(), reads = openPanel(fake), wide = Array.from({ length: 200 * 100 }, (_, i) => i % 200 < 150 ? CREAM : RED);
  wide[99 * 200 + 199] = [1, 2, 3]; wide[0] = [9, 9, 9, 0];
  const data = await read({ op: 'palette', data: base64(png(200, wide)), points: [[0, 0], [10, 50], [80, 50.5], [100, 100]] });
  assert.deepEqual(data, { colors: [{ hex: shown(CREAM), share: 0.75 }, { hex: shown(RED), share: 0.25 }], points: ['#09090900', shown(CREAM), shown(RED), '#010203'] });
  assert.deepEqual(reads, [[64, 32], [1, 1], [1, 1], [1, 1], [1, 1]]);
  assert.deepEqual(await read({ op: 'palette', data: base64(png(1, [INK])) }), { colors: [{ hex: shown(INK), share: 1 }] });
  assert.deepEqual(await read({ op: 'palette', data: base64(png(4, fill(8, [0, 0, 0, 0]))) }), { colors: [] });
  assert.deepEqual(reads.slice(-2), [[1, 1], [4, 2]], 'a small picture is not enlarged');
});

test('palette of a node exports at most 256 px, changes nothing and leaves no undo step', async () => {
  const { fake, figma, read, refused } = open(), settings = [], node = figma.createRectangle();
  openPanel(fake);
  Object.defineProperty(node, 'exportAsync', { value: async options => { settings.push(plain(options)); return Uint8Array.from(png(2, [RED, RED])); } });
  const before = fake.document(); let steps = 0;
  const { commitUndo } = figma; figma.commitUndo = () => { steps++; commitUndo(); };
  for (const [width, height] of [[1000, 500], [500, 1000], [100, 50]]) { node.resize(width, height); assert.deepEqual(await read({ op: 'palette', nodeId: node.id }), { colors: [{ hex: shown(RED), share: 1 }] }); }
  assert.deepEqual(settings.map(item => item.constraint), [{ type: 'WIDTH', value: 256 }, { type: 'HEIGHT', value: 256 }, { type: 'SCALE', value: 1 }]); assert.ok(settings.every(item => item.format === 'PNG'));
  node.resize(100, 100); await read({ op: 'colors', nodeId: node.id });
  assert.deepEqual(fake.document(), before); assert.equal(steps, 0);
  await refused({ op: 'palette', nodeId: '0:1' }, /page has none/);
});

test('palette refuses what it cannot read, and the next one works', async () => {
  const { fake, run, evaluate, read, refused } = open(), data = base64(png(1, [RED])), later = [];
  openPanel(fake);
  await refused({ op: 'palette', data: base64(Buffer.from('not a picture')) }, /could not be read: The source image could not be decoded/);
  for (const [command, message] of [[{}, /nodeId: missing/], [{ nodeId: '1:2', data }, /data: .*nodeId is given/], [{ data: 7 }, /base64/]]) assert.equal((await refused({ op: 'batch', commands: [{ op: 'context' }, { op: 'palette', ...command }] }, message)).mayHaveChanges, false);
  for (const count of [0, 17, 2.5]) await refused({ op: 'palette', data, count }, /count: .*1–16/);
  for (const points of [[], [[50]], [[50, 101]], [[-1, 0]], [['50', '50']], fill(51, [1, 1]), '50,50']) await refused({ op: 'palette', data, points }, /points: .*1–50 pairs/);
  // A panel that never answers. Its answer comes after the plugin gave up and must not reach the next command.
  fake.ui.answer('pixels', message => { later.push(message); });
  evaluate('globalThis.waits = []; setTimeout = (run, ms) => { waits.push(ms); Promise.resolve().then(run); return 0; }');
  await refused({ op: 'palette', data }, /panel did not answer within 20 seconds/);
  assert.deepEqual(plain(evaluate('waits')), [20000]);
  await fake.ui.send({ type: 'pixels', id: later[0].id, error: 'late' });
  evaluate('setTimeout = () => 0'); // This one never gives up.
  const next = run({ op: 'palette', data });
  await new Promise(setImmediate);
  await fake.ui.send({ type: 'pixels', id: later[0].id, error: 'late' });
  await fake.ui.send({ type: 'pixels', id: later[1].id, width: 1, height: 1, rgba: Uint8Array.from([...RED, 255]) });
  const result = await next;
  assert.equal(result.ok, true, result.error); assert.equal(result.data.colors[0].hex, shown(RED));
  openPanel(fake); await read({ op: 'palette', data });
});

// --- harmony ---
const white = [255, 255, 255], picture = (...parts) => base64(png(10, parts.flatMap(([count, color]) => fill(count, color))));
const NONE = ['harmony: found no colour strong enough to build on in this picture; give one as "base"'];
const RULES = ['monochromatic', 'analogous', 'complementary', 'split-complementary', 'triad', 'square'], harmonies = evaluate('harmonies');
const rgb = code => [1, 3, 5].map(i => parseInt(code.slice(i, i + 2), 16));
/** The sets for a base and the other colours of its logo, all as hex. */
const sets = (base, ...others) => plain(harmonies(rgb(base), others.map(rgb), RULES));
/** Hue in degrees, saturation and value of a hex colour. */
function hsv(code) {
  const [r, g, b] = rgb(code).map(value => value / 255), max = Math.max(r, g, b), span = max - Math.min(r, g, b);
  const hue = span && (max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4);
  return { h: (hue * 60 + 360) % 360, s: max && span / max, v: max };
}
const near = (a, b, most, message) => assert.ok(Math.abs(a - b) <= most, `${message}: ${a} and ${b}`), hueIn = (codes, from, to) => codes.some(code => hsv(code).h >= from && hsv(code).h <= to);
/** The strong colours of a set that stand at another place than the base, and the pale ones. */
const STRONG = { analogous: [2, 4], complementary: [3], 'split-complementary': [2, 4], triad: [2, 4], square: [1, 2, 3] }, PALE = { monochromatic: [0], analogous: [1, 3, 5], complementary: [2, 5], 'split-complementary': [1, 3, 5], triad: [1, 3, 5], square: [4] };
const at = (places, set) => Object.entries(places).flatMap(([rule, spots]) => spots.map(i => set[rule][i]));

test('the wheel gives every whole hue back', () => {
  const toWheel = evaluate('toWheel'), toHue = evaluate('toHue');
  for (let hue = 0; hue < 360; hue++) near(toHue(toWheel(hue)), hue, 0.5, 'hue ' + hue);
  assert.equal(toHue(180), 138, 'red faces green'); assert.equal(toHue(toWheel(267) + 180), 60, 'purple faces yellow');
  assert.equal(toHue(-30), toHue(330)); assert.equal(toHue(390), toHue(30));
});

test('the sets of a red hold it as it is, and what faces it on the wheel', () => {
  const { base, ...rules } = sets('#E94E4E');
  assert.equal(base, '#E94E4E'); assert.deepEqual(Object.keys(rules), RULES);
  for (const [rule, colors] of Object.entries(rules)) { assert.ok(colors.includes(base), rule); assert.equal(colors.length, 6, rule); assert.equal(new Set(colors).size, 6, rule); for (const code of colors) assert.match(code, /^#[0-9A-F]{6}$/); }
  assert.ok(hueIn(rules.complementary, 120, 150)); assert.ok(hueIn(rules.triad, 55, 65)); assert.ok(hueIn(rules.triad, 195, 215));
  for (const code of at(PALE, rules)) { const { s, v } = hsv(code); assert.ok(s <= 0.11 && v >= 0.97, code); }
  assert.deepEqual(plain(harmonies(rgb('#E94E4E'), [], ['triad'])), { base, triad: rules.triad });
});

test('new colours are as strong as a pastel base', () => {
  const rules = sets('#F4B98F'), { s, v } = hsv('#F4B98F');
  for (const code of at(STRONG, rules)) { near(hsv(code).s, s, 1 / 255, code); near(hsv(code).v, v, 1 / 255, code); }
});

test('a dark base gives companions that are not muddy, and more tints than shades', () => {
  const rules = sets('#17324D'), light = rules.monochromatic.map(code => hsv(code).v);
  for (const code of at(STRONG, rules)) assert.ok(hsv(code).v >= 0.6, code);
  assert.deepEqual(light, light.toSorted((a, b) => b - a), 'light to dark'); assert.equal(rules.monochromatic.indexOf('#17324D'), 4, 'one darker');
  for (const set of [rules.complementary, rules.square]) assert.ok(set.some(code => hsv(code).v > 0.5 && hsv(code).v < 0.7), 'the second colour of a dark base is a tint');
});

test('a middle base stands fourth in its row, a bright one third', () => {
  assert.equal(sets('#1E7A9E').monochromatic.indexOf('#1E7A9E'), 3); assert.equal(sets('#E94E4E').monochromatic.indexOf('#E94E4E'), 2);
});

test('another colour of the logo takes the place it is near, exactly, and gives its strength where it finds none', () => {
  const navy = sets('#17324D', '#E4562E'), { s, v } = hsv('#E4562E');
  for (const rule of ['triad', 'split-complementary']) assert.ok(navy[rule].includes('#E4562E'), rule);
  for (const rule of ['monochromatic', 'analogous']) assert.ok(!navy[rule].includes('#E4562E'), rule);
  for (const i of STRONG.analogous) { near(hsv(navy.analogous[i]).s, s, 1 / 255, 'S'); near(hsv(navy.analogous[i]).v, v, 1 / 255, 'V'); }
  for (const rule of RULES) assert.ok(navy[rule].includes('#17324D'), rule);
  const purple = sets('#AD83F4', '#ED9DC4');
  assert.ok(purple.analogous.includes('#AD83F4') && purple.analogous.includes('#ED9DC4'));
  const blues = sets('#2050C0', '#102860'); // Two shades of one hue.
  assert.ok(!blues.analogous.includes('#102860'), 'nearest to the base, whose place is taken'); assert.equal(new Set(blues.analogous).size, 6);
  const greens = sets('#E94E4E', '#2E9E50', '#3FBF6A');
  assert.ok(greens.complementary.includes('#2E9E50') && !greens.complementary.includes('#3FBF6A'), 'the larger one takes the only place');
});

test('a second shade of a hue that stands in a rule takes no place there', () => {
  const split = sets('#D9312B', '#2FA85C', '#1E6B3B')['split-complementary'];
  assert.ok(split.includes('#2FA85C') && !split.includes('#1E6B3B'), split.join()); assert.equal(new Set(split).size, 6, split.join());
});

test('any logo gives six different colours for each rule, with its own unchanged', () => {
  const [toWheel, toHue, hsvHex] = ['toWheel', 'toHue', 'hsvHex'].map(evaluate);
  let seed = 13; const random = (from, to) => { seed = (seed * 1103515245 + 12345) % 2147483648; return from + seed / 2147483648 * (to - from); };
  const strong = code => { const parts = rgb(code), span = Math.max(...parts) - Math.min(...parts); return span >= 32 || span >= 16 && hsv(code).s >= 0.5; };
  const draw = (...not) => { for (;;) { const code = hsvHex([random(0, 360), random(0, 1), random(0, 1)]); if (strong(code) && !not.includes(code)) return code; } };
  const away = (a, b) => Math.abs((a - b + 540) % 360 - 180);
  for (let i = 0; i < 24000; i++) {
    const base = draw(), others = [], shades = i % 3 === 0;
    if (shades) {
      const facing = toHue(toWheel(hsv(base).h) + 180 + random(-3, 3)), s = random(0.4, 1);
      others.push(hsvHex([facing, s, random(0.6, 1)]), hsvHex([facing, s, random(0.2, 0.5)]));
      if (i % 2) others.reverse();
      if (i % 4 > 1) others.splice(Math.floor(random(0, 3)), 0, draw(base, ...others));
    }
    else for (let left = Math.floor(random(0, 4)); left; left--) others.push(draw(base, ...others));
    const { base: echoed, ...rules } = sets(base, ...others), alone = sets(base), dark = others.filter(code => shades && away(toWheel(hsv(code).h), toWheel(hsv(base).h) + 180) < 5);
    assert.equal(echoed, base);
    for (const rule of RULES) {
      const set = rules[rule], logo = () => `${base} + [${others}] ${rule}: ${set}`;
      assert.equal(set.length, 6, logo()); assert.equal(new Set(set).size, 6, logo()); assert.ok(set.includes(base), logo());
      // At another place than the base stands a colour of the logo as it is, or a new one in the hue of that place: never a logo colour that was changed.
      for (const spot of STRONG[rule] || []) {
        const got = hsv(set[spot]), want = hsv(alone[rule][spot]), step = code => 60 / (hsv(code).s * hsv(code).v * 255);
        assert.ok(others.includes(set[spot]) || away(got.h, want.h) <= step(set[spot]) + step(alone[rule][spot]), logo());
      }
      if (dark.length === 2) assert.ok(!dark.every(code => set.includes(code)), logo());
    }
  }
});

test('palette builds the sets from the largest colour of a picture that is one', async () => {
  const { fake, read } = open(); openPanel(fake);
  const NAVY = [23, 50, 77], ORANGE = [228, 86, 46];
  const data = picture([60, white], [30, NAVY], [10, ORANGE]), without = await read({ op: 'palette', data });
  assert.deepEqual(Object.keys(without), ['colors']);
  const all = await read({ op: 'palette', data, harmony: true });
  assert.deepEqual(all, { ...without, harmony: sets(shown(NAVY), shown(ORANGE)) });
  assert.deepEqual(await read({ op: 'palette', data, harmony: 'triad' }), { ...without, harmony: { base: shown(NAVY), triad: all.harmony.triad } });
  assert.deepEqual(await read({ op: 'palette', base: '#f4b98f' }), { harmony: sets('#F4B98F') });
  assert.deepEqual(await read({ op: 'palette', base: '#F4B98F80', harmony: 'square' }), { harmony: { base: '#F4B98F', square: sets('#F4B98F').square } });
  assert.deepEqual(await read({ op: 'palette', data, base: '#F4B98F' }), { ...without, harmony: sets('#F4B98F', shown(NAVY), shown(ORANGE)) }, 'a given base leads, the picture gives the others');
  assert.deepEqual((await read({ op: 'palette', data, base: shown(ORANGE) })).harmony, sets(shown(ORANGE), shown(NAVY)), 'the base is not one of the others');
  for (const gray of [[160, 160, 160], [100, 110, 131]]) { // 31 apart is still a grey.
    const { harmony, warnings, colors } = await read({ op: 'palette', data: picture([60, white], [25, [0, 0, 0]], [15, gray]), harmony: true });
    assert.equal(harmony, undefined); assert.equal(colors.length, 3);
    assert.deepEqual(warnings, NONE);
  }
  assert.deepEqual(await read({ op: 'palette', data: picture([60, white], [40, [0, 0, 0]]), harmony: true }), { colors: [{ hex: '#FFFFFF', share: 0.6 }, { hex: '#000000', share: 0.4 }], warnings: NONE });
  assert.deepEqual(await read({ op: 'palette', data: picture([100, [0, 0, 0, 0]]), harmony: true }), { colors: [], warnings: NONE });
});

test('a pale field behind a logo is not the base, unless it is the only colour', async () => {
  const { fake, read } = open(); openPanel(fake);
  const base = async (...parts) => (await read({ op: 'palette', data: picture(...parts), harmony: true })).harmony.base;
  assert.equal(await base([70, rgb('#D6E8FF')], [30, rgb('#2050C0')]), '#2050C0'); assert.equal(await base([80, rgb('#FFD6E0')], [20, rgb('#E4572E')]), '#E4572E');
  assert.equal(await base([60, rgb('#FFD6E0')], [40, white]), '#FFD6E0'); assert.equal(await base([70, white], [30, rgb('#0F172A')]), '#0F172A', 'a near-black navy is a colour');
  const data = picture([50, rgb('#FFD6E0')], [30, rgb('#E4572E')], [20, rgb('#2050C0')]);
  assert.deepEqual((await read({ op: 'palette', data, base: '#17324D' })).harmony, sets('#17324D', '#E4572E', '#2050C0'), 'the field is not one of the others');
});

test('the harmony looks past the colours that count leaves out', async () => {
  const { fake, read } = open(); openPanel(fake);
  const disc = (x, y, r) => i => Math.hypot(i % 64 + 0.5 - x, Math.floor(i / 64) + 0.5 - y) < r, ORANGE = rgb('#E4572E');
  const drawn = (...discs) => base64(png(64, Array.from({ length: 64 * 64 }, (_, i) => (discs.find(([inside]) => inside(i)) || [0, white])[1])));
  const one = drawn([disc(32, 32, 16), ORANGE]), two = drawn([disc(20, 32, 14), [17, 17, 17]], [disc(48, 32, 9), ORANGE]);
  for (const [data, count] of [[one, 1], [two, 2]]) {
    const { colors } = await read({ op: 'palette', data, count }), found = await read({ op: 'palette', data, count, harmony: true });
    assert.equal(found.colors.length, count); assert.deepEqual(found.colors, colors); assert.equal(found.harmony.base, '#E4572E');
  }
});

test('palette refuses a harmony it cannot build before anything runs', async () => {
  const { fake, read, refused } = open(), data = base64(png(1, [RED])), reads = openPanel(fake);
  for (const [command, field, message] of [
    [{ data, harmony: 'tetrad' }, 'harmony', /harmony: found "tetrad"; needs true, monochromatic, analogous, complementary, split-complementary, triad, square/], [{ data, harmony: false }, 'harmony', /needs true/],
    [{ harmony: 'tetrad' }, 'harmony', /needs true/], [{ base: 'red' }, 'base', /#RRGGBB/], [{ data, base: 7 }, 'base', /#RRGGBB/], ...['#FDE2E4', '#E6E6FA', '#F5F5DC', '#17211B', '#808080'].map(base => [{ base }, 'base', /needs a colour to build on; this one is too pale, too dark or too grey/]),
    [{ harmony: true }, 'nodeId', /missing.*"base"/], [{ base: '#F4B98F', count: 3 }, 'count', /without a picture/], [{ base: '#F4B98F', points: [[1, 1]] }, 'points', /without a picture/]
  ]) {
    const result = await refused({ op: 'batch', commands: [{ op: 'node.create', kind: 'FRAME' }, { op: 'palette', ...command }] }, message);
    assert.equal(result.field, field); assert.equal(result.failedIndex, 1); assert.equal(result.mayHaveChanges, false);
  }
  assert.deepEqual(reads, []);
  for (const base of ['#0F172A', '#0B1F2A']) assert.equal((await read({ op: 'palette', base })).harmony.base, base);
});

// --- CLI ---
async function openLive(t) {
  const own = open(), dir = mkdtempSync(join(tmpdir(), 'design-bridge-colors-')), cli = await openCli(t, own.run);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  openPanel(own.fake);
  return Object.assign(cli, own, { put: (name, content) => { const path = join(dir, name); writeFileSync(path, content); return path; } });
}

test('colors and palette from the command line', async t => {
  const { cli, commands, put, make } = await openLive(t), logo = png(10, [...fill(60, CREAM), ...fill(40, RED)]), path = put('logo.png', logo);
  const { box } = await make({ op: 'node.create', kind: 'RECTANGLE', ref: 'box', props: { fills: ['#E4572E'] } });
  assert.equal((await cli(['colors', box, ...target])).out, `{"colors":[{"hex":"#E4572E","count":1,"roles":{"fill":1},"unbound":1,"nodes":["${box}"]}],"scanned":1,"truncated":false}\n`);
  assert.deepEqual(commands.pop(), { op: 'colors', nodeId: box });
  assert.equal((await cli(['palette', path, '--points', '50,90', ...target])).out, '{"colors":[{"hex":"#F4F2EC","share":0.6},{"hex":"#E4572E","share":0.4}],"points":["#E4572E"]}\n');
  assert.deepEqual(commands.pop(), { op: 'palette', data: base64(logo), points: [[50, 90]] });
  for (const id of ['1:2', 'I1:2;3:4', 'I1:2;3:4;5:6']) { await cli(['palette', id, '--count', '3', '--points', '1,2;3.5 4', ...target]); assert.deepEqual(commands.pop(), { op: 'palette', nodeId: id, count: 3, points: [[1, 2], [3.5, 4]] }); }
  const inBatch = await cli(['run', put('ask.json', JSON.stringify({ op: 'batch', commands: [{ op: 'palette', file: 'logo.png', count: 1 }] })), ...target]);
  assert.equal(inBatch.json.data[0].colors.length, 1, inBatch.out);
});

test('palette sends only pictures, points an SVG to colors, and checks its arguments first', async t => {
  const { cli, commands, put } = await openLive(t), secret = 'a1b2c3d4'.repeat(8), svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  for (const [args, message] of [
    [[put('logo.svg', svg)], /logo\.svg is an SVG.*svg\.create.*colors.*nothing was sent/], [[put('fake.png', svg)], /is an SVG/],
    [[put('key.html', secret)], /key\.html is not a PNG, JPEG or GIF image; nothing was sent/], [[put('renamed.png', secret)], /not a PNG/], [[put('large.png', Buffer.concat([png(1, [RED]), Buffer.alloc(5000000)]))], /limit is 5000000/],
    [['none.png'], /File not found/], [['1:x'], /File not found/], [['.'], /not a file/], [[], /Usage: design-bridge palette \[id\|file\]/],
    ...['50', '50,', '1,2;', 'a,b', '1,2,3', '-1,2'].map(points => [['1:2', '--points=' + points], /--points takes x,y;x,y in percent\. Usage/]), [['1:2', '--count', 'six'], /--count takes a number/]
  ]) {
    const { code, out, err } = await cli(['palette', ...args, ...target]);
    assert.equal(code, 1, args.join(' ')); assert.equal(out, ''); assert.match(err, message, args.join(' ')); assert.match(err, /^[^\n]+\n$/); assert.ok(!err.includes(secret));
  }
  assert.deepEqual(commands, []);
});

test('palette takes a harmony and a base from the command line', async t => {
  const { cli, commands, put } = await openLive(t), logo = png(10, [...fill(60, CREAM), ...fill(40, RED)]), path = put('logo.png', logo), data = base64(logo);
  for (const [args, command, keys] of [
    [['--base', 'F4B98F'], { base: '#F4B98F' }, ['base', ...RULES]], [['--base', '#F4B98F', '--harmony'], { harmony: true, base: '#F4B98F' }, ['base', ...RULES]],
    [[path, '--harmony', 'triad'], { data, harmony: 'triad' }, ['base', 'triad']], [[path, '--harmony=triad'], { data, harmony: 'triad' }, ['base', 'triad']],
    [[path, '--harmony'], { data, harmony: true }, ['base', ...RULES]], [[path, '--harmony', '--count', '3'], { data, harmony: true, count: 3 }, ['base', ...RULES]],
    [['--harmony', path], { data, harmony: true }, ['base', ...RULES]]
  ]) {
    const { code, err, json } = await cli(['palette', ...target, ...args]);
    assert.equal(code, 0, err); assert.deepEqual(Object.keys(json.harmony), keys); assert.deepEqual(commands.pop(), { op: 'palette', ...command });
  }
  assert.match((await cli(['palette', path, '--harmony', 'tetrad', ...target])).err, /tetrad.*split-complementary/); commands.pop();
  assert.match((await cli(['palette', '--harmony', ...target])).err, /Missing <id\|file> or --base/);
  assert.match((await cli(['palette', ...target, '--', '--harmony'])).err, /File not found: \S*--harmony(?!=)/, 'after -- it is a name');
  assert.deepEqual(commands, []);
  await cli(['palette', '--harmony', '15:2177', ...target]); assert.deepEqual(commands, [{ op: 'palette', nodeId: '15:2177', harmony: true }]);
});
