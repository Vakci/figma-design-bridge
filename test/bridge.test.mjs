import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import http from 'node:http';
import { createBridge } from '../bridge.mjs';
import { createFake, loadPlugin } from './fake-figma.mjs';

test('authenticated command round trip, single-document ownership, no duplicate delivery', async t => {
  const { server, token } = createBridge({ pollTimeout: 30, commandTimeout: 80 });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, data, extra = {}) => fetch(base + path, { method: data === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Expect-Client': 'first', ...extra }, body: data === undefined ? undefined : JSON.stringify(data) });
  assert.equal((await fetch(base + '/status')).status, 401);
  assert.equal((await call('/status', undefined, { Origin: 'https://evil.example' })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const req = http.get(base + '/status', { headers: { Host: 'evil.example', Authorization: `Bearer ${token}` } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(badHost, 403);
  assert.equal((await call('/command', { op: 'document' })).status, 503);
  assert.equal((await call('/connect', { clientId: 'first', document: 'Example' }, { Origin: 'null' })).status, 200);
  assert.equal((await call('/connect', { clientId: 'other' })).status, 409);
  const waiting = call('/next?clientId=first');
  const command = call('/command', { op: 'document' });
  const delivered = await (await waiting).json();
  assert.equal(delivered.command.op, 'document');
  assert.equal((await call('/command', { op: 'node.create' })).status, 409);
  assert.equal((await call('/next?clientId=first')).status, 204, 'never redeliver a running mutation');
  assert.equal((await call('/result', { clientId: 'other', id: delivered.id, result: { ok: true } })).status, 409);
  const result = { clientId: 'first', id: delivered.id, result: { ok: true, data: 'done' } };
  assert.equal((await call('/result', result)).status, 200);
  assert.equal((await (await command).json()).data, 'done');
  assert.equal((await call('/result', result)).status, 200, 'result acknowledgment is idempotent');
  assert.equal((await (await call('/result/' + delivered.id)).json()).result.data, 'done');
  const lateCommand = call('/command', { op: 'node.create' });
  const lateJob = await (await call('/next?clientId=first')).json();
  assert.equal((await lateCommand).status, 504);
  assert.equal((await call('/command', { op: 'node.create' })).status, 409, 'unknown outcome blocks retries');
  await call('/result', { clientId: 'first', id: lateJob.id, result: { ok: true, data: 'late' } });
  assert.equal((await (await call('/result/' + lateJob.id)).json()).result.data, 'late');
  await call('/disconnect', { clientId: 'first' });
  assert.equal((await (await call('/status')).json()).connected, false);
});

test('the history keeps only the latest answer over 1 MB', async t => {
  const { server, token } = createBridge();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = async (path, data) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: data ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Expect-Client': 'first' }, body: data && JSON.stringify(data) })).json();
  await call('/connect', { clientId: 'first' });
  const ids = [];
  for (const size of [10, 1000001, 10, 1000001, 10]) {
    const waiting = call('/next?clientId=first'), command = call('/command', { op: 'export' }), { id } = await waiting;
    await call('/result', { clientId: 'first', id, result: { ok: true, data: 'x'.repeat(size) } });
    assert.equal((await command).data.length, size); ids.push(id);
  }
  const kept = [];
  for (const id of ids) kept.push('result' in await call('/result/' + id));
  assert.deepEqual(kept, [true, false, true, true, true]);
});

test('plugin validates operations, cleans failed creations, resolves batch refs and deduplicates IDs', async () => {
  const fake = createFake(), { figma } = fake, plugin = loadPlugin(fake), page = figma.currentPage;
  const run = (id, command) => plugin.run(command, id);
  const has = async id => await figma.getNodeByIdAsync(id) !== null;
  const spy = (target, name, before) => { const original = target[name]; Object.defineProperty(target, name, { configurable: true, value: (...args) => { before(...args); return original(...args); } }); };
  let undo = 0;
  spy(figma, 'commitUndo', () => { undo++; });
  let result = await run('one', { op: 'batch', commands: [
    { op: 'node.create', kind: 'RECTANGLE', ref: 'box', props: { name: 'Box', width: 120, fills: [{ type: 'SOLID', color: '#11223380' }] } },
    { op: 'node.update', nodeId: '$box', props: { x: 20 } }
  ] });
  assert.equal(result.ok, true);
  const boxId = result.refs.box, box = await figma.getNodeByIdAsync(boxId);
  assert.equal(box.x, 20);
  assert.equal(box.fills[0].opacity, 128 / 255);
  const count = page.children.length;
  await run('one', { op: 'node.create', kind: 'RECTANGLE' });
  assert.equal(page.children.length, count, 'same command ID cannot create twice');
  result = await run('bad', { op: 'node.create', kind: 'RECTANGLE', props: { id: 'overwritten' } });
  assert.equal(result.ok, false); assert.equal(page.children.length, count, 'invalid creation is cleaned up');
  result = await run('partial', { op: 'batch', commands: [ { op: 'node.create', kind: 'RECTANGLE' }, { op: 'node.update', nodeId: '9:9', props: { x: 8 } } ] });
  assert.equal(result.ok, false); assert.equal(result.failedIndex, 1); assert.equal(result.completed.length, 1); assert.equal(result.mayHaveChanges, true);
  // Hex COLOR variables and non-Error throws must both round-trip.
  const collection = (await run('collection', { op: 'collection.upsert', name: 'Tokens' })).data;
  result = await run('hexvar', { op: 'variable.upsert', collectionId: collection.id, name: 'color/canvas', type: 'COLOR', value: '#F3F4F6' });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.data, { id: result.data.id });
  const { collections, variables } = (await run('read-variables', { op: 'variables' })).data;
  assert.equal(variables[0].valuesByMode[collections[0].defaultModeId], '#F3F4F6');
  figma.variables.createVariable = () => { throw 'plain string failure'; };
  result = await run('strerr', { op: 'variable.upsert', collectionId: collection.id, name: 'color/other', type: 'COLOR', value: '#000000' });
  assert.equal(result.ok, false); assert.equal(result.error, 'plain string failure', 'non-Error throws keep their message');
  result = await run('delete', { op: 'node.delete', nodeId: boxId });
  assert.equal(result.ok, false); assert.ok(await has(boxId));
  let conversions = 0;
  spy(figma, 'createComponentFromNode', () => { conversions++; });
  result = await run('convert', { op: 'component.fromNode', nodeId: boxId, ref: 'converted', return: 'node' });
  assert.equal(result.ok, true); assert.equal(result.refs.converted, boxId);
  assert.equal(result.data.name, 'Box'); assert.equal(result.data.x, 20);
  result = await run('convert-again', { op: 'component.fromNode', nodeId: boxId });
  assert.equal(result.ok, false); assert.equal(conversions, 1);
  const order = () => page.children.map(n => n.id), orderBefore = order();
  result = await run('invalid-index', { op: 'node.update', nodeId: boxId, parentId: page.id, index: -1 });
  assert.equal(result.ok, false); assert.deepEqual(order(), orderBefore);
  await run('move-last', { op: 'node.update', nodeId: boxId, parentId: page.id });
  assert.equal(order().at(-1), boxId);
  result = await run('reorder', { op: 'node.update', nodeId: boxId, parentId: page.id, index: 0 });
  assert.equal(result.ok, true); assert.equal(order()[0], boxId);
  const { propertyName } = (await run('property', { op: 'component.property', nodeId: boxId, name: 'Checked', type: 'BOOLEAN', defaultValue: true })).data;
  const layer = (await run('layer', { op: 'node.create', kind: 'RECTANGLE', parentId: boxId })).data;
  result = await run('property-reference', { op: 'node.update', nodeId: layer.id, props: { componentPropertyReferences: { visible: propertyName } }, return: 'node' });
  assert.equal(result.ok, true, result.error); assert.equal(result.data.componentPropertyReferences.visible, propertyName);
  Object.defineProperty(box, 'variantProperties', { get() { throw new Error('Component set has existing errors'); } });
  result = await run('inspect-broken-variant', { op: 'get', nodeId: boxId });
  assert.equal(result.ok, true); assert.equal(result.data.name, 'Box'); assert.match(result.data.warnings[0], /existing errors/);
  const instanceId = (await run('instance', { op: 'component.instance', componentId: boxId })).data.id;
  Object.defineProperty(box, 'getCSSAsync', { value: async () => ({ display: 'flex' }) });
  const undoBeforeExport = undo;
  result = await run('handoff', { op: 'handoff', nodeId: instanceId });
  assert.equal(result.ok, true); assert.equal(result.data.root.mainComponentId, boxId);
  assert.equal(result.data.components[0].css.display, 'flex'); assert.equal(undo, undoBeforeExport);
  result = await run('handoff-too-large', { op: 'handoff', nodeId: instanceId, maxNodes: 1 });
  assert.equal(result.ok, false); assert.equal(result.mayHaveChanges, false);
  let imageCalls = 0;
  spy(figma, 'createImage', bytes => { imageCalls++; assert.deepEqual(Array.from(bytes), [137, 80, 78, 71]); });
  result = await run('image', { op: 'image.create', data: 'iVBORw==', ref: 'photo', props: { name: 'Hero photo', width: 640, height: 480 }, return: 'node' });
  assert.equal(result.ok, true); assert.ok(figma.getImageByHash((await figma.getNodeByIdAsync(result.refs.photo)).fills[0].imageHash));
  assert.equal(result.data.width, 640); assert.equal(result.data.height, 480);
  for (const data of ['', 'not base64!', [137, 80], undefined, 'A'.repeat(6666672)]) {
    result = await run('invalid-image-' + String(data).slice(0, 9), { op: 'image.create', data });
    assert.equal(result.ok, false);
  }
  assert.equal(imageCalls, 1, 'invalid image data never reaches Figma');
  spy(figma, 'createNodeFromSvg', svg => { assert.ok(svg.length > 1000); });
  result = await run('large-logo', { op: 'svg.create', svg: '<svg>' + ' '.repeat(2000) + '</svg>' });
  assert.equal(result.ok, true);
  result = await run('oversized-svg', { op: 'svg.create', svg: 'x'.repeat(1000001) });
  assert.equal(result.ok, false);
  const make = () => figma.createRectangle();
  result = await run('group', { op: 'batch', commands: [
    { op: 'node.group', nodeIds: [make().id, make().id], ref: 'g', props: { name: 'Pair' }, return: 'node' },
    { op: 'node.boolean', operation: 'UNION', nodeIds: ['$g', make().id], ref: 'u', return: 'node' },
    { op: 'node.flatten', nodeIds: ['$u'], ref: 'v', return: 'node' }
  ] });
  assert.equal(result.ok, true, result.error); assert.equal(result.data[0].name, 'Pair');
  assert.equal(result.data[1].type, 'BOOLEAN_OPERATION'); assert.equal(result.data[2].type, 'VECTOR');
  assert.equal((await figma.getNodeByIdAsync(result.refs.v)).type, 'VECTOR');
  const a = make(), b = make();
  result = await run('boolean-one', { op: 'node.boolean', operation: 'SUBTRACT', nodeIds: [a.id] });
  assert.equal(result.ok, false);
  result = await run('boolean-bad-op', { op: 'node.boolean', operation: 'node.group', nodeIds: [a.id, b.id] });
  assert.equal(result.ok, false);
  const g2 = figma.group([a, b], page).id;
  result = await run('ungroup', { op: 'node.ungroup', nodeId: g2 });
  assert.equal(result.ok, true); assert.deepEqual(result.data, { id: g2, childIds: [a.id, b.id] }); assert.ok(!await has(g2));
  result = await run('ungroup-page', { op: 'node.ungroup', nodeId: page.id });
  assert.equal(result.ok, false);
  const createLabel = async () => (await run('label-' + page.children.length, { op: 'node.create', kind: 'TEXT', props: { characters: 'Hello world', fontSize: 16 } })).data.id;
  const label = await figma.getNodeByIdAsync(await createLabel()), rangeCalls = [], loadedFonts = [];
  const textStyle = (await run('text-style', { op: 'style.upsert', kind: 'TEXT', name: 'Body' })).data.id;
  spy(figma, 'loadFontAsync', ({ family, style }) => { loadedFonts.push({ family, style }); });
  for (const key of ['FontName', 'FontSize', 'Fills']) spy(label, 'setRange' + key, (s, e, v) => rangeCalls.push([key, s, e, v]));
  spy(label, 'setRangeTextStyleIdAsync', (s, e, v) => rangeCalls.push(['TextStyleId', s, e, v]));
  result = await run('range', { op: 'text.range', nodeId: label.id, ranges: [
    { start: 0, end: 5, fontSize: 20, fontName: { family: 'Inter', style: 'Bold' } },
    { start: 6, end: 11, fills: [{ type: 'SOLID', color: '#FF0000' }], textStyleId: textStyle }
  ] });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(rangeCalls.map(c => c[0]), ['FontName', 'FontSize', 'Fills', 'TextStyleId'], 'font is set before size within a range');
  assert.deepEqual(loadedFonts.slice(-3), [{ family: 'Inter', style: 'Regular' }, { family: 'Inter', style: 'Bold' }, { family: 'Inter', style: 'Regular' }], 'the last one belongs to the style');
  assert.equal(rangeCalls[2][3][0].color.r, 1);
  for (const ranges of [[{ start: 0, end: 12, fontSize: 1 }], [{ start: 3, end: 3 }], [{ start: 0, end: 2, opacity: 0.5 }], []]) {
    result = await run('bad-range-' + JSON.stringify(ranges), { op: 'text.range', nodeId: label.id, ranges });
    assert.equal(result.ok, false);
  }
  const mixedLabel = await createLabel();
  await run('mix', { op: 'text.range', nodeId: mixedLabel, ranges: [{ start: 0, end: 5, fontSize: 20 }] });
  result = await run('read-mixed', { op: 'get', nodeId: mixedLabel, depth: 0 });
  assert.equal(result.data.fontSize, 'MIXED'); assert.equal(result.data.textSegments.length, 2);
  result = await run('mask', { op: 'node.update', nodeId: figma.createSection().id, props: { isMask: true } });
  assert.equal(result.ok, false, 'property must exist on the node type');
  result = await run('mask-ok', { op: 'node.update', nodeId: a.id, props: { isMask: true } });
  assert.equal(result.ok, true); assert.equal(a.isMask, true);
  assert.ok(undo >= 2);
  const html = await readFile(new URL('../plugin/ui.html', import.meta.url), 'utf8');
  const posted = [], elements = new Map();
  const parent = { postMessage: m => posted.push(m) };
  const ui = vm.createContext({
    window: {}, parent, crypto: { getRandomValues: array => array.fill(1) },
    document: { getElementById: id => { if (!elements.has(id)) elements.set(id, { value: '', classList: { toggle() {} } }); return elements.get(id); } },
    setTimeout, AbortController, AbortSignal
  });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], ui);
  assert.equal(posted[0].pluginMessage.type, 'ready', 'UI initializes without crypto.randomUUID');
  ui.window.onmessage({ source: null, data: { pluginMessage: { type: 'context', document: 'Test', page: 'Page', selection: 0 } } });
  assert.match(elements.get('context').textContent, /Test \/ Page/);
});
