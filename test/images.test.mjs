// Pictures between disk and Figma: files named in a command, base64 on the wire, files again on the way out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { inlineFiles } from '../inline.mjs';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { openCli, TARGET } from './open-cli.mjs';

const target = ['--target', TARGET], LIMIT = 5000000;
/** `size` bytes that start like the format. `seed` makes files differ. */
const picture = (magic, size, seed = 0) => { const bytes = Buffer.alloc(size, seed); Buffer.from(magic, 'latin1').copy(bytes); return bytes; };
const png = (size = 64, seed) => picture('\x89PNG\r\n\x1a\n', size, seed), jpg = (size = 64, seed) => picture('\xff\xd8\xff\xe0', size, seed), gif = () => picture('GIF89a', 64);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h8v8z"/></svg>';
const batch = (...commands) => ({ op: 'batch', commands });
const base64 = bytes => bytes.toString('base64');

/** The plugin on an empty document. `read` gives the data of a command that has to succeed, `refused` the result of one that must not. */
function open() {
  const fake = createFake(), { figma } = fake, { run } = loadPlugin(fake);
  const read = async command => { const { ok, error, data } = await run(command); assert.equal(ok, true, error); return data; };
  const refused = async (command, message) => { const result = await run(command); assert.equal(result.ok, false); assert.match(result.error, message); return result; };
  const bytesOf = paint => figma.getImageByHash(paint.imageHash).getBytesAsync().then(Buffer.from);
  /** A node of that size whose export is `bytes`; `settings` collects what Figma was asked for. */
  const shape = (width, height, bytes = png()) => {
    const node = figma.createRectangle(), original = node.exportAsync, settings = [];
    node.resize(width, height);
    Object.defineProperty(node, 'exportAsync', { configurable: true, value: async options => { await original(options); settings.push(JSON.parse(JSON.stringify(options))); return Uint8Array.from(bytes); } });
    return { node, id: node.id, settings };
  };
  return { fake, figma, run, read, refused, bytesOf, shape };
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, content) => { const path = join(dir, name); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, content); return path; };
  return { dir, put };
}
/** The CLI in front of that plugin. */
async function openLive(t) { const own = open(), files = folder(t), cli = await openCli(t, own.run); cli.requests.length = 0; return Object.assign(cli, own, files, { sent: () => cli.requests.filter(url => !url.startsWith('/next')) }); } // /next is the plugin waiting.

// --- into Figma ---
test('image.create and image.get carry the same bytes', async () => {
  const { figma, read, bytesOf } = open(), bytes = png(3001, 7);
  const { id } = await read({ op: 'image.create', data: base64(bytes), props: { width: 40, fills: 'ignored' } });
  const { fills: [fill], width } = await figma.getNodeByIdAsync(id);
  assert.equal(fill.scaleMode, 'FILL'); assert.equal(width, 40); assert.deepEqual(await bytesOf(fill), bytes);
  assert.deepEqual({ ...await read({ op: 'image.get', nodeId: id }) }, { hash: fill.imageHash, data: base64(bytes) });
  const fit = await read({ op: 'image.create', data: base64(bytes), scaleMode: 'FIT' });
  assert.equal((await figma.getNodeByIdAsync(fit.id)).fills[0].scaleMode, 'FIT');
});

test('an IMAGE paint with data becomes an image fill in children, styles and text ranges', async () => {
  const { figma, run, bytesOf } = open(), paint = seed => ({ type: 'IMAGE', data: base64(png(64, seed)), scaleMode: 'FIT', opacity: 0.5 });
  const { ok, error, refs } = await run(batch(
    { op: 'node.create', kind: 'FRAME', children: [{ kind: 'RECTANGLE', ref: 'photo', props: { fills: ['#FFFFFF', paint(1)] } }, { kind: 'TEXT', ref: 'text', props: { characters: 'Hello' } }] },
    { op: 'style.upsert', kind: 'PAINT', name: 'Hero', ref: 'hero', props: { paints: [{ type: 'IMAGE', data: base64(png(64, 2)) }] } },
    { op: 'text.range', nodeId: '$text', ranges: [{ start: 0, end: 2, fills: [paint(3)] }] }
  ));
  assert.equal(ok, true, error);
  const [, fill] = (await figma.getNodeByIdAsync(refs.photo)).fills, [style] = (await figma.getStyleByIdAsync(refs.hero)).paints, [part] = (await figma.getNodeByIdAsync(refs.text)).getStyledTextSegments(['fills']);
  assert.equal(fill.scaleMode, 'FIT'); assert.equal(fill.opacity, 0.5); assert.equal(style.scaleMode, 'FILL');
  for (const [i, value] of [fill, style, part.fills[0]].entries()) { assert.ok(!('data' in value)); assert.deepEqual(await bytesOf(value), png(64, i + 1)); }
});

