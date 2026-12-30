import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import http from 'node:http';
import { createBridge } from '../bridge.mjs';

test('authenticated command round trip, single-document ownership, no duplicate delivery', async t => {
  const { server, token } = createBridge({ pollTimeout: 30, commandTimeout: 80 });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, data, extra = {}) => fetch(base + path, { method: data === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra }, body: data === undefined ? undefined : JSON.stringify(data) });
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

test('plugin validates operations, cleans failed creations, resolves batch refs and deduplicates IDs', async () => {
  const nodes = new Map(), messages = [];
  let sequence = 0, undo = 0;
  const page = { id: 'page', name: 'Page 1', type: 'PAGE', children: [], selection: [], appendChild(child) { if (child.parent) child.parent.children = child.parent.children.filter(n => n !== child); this.children.push(child); child.parent = this; } };
  const make = () => {
    const result = { id: String(++sequence), name: 'Rectangle', type: 'RECTANGLE', width: 100, height: 100, fills: [], x: 0, y: 0,
      resize(w, h) { this.width = w; this.height = h; },
      remove() { this.removed = true; nodes.delete(this.id); if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
    };
    nodes.set(result.id, result); page.appendChild(result); return result;
  };
  const figma = { currentPage: page, root: { name: 'Test', children: [page] }, ui: { postMessage: m => messages.push(m) }, showUI() {}, on() {}, commitUndo() { undo++; }, createRectangle: make, getNodeByIdAsync: async id => nodes.get(id), clientStorage: { getAsync: async () => '' }, viewport: { scrollAndZoomIntoView() {} } };
  const context = vm.createContext({ figma, __html__: '', console });
  const source = await readFile(new URL('../plugin/code.js', import.meta.url), 'utf8');
  vm.runInContext(source, context);
  const run = async (id, command) => { await figma.ui.onmessage({ type: 'command', id, command }); return messages.filter(m => m.type === 'result').at(-1).result; };
  let result = await run('one', { op: 'batch', commands: [
    { op: 'node.create', kind: 'RECTANGLE', ref: 'box', props: { name: 'Box', width: 120, fills: [{ type: 'SOLID', color: '#11223380' }] } },
    { op: 'node.update', nodeId: '$box', props: { x: 20 } }
  ] });
  assert.equal(result.ok, true);
  assert.equal(nodes.get(result.refs.box).x, 20);
  assert.equal(nodes.get(result.refs.box).fills[0].opacity, 128 / 255);
  const count = nodes.size;
  await run('one', { op: 'node.create', kind: 'RECTANGLE' });
  assert.equal(nodes.size, count, 'same command ID cannot create twice');
  result = await run('bad', { op: 'node.create', kind: 'RECTANGLE', props: { id: 'overwritten' } });
  assert.equal(result.ok, false); assert.equal(nodes.size, count, 'invalid creation is cleaned up');
  result = await run('partial', { op: 'batch', commands: [ { op: 'node.create', kind: 'RECTANGLE' }, { op: 'node.update', nodeId: '$missing', props: { x: 8 } } ] });
  assert.equal(result.ok, false); assert.equal(result.failedIndex, 1); assert.equal(result.completed.length, 1); assert.equal(result.mayHaveChanges, true);
  // Hex COLOR variables and non-Error throws must both round-trip.
  const variables = new Map(); let varSeq = 0;
  const collection = { id: 'VariableCollectionId:1', name: 'Tokens', modes: [{ name: 'Mode 1', modeId: 'm1' }], defaultModeId: 'm1', variableIds: [] };
  figma.variables = {
    getLocalVariableCollectionsAsync: async () => [collection],
    getVariableCollectionByIdAsync: async id => id === collection.id ? collection : null,
    getLocalVariablesAsync: async () => [...variables.values()],
    createVariable(name, coll, type) {
      const v = { id: 'VariableID:' + (++varSeq), name, resolvedType: type, variableCollectionId: coll.id, valuesByMode: {}, scopes: ['ALL_SCOPES'],
        setValueForMode(mode, value) { if (type === 'COLOR' && typeof value !== 'object') throw 'in setValueForMode: Expected RGBA'; this.valuesByMode[mode] = value; },
        remove() { variables.delete(this.id); } };
      variables.set(v.id, v); return v;
    }
  };
  result = await run('hexvar', { op: 'variable.upsert', collectionId: collection.id, name: 'color/canvas', type: 'COLOR', value: '#F3F4F6' });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(Object.keys(result.data.valuesByMode.m1), ['r', 'g', 'b', 'a']);
  figma.variables.createVariable = () => { throw 'plain string failure'; };
  result = await run('strerr', { op: 'variable.upsert', collectionId: collection.id, name: 'color/other', type: 'COLOR', value: '#000000' });
  assert.equal(result.ok, false); assert.equal(result.error, 'plain string failure', 'non-Error throws keep their message');
  result = await run('delete', { op: 'node.delete', nodeId: '1' });
  assert.equal(result.ok, false); assert.ok(nodes.has('1'));
  let conversions = 0;
  figma.createComponentFromNode = target => { conversions++; target.type = 'COMPONENT'; return target; };
  result = await run('convert', { op: 'component.fromNode', nodeId: '1', ref: 'converted' });
  assert.equal(result.ok, true); assert.equal(result.refs.converted, '1');
  assert.equal(result.data.name, 'Box'); assert.equal(result.data.x, 20);
  result = await run('convert-again', { op: 'component.fromNode', nodeId: '1' });
  assert.equal(result.ok, false); assert.equal(conversions, 1);
  nodes.set(page.id, page);
  page.insertChild = (index, child) => { page.appendChild(child); page.children.pop(); page.children.splice(index, 0, child); };
  const orderBefore = page.children.map(n => n.id);
  result = await run('invalid-index', { op: 'node.update', nodeId: '1', parentId: page.id, index: -1 });
  assert.equal(result.ok, false); assert.deepEqual(page.children.map(n => n.id), orderBefore);
  result = await run('reorder', { op: 'node.update', nodeId: '1', parentId: page.id, index: 0 });
  assert.equal(result.ok, true); assert.equal(page.children[0].id, '1');
  nodes.get('1').componentPropertyReferences = null;
  result = await run('property-reference', { op: 'node.update', nodeId: '1', props: { componentPropertyReferences: { visible: 'Checked#1:0' } } });
  assert.equal(result.ok, true); assert.equal(result.data.componentPropertyReferences.visible, 'Checked#1:0');
  Object.defineProperty(nodes.get('1'), 'variantProperties', { get() { throw new Error('Component set has existing errors'); } });
  result = await run('inspect-broken-variant', { op: 'get', nodeId: '1' });
  assert.equal(result.ok, true); assert.equal(result.data.name, 'Box'); assert.match(result.data.warnings[0], /existing errors/);
  for (const kind of ['Paint', 'Text', 'Effect', 'Grid']) figma['getLocal' + kind + 'StylesAsync'] = async () => [];
  figma.variables = { getLocalVariablesAsync: async () => [], getLocalVariableCollectionsAsync: async () => [] };
  const main = { id: 'main', type: 'COMPONENT', name: 'Button', children: [], getCSSAsync: async () => ({ display: 'flex' }) };
  nodes.get('1').type = 'INSTANCE';
  nodes.get('1').getMainComponentAsync = async () => main;
  nodes.get('1').getCSSAsync = async () => ({ width: '120px' });
  const undoBeforeExport = undo;
  result = await run('handoff', { op: 'handoff', nodeId: '1' });
  assert.equal(result.ok, true); assert.equal(result.data.root.mainComponentId, 'main');
  assert.equal(result.data.components[0].css.display, 'flex'); assert.equal(undo, undoBeforeExport);
  result = await run('handoff-too-large', { op: 'handoff', nodeId: '1', maxNodes: 1 });
  assert.equal(result.ok, false); assert.equal(result.mayHaveChanges, false);
  let imageCalls = 0;
  figma.createImage = bytes => { imageCalls++; assert.deepEqual(Array.from(bytes), [137, 80, 78, 71]); return { hash: 'photo-hash' }; };
  result = await run('image', { op: 'image.create', bytes: [137, 80, 78, 71], ref: 'photo', props: { name: 'Hero photo', width: 640, height: 480 } });
  assert.equal(result.ok, true); assert.equal(nodes.get(result.refs.photo).fills[0].imageHash, 'photo-hash');
  assert.equal(result.data.width, 640); assert.equal(result.data.height, 480);
  for (const bytes of [[], [-1], [256], [1.5], ['1'], new Array(1500001).fill(0)]) {
    result = await run('invalid-image-' + bytes.length + '-' + bytes[0], { op: 'image.create', bytes });
    assert.equal(result.ok, false);
  }
  assert.equal(imageCalls, 1, 'invalid image data never reaches Figma');
  figma.createNodeFromSvg = svg => { assert.ok(svg.length > 1000); return make(); };
  result = await run('large-logo', { op: 'svg.create', svg: '<svg>' + ' '.repeat(2000) + '</svg>' });
  assert.equal(result.ok, true);
  result = await run('oversized-svg', { op: 'svg.create', svg: 'x'.repeat(1000001) });
  assert.equal(result.ok, false);
  figma.mixed = Symbol('mixed');
  figma.loadFontAsync = async font => { loadedFonts.push(font); };
  const loadedFonts = [];
  const typed = (type, list, parent) => { const n = make(); n.type = type; n.children = list; list.forEach(c => { c.parent = n; }); parent.appendChild(n); return n; };
  figma.group = (list, parent) => typed('GROUP', list, parent);
  figma.union = (list, parent) => typed('BOOLEAN_OPERATION', list, parent);
  figma.flatten = (list, parent) => typed('VECTOR', list, parent);
  figma.ungroup = target => { const kids = target.children.slice(); kids.forEach(c => page.appendChild(c)); target.remove(); return kids; };
  const a = make(), b = make();
  result = await run('group', { op: 'batch', commands: [
    { op: 'node.group', nodeIds: [a.id, b.id], ref: 'g', props: { name: 'Pair' } },
    { op: 'node.boolean', operation: 'UNION', nodeIds: ['$g', make().id], ref: 'u' },
    { op: 'node.flatten', nodeIds: ['$u'], ref: 'v' }
  ] });
  assert.equal(result.ok, true); assert.equal(nodes.get(result.refs.g).name, 'Pair');
  assert.equal(nodes.get(result.refs.u).type, 'BOOLEAN_OPERATION'); assert.equal(nodes.get(result.refs.v).type, 'VECTOR');
  result = await run('boolean-one', { op: 'node.boolean', operation: 'SUBTRACT', nodeIds: [a.id] });
  assert.equal(result.ok, false);
  result = await run('boolean-bad-op', { op: 'node.boolean', operation: 'node.group', nodeIds: [a.id, b.id] });
  assert.equal(result.ok, false);
  const g2 = typed('GROUP', [a, b], page);
  result = await run('ungroup', { op: 'node.ungroup', nodeId: g2.id });
  assert.equal(result.ok, true); assert.equal(result.data.length, 2); assert.ok(!nodes.has(g2.id));
  result = await run('ungroup-page', { op: 'node.ungroup', nodeId: page.id });
  assert.equal(result.ok, false);
  const label = make(), rangeCalls = [];
  Object.assign(label, { type: 'TEXT', characters: 'Hello world', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 16 });
  for (const key of ['FontName', 'FontSize', 'Fills']) label['setRange' + key] = (s, e, v) => rangeCalls.push([key, s, e, v]);
  label.setRangeTextStyleIdAsync = async (s, e, v) => rangeCalls.push(['TextStyleId', s, e, v]);
  result = await run('range', { op: 'text.range', nodeId: label.id, ranges: [
    { start: 0, end: 5, fontSize: 20, fontName: { family: 'Inter', style: 'Bold' } },
    { start: 6, end: 11, fills: [{ type: 'SOLID', color: '#FF0000' }], textStyleId: 'S:1,' }
  ] });
  assert.equal(result.ok, true);
  assert.deepEqual(rangeCalls.map(c => c[0]), ['FontName', 'FontSize', 'Fills', 'TextStyleId'], 'font is set before size within a range');
  assert.deepEqual(loadedFonts.slice(-2), [{ family: 'Inter', style: 'Regular' }, { family: 'Inter', style: 'Bold' }]);
  assert.equal(rangeCalls[2][3][0].color.r, 1);
  for (const ranges of [[{ start: 0, end: 12, fontSize: 1 }], [{ start: 3, end: 3 }], [{ start: 0, end: 2, opacity: 0.5 }], []]) {
    result = await run('bad-range-' + JSON.stringify(ranges), { op: 'text.range', nodeId: label.id, ranges });
    assert.equal(result.ok, false);
  }
  label.fontSize = figma.mixed;
  label.getStyledTextSegments = () => [{ start: 0, end: 5, fontSize: 20 }, { start: 5, end: 11, fontSize: 16 }];
  result = await run('read-mixed', { op: 'get', nodeId: label.id, depth: 0 });
  assert.equal(result.data.fontSize, 'MIXED'); assert.equal(result.data.textSegments.length, 2);
  result = await run('mask', { op: 'node.update', nodeId: a.id, props: { isMask: true } });
  assert.equal(result.ok, false, 'property must exist on the node type');
  a.isMask = false;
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