test('missing image data is refused before anything runs, and a picture over the limit never reaches Figma', async () => {
  const { figma, refused } = open(), made = { op: 'node.create', kind: 'FRAME' };
  for (const [command, field] of [[{ op: 'image.create' }, 'data'], [{ op: 'image.create', data: [137, 80] }, 'data'], [{ op: 'node.create', kind: 'FRAME', props: { fills: [{ type: 'IMAGE', data: '' }] } }, 'props.fills[0].data']]) {
    const result = await refused(batch(made, command), /base64/);
    assert.equal(result.field, field); assert.equal(result.mayHaveChanges, false); assert.equal(figma.currentPage.children.length, 0);
  }
  await refused({ op: 'image.create', data: base64(png(LIMIT + 1)) }, /5000000/);
  assert.equal(figma.currentPage.children.length, 0);
});

// --- out of Figma ---
test('export gives base64 in each format', async () => {
  const { read, refused, shape } = open(), { id, settings } = shape(100, 50, png(500, 9));
  for (const format of ['PNG', 'JPG', 'SVG', 'PDF']) assert.deepEqual({ ...await read({ op: 'export', nodeId: id, format }) }, { format, data: base64(png(500, 9)) });
  await read({ op: 'export', nodeId: id, scale: 2 });
  const scale = value => ({ type: 'SCALE', value });
  assert.deepEqual(settings, [{ format: 'PNG', constraint: scale(1) }, { format: 'JPG', constraint: scale(1) }, { format: 'SVG' }, { format: 'PDF' }, { format: 'PNG', constraint: scale(2) }]);
  await refused({ op: 'export', nodeId: id, format: 'GIF' }, /PNG, JPG, SVG, PDF/);
  await refused({ op: 'export', nodeId: id, scale: 5 }, /0\.1–4/); await refused({ op: 'export', nodeId: id, max: 0 }, /max/);
  await refused({ op: 'export', nodeId: id, scale: 1, max: 100 }, /max: .*left out when scale/);
  await refused({ op: 'export', nodeId: id, format: 'SVG', max: 100 }, /max: .*left out for SVG/);
});

test('max limits the longer side and never enlarges', async () => {
  const { figma, read, refused, shape } = open();
  for (const [width, height, constraint] of [[4000, 2000, { type: 'WIDTH', value: 1568 }], [2000, 4000, { type: 'HEIGHT', value: 1568 }], [1568, 1568, { type: 'SCALE', value: 1 }], [1040, 705, { type: 'SCALE', value: 1 }], [40, 40, { type: 'SCALE', value: 1 }]]) {
    const { id, settings } = shape(width, height);
    await read({ op: 'export', nodeId: id, max: 1568 });
    assert.deepEqual(settings, [{ format: 'PNG', constraint }], `${width}×${height}`);
  }
  // The picture shows what is rendered: a turned line, or content that sticks out of a small frame.
  const { node, id, settings } = shape(100, 20);
  Object.defineProperty(node, 'absoluteRenderBounds', { value: { x: 0, y: 0, width: 20, height: 6000 } });
  await read({ op: 'export', nodeId: id, max: 1568 });
  assert.deepEqual(settings, [{ format: 'PNG', constraint: { type: 'HEIGHT', value: 1568 } }]);
  const section = figma.createSection(); section.resizeWithoutConstraints(300, 200); // It has no render bounds.
  await read({ op: 'export', nodeId: section.id, max: 1568 });
  await refused({ op: 'export', nodeId: '0:1', max: 1568 }, /page/);
});

test('an answer holds at most 5,000,000 bytes of data and fails at the operation that crosses it', async () => {
  const { read, refused, shape, run } = open(), whole = shape(9, 9, png(LIMIT)).id, over = shape(9, 9, png(LIMIT + 1)).id, large = shape(9, 9, png(3000000)).id;
  const get = nodeId => ({ op: 'export', nodeId });
  assert.equal((await read(get(whole))).data.length, 6666668);
  await refused(get(over), /5000000.*(fewer|smaller)/s);
  const result = await refused(batch(get(large), get(large), get(large)), /5000000.*fewer.*per command/s);
  assert.equal(result.failedIndex, 1); assert.equal(result.completed.length, 1);
  const { id } = await read({ op: 'image.create', data: base64(png(2000001)) });
  assert.equal((await refused(batch(get(large), { op: 'image.get', nodeId: id }), /5000000/)).failedIndex, 1);
  assert.equal((await run(get(large))).ok, true, 'each command starts from zero');
});

test('an answer that the bridge would refuse stops at the operation that crosses the limit', async () => {
  const { read, run, shape } = open(), whole = shape(9, 9, png(LIMIT)).id, body = result => Buffer.byteLength(JSON.stringify(result));
  // Two bytes per letter, so that counting letters would let it pass.
  const text = async letters => ({ op: 'get', nodeId: (await read({ op: 'node.create', kind: 'TEXT', props: { characters: 'é'.repeat(letters), name: 'Long' } })).id, fields: ['characters'] });
  const fits = await run(batch({ op: 'export', nodeId: whole }, await text(600000)));
  assert.equal(fits.ok, true, fits.error); assert.ok(body(fits) < 8 * 1024 * 1024);
  const result = await run(batch({ op: 'export', nodeId: whole }, await text(800000), { op: 'node.create', kind: 'FRAME' }));
  assert.equal(result.ok, false); assert.match(result.error, /over the limit of 8000000.*fewer/); assert.equal(result.failedIndex, 1);
  assert.equal(result.completed.length, 1); assert.ok(body(result) < 8 * 1024 * 1024);
  // Counted in UTF-8 as it is sent, the refs too.
  const { evaluate } = loadPlugin(createFake()), value = ['a', 'é', '€', '😀', '\n', { x: 1 }];
  assert.equal(evaluate('wireSize')(value), body(value));
  assert.equal(evaluate("(() => { const context = { refs: {}, size: 0 }; remember('hero', { id: '1:23' }, context); return context.size; })()"), body(['hero', '1:23']));
});

test('image.get names what is not there', async () => {
  const { figma, read, refused } = open(), node = figma.createRectangle(), image = figma.createImage(Uint8Array.from(png()));
  await refused({ op: 'image.get', nodeId: node.id }, new RegExp(node.id + '.*no image fill'));
  await refused({ op: 'image.get', nodeId: '0:1' }, /no image fill/);
  node.fills = [...node.fills, { type: 'IMAGE', scaleMode: 'FILL', imageHash: image.hash }, { type: 'IMAGE', scaleMode: 'FILL', imageHash: 'abc' }];
  assert.equal((await read({ op: 'image.get', nodeId: node.id })).hash, image.hash);
  assert.equal((await read({ op: 'image.get', nodeId: node.id, index: 1 })).hash, image.hash);
  await refused({ op: 'image.get', nodeId: node.id, index: 0 }, /fills\[0\].*not an image/); await refused({ op: 'image.get', nodeId: node.id, index: -1 }, /index: .*0 or more/);
  await refused({ op: 'image.get', nodeId: node.id, index: 2 }, /not available/);
});

test('the plugin keeps one answer over 1 MB, and never runs a dropped command again', async () => {
  const { run, shape } = open(), first = shape(9, 9, png(800000, 1)), second = shape(9, 9, png(800000, 2)), small = shape(9, 9);
  const get = ({ id }) => ({ op: 'export', nodeId: id });
  await run(get(small), 'small'); await run(get(first), 'first');
  assert.equal((await run(get(first), 'first')).ok, true);
  await run(get(second), 'second');
  const dropped = await run(get(first), 'first');
  assert.equal(dropped.ok, false); assert.match(dropped.error, /1 MB.*ran/s);
  assert.equal((await run(get(second), 'second')).ok, true); assert.equal((await run(get(small), 'small')).ok, true);
  assert.deepEqual([first, second, small].map(item => item.settings.length), [1, 1, 1]);
});

// --- files named in a command ---
test('files are read relative to the command file, wherever a picture can stand', async t => {
  const { cli, figma, put, commands, bytesOf } = await openLive(t);
  put('job/img/hero.png', png(64, 1)); put('job/photo.jpg', jpg(64, 2)); put('job/anim.gif', gif()); put('logo.svg', '\uFEFF<?xml version="1.0"?>\n<!-- a > b -->\n<!DOCTYPE svg PUBLIC "x" "y" [ <!ENTITY ns "z"> ]>\n' + SVG);
  const absolute = put('elsewhere.bin', png(64, 3));
  const image = file => ({ type: 'IMAGE', file, scaleMode: 'FILL' }), sent = batch(
    { op: 'image.create', file: 'img/hero.png', ref: 'hero' }, { op: 'svg.create', file: '../logo.svg' },
    { op: 'node.create', kind: 'FRAME', children: [{ kind: 'FRAME', children: [{ kind: 'RECTANGLE', ref: 'deep', props: { fills: [image('photo.jpg')], strokes: [image(absolute)] } }] }] },
    { op: 'style.upsert', kind: 'PAINT', name: 'Anim', ref: 'anim', props: { paints: [image('./anim.gif')] } }
  );
  const { code, json, out, err } = await cli(['run', put('job/screen.json', JSON.stringify(sent)), ...target]);
  assert.equal(code, 0, out + err);
  const get = async ref => figma.getNodeByIdAsync(json.refs[ref]), deep = await get('deep');
  assert.deepEqual(await bytesOf((await get('hero')).fills[0]), png(64, 1));
  assert.deepEqual(await bytesOf(deep.fills[0]), jpg(64, 2)); assert.deepEqual(await bytesOf(deep.strokes[0]), png(64, 3));
  assert.deepEqual(await bytesOf((await figma.getStyleByIdAsync(json.refs.anim)).paints[0]), gif());
  assert.ok(!JSON.stringify(commands).includes('"file"'), 'the plugin never receives a path'); assert.match(commands[0].commands[1].svg, /<svg/);
});

test('a command on stdin names files from the current folder, and anything else called file stays', async t => {
  const { cli, commands, put } = await openLive(t), path = put('a.png', png());
  assert.equal((await cli(['run', '-', ...target], JSON.stringify({ op: 'image.create', file: relative(process.cwd(), path) }))).code, 0);
  assert.equal(commands[0].data, base64(png()));
  const command = { op: 'node.update', nodeId: '1:2', props: { name: 'file' }, file: 'x', list: [null, 1, { file: 'y' }] };
  assert.deepEqual(await inlineFiles(command, '.'), command);
});

test('a file that Figma cannot place is refused with its path and without its content, and nothing is sent', async t => {
  const { cli, dir, put, sent } = await openLive(t), secret = 'a1b2c3d4'.repeat(8);
  put('session.json', JSON.stringify({ token: secret })); put('key.html', secret); put('renamed.png', secret); put('renamed.svg', secret); put('empty.png', '');
  put('page.svg', '<!doctype html><html><body>' + SVG + '</body></html>'); put('comment.svg', '<!-- <svg> --> ' + secret); put('word.svg', '<svgsecret>'); put('hidden.svg', secret + SVG); put('binary.svg', Buffer.concat([Buffer.from(SVG), Buffer.from([255, 254, 0])]));
  put('photo.webp', picture('RIFF\0\0\0\0WEBP', 64)); put('logo.svg', SVG); put('hero.png', png()); put('hero.png.txt', '\x89PNG');
  try { symlinkSync(join(dir, 'key.html'), join(dir, 'link.png')); } catch { linkSync(join(dir, 'key.html'), join(dir, 'link.png')); } // Windows needs a privilege for symlinks.
  const images = ['session.json', 'key.html', 'renamed.png', 'empty.png', 'photo.webp', 'logo.svg', 'hero.png.txt', 'link.png', join(dir, 'key.html'), '../' + dir.split(/[\\/]/).at(-1) + '/key.html'], svgs = ['key.html', 'renamed.svg', 'page.svg', 'comment.svg', 'word.svg', 'hidden.svg', 'binary.svg', 'hero.png', 'link.png'];
  const cases = [...images.map(file => [{ op: 'image.create', file }, /not a PNG, JPEG or GIF/]), ...images.slice(0, 2).map(file => [{ op: 'node.update', nodeId: '1:2', props: { fills: [{ type: 'IMAGE', file }] } }, /not a PNG, JPEG or GIF/]), ...svgs.map(file => [{ op: 'svg.create', file }, /not an SVG/]),
    ...['.', '..', ''].map(file => [{ op: 'image.create', file }, /not a file/]), ...['none.png', 'https://example.com/a.png', '~/a.png', '%TEMP%/a.png'].map(file => [{ op: 'image.create', file }, /File not found: .*a?\.png/]),
    ...[7, null, ['hero.png'], { path: 'hero.png' }].map(file => [{ op: 'image.create', file }, /file must be a path/]), [{ op: 'image.create', file: 'hero.png\0.txt' }, /null bytes/]];
  for (const [command, message] of cases) {
    const { code, out, err } = await cli(['run', put('command.json', JSON.stringify(batch({ op: 'node.create', kind: 'FRAME' }, command))), ...target]), label = JSON.stringify(command);
    assert.equal(code, 1, label); assert.equal(out, '', label); assert.match(err, message, label); assert.match(err, /^[^\n]+\n$/); assert.ok(!err.includes(secret), label);
    if (typeof command.file === 'string' && command.file && !/^\.|\0|\//.test(command.file)) assert.ok(err.includes(command.file), err);
  }
  assert.deepEqual(sent(), []);
});

test('devices and network paths are never opened', async t => {
  const { cli, put, sent } = await openLive(t), windows = process.platform === 'win32';
  const cases = windows ? [...['NUL', 'CON', 'nul.png', 'COM1'].map(file => [file, /File not found/]), ...['//./NUL', '\\\\.\\CON', '\\\\.\\pipe\\x', '//server.invalid/share/a.png', '\\\\?\\UNC\\server.invalid\\share\\a.png', '\\\\?\\C:\\a.png'].map(file => [file, /network or device path/])]
    : ['/dev/null', '/dev/zero', '/dev/stdin'].map(file => [file, /not a file/]);
  for (const [file, message] of cases) {
    const { code, err } = await cli(['run', put('command.json', JSON.stringify({ op: 'image.create', file })), ...target]);
    assert.equal(code, 1, file); assert.match(err, message, file);
  }
  assert.deepEqual(sent(), []);
});

test('sizes are checked before a file is read and before a command is sent', async t => {
  const { cli, put, sent, commands } = await openLive(t), run = command => cli(['run', put('command.json', JSON.stringify(command)), ...target]);
  put('whole.png', png(LIMIT)); put('over.png', png(LIMIT + 1)); put('half.png', png(3500000)); put('over.svg', SVG + ' '.repeat(1000000));
  for (const [command, message] of [
    [{ op: 'image.create', file: 'over.png' }, /over\.png.*5000001.*5000000/], [{ op: 'svg.create', file: 'over.svg' }, /over\.svg.*1000000/],
    [batch({ op: 'image.create', file: 'half.png' }, { op: 'image.create', file: 'half.png' }), /8 MiB.*nothing was sent.*[Ss]plit/],
    [{ op: 'node.create', kind: 'TEXT', props: { characters: 'é'.repeat(4200000) } }, /8 MiB.*nothing was sent.*[Ss]plit/]
  ]) {
    const { code, out, err } = await run(command);
    assert.equal(code, 1); assert.equal(out, ''); assert.match(err, message);
  }
  assert.deepEqual(commands, []); assert.deepEqual(sent(), []);
  const { code, err } = await run({ op: 'image.create', file: 'whole.png' });
  assert.equal(code, 0, err);
});

// --- files the CLI writes ---
test('export writes the format of the file name and prints only the path', async t => {
  const { cli, dir, commands, shape } = await openLive(t), { id } = shape(4000, 2000, png(500, 4));
  for (const [name, format, args = [], extra = {}] of [['a.png', 'PNG'], ['b.JPG', 'JPG'], ['c.jpeg', 'JPG', ['--scale', '0.5'], { scale: 0.5 }], ['d.svg', 'SVG'], ['new/e.pdf', 'PDF'], ['f.png', 'PNG', ['--max', '800'], { max: 800 }]]) {
    const path = join(dir, name), { code, out, err } = await cli(['export', id, path, ...args, ...target]);
    assert.equal(code, 0, err); assert.equal(out, path + '\n'); assert.deepEqual(readFileSync(path), png(500, 4));
    assert.deepEqual(commands.pop(), { op: 'export', nodeId: id, format, ...extra });
  }
});

test('a relative path is printed as it was given', async t => {
  const { cli, dir, read, shape } = await openLive(t), { id } = shape(40, 40), photo = await read({ op: 'image.create', data: base64(jpg()) }), home = process.cwd(), near = basename(dir);
  // From the folder above it: the temporary folder can be on another drive than the checkout, as on GitHub's Windows runner, and then no relative path leads to it.
  process.chdir(dirname(dir)); t.after(() => process.chdir(home));
  for (const [command, node, name, saved = name] of [['export', id, 'a.png'], ['preview', id, 'new/b.png'], ['image', photo.id, 'c.jpg'], ['image', photo.id, 'new/d.png', 'new/d.png.jpg']]) {
    const { code, out, err } = await cli([command, node, near + '/' + name, ...target]);
    assert.equal(code, 0, err); assert.equal(out, near + '/' + saved + '\n'); assert.ok(existsSync(join(dir, saved)));
  }
});

test('preview is a PNG of at most 1568 pixels', async t => {
  const { cli, dir, commands, shape } = await openLive(t), { id, settings } = shape(4000, 2000), path = join(dir, 'look.png');
  assert.deepEqual(await cli(['preview', id, path, ...target]).then(({ code, out, err }) => ({ code, out, err })), { code: 0, out: path + '\n', err: '' });
  assert.deepEqual(commands, [{ op: 'export', nodeId: id, format: 'PNG', max: 1568 }]); assert.deepEqual(settings[0].constraint, { type: 'WIDTH', value: 1568 }); assert.ok(existsSync(path));
});

test('a file name the plugin cannot produce is refused before anything is sent', async t => {
  const { cli, dir, sent } = await openLive(t);
  for (const [command, name] of [['export', 'a.webp'], ['export', 'a'], ['export', 'png'], ['export', 'a.png.exe'], ['preview', 'a.jpg'], ['preview', 'a.svg'], ['preview', 'a']]) {
    const { code, err } = await cli([command, '1:2', join(dir, name), ...target]);
    assert.equal(code, 1, name); assert.match(err, command === 'export' ? /\.png, \.jpg, \.svg or \.pdf/ : /\.png/, name); assert.ok(err.includes(name));
  }
  assert.deepEqual(sent(), []); assert.deepEqual(readdirSync(dir), []);
});

test('image saves the original under its true extension', async t => {
  const { cli, dir, read } = await openLive(t), { id } = await read({ op: 'image.create', data: base64(jpg(300, 5)) });
  for (const [name, saved] of [['a.jpg', 'a.jpg'], ['b.JPEG', 'b.JPEG'], ['c', 'c.jpg'], ['d.png', 'd.png.jpg']]) {
    const { code, out, err } = await cli(['image', id, join(dir, name), ...target]);
    assert.equal(code, 0, err); assert.equal(out, join(dir, saved) + '\n'); assert.deepEqual(readFileSync(join(dir, saved)), jpg(300, 5));
  }
  const anim = await read({ op: 'image.create', data: base64(gif()) });
  for (const [name, saved] of [['e.gif', 'e.gif'], ['f', 'f.gif']]) assert.equal((await cli(['image', anim.id, join(dir, name), ...target])).out, join(dir, saved) + '\n');
  assert.equal(readdirSync(dir).length, 6);
  const none = await cli(['image', '0:1', join(dir, 'x.png'), ...target]);
  assert.equal(none.code, 1); assert.match(none.err, /no image fill/);
});

test('image names bytes that it does not know .bin, and says so', async t => {
  const { cli, dir, figma, read } = await openLive(t), { id } = await read({ op: 'image.create', data: base64(png()) }), webp = Buffer.from('RIFF0000WEBPVP8 ');
  figma.getImageByHash = () => ({ getBytesAsync: async () => Uint8Array.from(webp) });
  for (const [name, saved] of [['a.png', 'a.png.bin'], ['b', 'b.bin'], ['c.bin', 'c.bin']]) {
    const { code, out, err } = await cli(['image', id, join(dir, name), ...target]);
    assert.equal(code, 0, err); assert.equal(out, join(dir, saved) + '\n'); assert.match(err, /not a PNG, JPEG or GIF/); assert.deepEqual(readFileSync(join(dir, saved)), webp);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['a.png.bin', 'b.bin', 'c.bin']);
});

test('handoff --assets saves each picture once and says which it could not', async t => {
  const { cli, dir, figma, read, commands } = await openLive(t), hash = bytes => figma.createImage(Uint8Array.from(bytes)).hash, paint = imageHash => ({ type: 'IMAGE', scaleMode: 'FILL', imageHash });
  const [one, two, stroke, huge] = [hash(png(64, 1)), hash(jpg(64, 2)), hash(png(64, 3)), hash(png(LIMIT + 1))], rect = (...hashes) => ({ kind: 'RECTANGLE', props: { fills: hashes.map(paint) } });
  const { id } = await read({ op: 'node.create', kind: 'FRAME', children: [rect(one), rect(one, two), { kind: 'FRAME', children: [rect(two), { kind: 'RECTANGLE', props: { fills: [], strokes: [paint(stroke), paint(one)] } }, rect(huge)] }] });
  const first = join(dir, 'package'), { code, json, err } = await cli(['handoff', id, first, '--assets', '--max-nodes', '20', ...target]);
  assert.equal(code, 0, err);
  assert.deepEqual(commands.map(({ op }) => op), ['handoff', 'export', 'image.get', 'image.get', 'image.get']); assert.equal(commands[0].maxNodes, 20);
  assert.deepEqual(readdirSync(join(first, 'assets')).sort(), [one + '.png', two + '.jpg'].sort()); assert.deepEqual(readFileSync(join(first, 'assets', two + '.jpg')), jpg(64, 2));
  assert.ok(json.files.includes(`assets/${one}.png`)); assert.ok(json.warnings.some(text => text.includes(stroke))); assert.ok(json.warnings.some(text => text.includes(huge) && text.includes('5000000')));
  assert.match(readFileSync(join(first, 'README.md'), 'utf8'), /assets\//);
  const again = await cli(['handoff', id, first, '--assets', ...target]);
  assert.equal(again.code, 1); assert.match(again.err, /EEXIST/);
  const plain = await cli(['handoff', id, join(dir, 'plain'), ...target]);
  assert.equal(plain.json.files.length, 6); assert.ok(!existsSync(join(dir, 'plain', 'assets')));
});

test('handoff takes a smaller preview when the full one is over the limit, and says why', async t => {
  const { cli, dir, figma, commands } = await openLive(t), frame = figma.createFrame(), settings = [];
  frame.resize(4000, 2000);
  let small = png(700, 6);
  Object.defineProperty(frame, 'exportAsync', { value: async ({ constraint }) => { settings.push({ ...constraint }); return Uint8Array.from(constraint.type === 'SCALE' ? png(LIMIT + 1) : small); } });
  const { code, json, err } = await cli(['handoff', frame.id, join(dir, 'package'), ...target]);
  assert.equal(code, 0, err);
  assert.deepEqual(commands.map(({ op }) => op), ['handoff', 'export', 'export']); assert.deepEqual(settings, [{ type: 'SCALE', value: 1 }, { type: 'WIDTH', value: 1568 }]);
  assert.deepEqual(readFileSync(join(dir, 'package', 'preview.png')), small);
  assert.equal(json.warnings.length, 1); assert.match(json.warnings[0], /preview\.png.*1568.*5000001 bytes.*limit of 5000000$/); assert.ok(readFileSync(join(dir, 'package', 'README.md'), 'utf8').includes(json.warnings[0]));
  small = png(LIMIT + 1);
  const failed = await cli(['handoff', frame.id, join(dir, 'none'), ...target]);
  assert.equal(failed.code, 1); assert.match(failed.err, /limit of 5000000/); assert.ok(!existsSync(join(dir, 'none')));
});
