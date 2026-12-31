// Which document gets the connection, which command it accepts, and recovery from interruptions.
// The panel tests run the real script of plugin/ui.html with a clock that only the test advances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createBridge } from '../bridge.mjs';
import { main } from '../cli.mjs';
import { VERSION } from '../client.mjs';
import { writeSession } from '../session.mjs';
import { createFake, loadPlugin } from './fake-figma.mjs';

const SCRIPT = readFileSync(new URL('../plugin/ui.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const key = () => randomBytes(32).toString('hex');
const A = 'aaaaaa' + '1'.repeat(26), B = 'bbbbbb' + '2'.repeat(26);
const turn = () => new Promise(resolve => setImmediate(resolve));
async function until(check, what) {
  for (const end = Date.now() + 5000; Date.now() < end; await turn()) { const value = await check(); if (value) return value; }
  assert.fail('Never happened: ' + what);
}
/** Moves the clock past the 30 s in which a silent panel counts as connected. */
const silence = t => { const { now } = Date; t.mock.method(Date, 'now', () => now() + 31000); };
const stop = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

/** A bridge on an ephemeral port with its session folder, a direct HTTP client and the CLI pointed at both. */
async function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-'));
  const self = { dir, token: key(), port: 0, requests: [] };
  self.open = async () => {
    self.server = createBridge({ token: self.token, onRotate: async next => { self.token = next; await writeSession(dir, next); }, ...options }).server;
    self.server.prependListener('request', req => self.requests.push(req.url.split('?')[0]));
    self.server.listen(self.port, '127.0.0.1'); await once(self.server, 'listening');
    self.port = self.server.address().port;
  };
  self.close = () => stop(self.server);
  self.call = async (path, data, { token = self.token, target, signal } = {}) => {
    const response = await fetch(`http://127.0.0.1:${self.port}${path}`, {
      method: data === undefined ? 'GET' : 'POST', signal, body: data === undefined ? undefined : JSON.stringify(data),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(target && { 'X-Expect-Client': target }) }
    });
    const text = await response.text();
    return { ...(text && JSON.parse(text)), code: response.status };
  };
  self.connect = (clientId, document, extra) => self.call('/connect', { clientId, document, ...extra });
  self.status = () => self.call('/status');
  self.next = (clientId, extra) => self.call('/next?clientId=' + clientId, undefined, extra);
  /** Resolves when the bridge holds a poll of this client. */
  self.poll = async clientId => {
    const before = self.requests.length, cut = new AbortController(), answer = self.next(clientId, { signal: cut.signal });
    answer.catch(() => {});
    await until(() => self.requests.slice(before).includes('/next'), 'poll');
    await self.status();
    return { answer, cut: () => cut.abort() };
  };
  self.cli = async (...args) => {
    const out = [], err = [];
    const code = await main(args, { dir, port: self.port, log: line => out.push(line), error: line => err.push(line) });
    assert.ok(![...out, ...err].join('\n').includes(self.token), args[0] + ' printed the key');
    return { code, err: err.join('\n'), out: out.join('\n'), get json() { return JSON.parse(out.join('\n')); } };
  };
  await writeSession(dir, self.token);
  await self.open();
  t.after(async () => { await self.close(); rmSync(dir, { recursive: true, force: true }); });
  return self;
}

const SMALL = '200×0', OPEN = '360×460'; // The two sizes of the plugin's window.
/** The panel. `fetch` is a stub or a bridge from setup(); `plugin` answers the messages the panel posts. The real plugin on `fake` sizes the window. */
function openPanel(t, { fake, fetch: answer, bridge, plugin = () => {}, token = bridge ? bridge.token : key(), document = 'Doc' }) {
  const timers = [], delays = [], requests = [], elements = {}, aside = [], opened = [];
  let now = 0;
  const own = !fake;
  if (own) loadPlugin(fake = createFake());
  // Document names and errors are untrusted text, so writing markup throws.
  const markup = { get() { throw new Error('The panel used markup'); }, set() { throw new Error('The panel wrote markup'); } };
  const element = id => elements[id] ||= Object.defineProperties(
    { textContent: '', hidden: false, disabled: false, classes: new Set(), classList: { toggle(name, on) { if (on) element(id).classes.add(name); else element(id).classes.delete(name); } } },
    { innerHTML: markup, outerHTML: markup, insertAdjacentHTML: markup });
  const receive = message => context.window.onmessage({ data: { pluginMessage: message } });
  const cut = new AbortController();
  const context = vm.createContext({
    window: {}, document: { getElementById: element }, AbortController, AbortSignal,
    crypto: { getRandomValues: array => array.map((_, i) => { array[i] = randomBytes(1)[0]; return array[i]; }) && array },
    parent: { postMessage: ({ pluginMessage }) => { if (pluginMessage.type === 'panel') { opened.push(pluginMessage.open); if (own) fake.ui.send(pluginMessage); } plugin(pluginMessage, receive); } },
    // The 3 s before the panel closes and the 60 s of a command pass with pass(), apart from the pauses of the connection, which tick() ends.
    setTimeout: (run, ms) => { if (ms === 3000 || ms === 60000) { const timer = { run, ms, at: now + ms }; aside.push(timer); return timer; } const timer = { run, ms }; timers.push(timer); delays.push(ms); return timer; },
    clearTimeout: timer => { for (const list of [timers, aside]) { const index = list.indexOf(timer); if (index >= 0) list.splice(index, 1); } },
    fetch: async (url, init) => {
      const path = url.replace('http://localhost:3847', ''), body = init.body && JSON.parse(init.body);
      requests.push({ url, path: path.split('?')[0], body, headers: init.headers });
      if (!bridge) return answer(path.split('?')[0], body, init);
      return fetch(`http://127.0.0.1:${bridge.port}${path}`, { ...init, signal: AbortSignal.any([init.signal, cut.signal]) });
    }
  });
  vm.runInContext(SCRIPT, context);
  t.after(() => cut.abort());
  const self = {
    delays, requests, element, receive,
    clientId: vm.runInContext('clientId', context),
    get target() { return self.clientId.slice(0, 6); },
    text: () => element('statusText').textContent + '\n' + element('log').textContent,
    connected: () => element('status').classes.has('connected'),
    idle: () => vm.runInContext('!running', context),
    press: id => element(id).onclick(),
    count: path => requests.filter(item => item.path === path).length,
    /** Waits for the panel's next pause, ends it and returns its length. */
    async tick() { const timer = await until(() => timers.shift(), 'a pause of the panel'); timer.run(); return timer.ms; },
    /** What the panel asked of the plugin, in order: true for the open panel, false for the small window, which is the start. */
    opened, get size() { const { width, height } = fake.ui.window; return width + '×' + height; },
    /** Whether the 3 s are running; pass3s() ends them. */
    get closing() { const waits = aside.filter(timer => timer.ms === 3000); assert.ok(waits.length < 2, 'two waits at once'); return waits.length === 1; },
    pass3s() { assert.ok(self.closing, 'the panel is not about to close'); self.pass(3000); },
    pass(ms) { now += ms; for (const timer of aside.filter(item => item.at <= now)) { aside.splice(aside.indexOf(timer), 1); timer.run(); } },
    close: () => cut.abort(),
    settings: () => receive({ type: 'settings', token })
  };
  receive({ type: 'context', document, page: 'Page 1', selection: 0 });
  return self;
}
/** The panel wired to the real plugin code on the fake, as Figma would run them together. */
function openPlugin(t, bridge, name) {
  const fake = createFake();
  fake.figma.root.name = name;
  loadPlugin(fake, { key: bridge.token + '\n' });
  const early = [];
  let deliver = message => early.push(message);
  for (const type of ['context', 'settings', 'result']) fake.ui.answer(type, message => { deliver(message); });
  const panel = openPanel(t, { fake, bridge, document: name, plugin: message => { fake.ui.send(message); } });
  deliver = panel.receive;
  early.forEach(deliver);
  return { fake, panel };
}
const json = (status, data) => new Response(status === 204 ? null : JSON.stringify(data), { status });
const refused = async () => { throw new TypeError('fetch failed'); };
const forever = init => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));

test('every response carries the version header, also when it is refused', async t => {
  const bridge = await setup(t), base = `http://127.0.0.1:${bridge.port}`, good = { Authorization: `Bearer ${bridge.token}` };
  for (const [path, headers, code] of [['/status', good, 200], ['/status', {}, 401], ['/nothing', good, 404], ['/next', good, 409], ['/status', { ...good, Origin: 'https://evil.example' }, 403]]) {
    const response = await fetch(base + path, { headers });
    assert.equal(response.status, code); assert.equal(response.headers.get('x-design-bridge'), VERSION);
  }
  assert.equal((await bridge.status()).version, VERSION);
});

test('without the key no endpoint does anything', async t => {
  const bridge = await setup(t), token = key();
  await bridge.connect(A, 'One');
  for (const path of ['/connect', '/command', '/rotate', '/result', '/disconnect']) assert.equal((await bridge.call(path, { clientId: A, takeover: true, op: 'document' }, { token, target: 'aaaaaa' })).code, 401, path);
  for (const path of ['/status', '/next?clientId=' + A, '/result/x']) assert.deepEqual(await bridge.call(path, undefined, { token }), { code: 401, error: 'Invalid connection key' }, path);
  assert.equal((await bridge.status()).client.document, 'One');
});

test('rotate while a command is pending gives 409', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'styles' }, { target: 'aaaaaa' });
  const job = await bridge.next(A);
  assert.equal((await bridge.call('/rotate', {})).code, 409);
  const cli = await bridge.cli('rotate');
  assert.equal(cli.code, 1); assert.match(cli.err, /pending/);
  await bridge.call('/result', { clientId: A, id: job.id, result: { ok: true } });
  assert.equal((await command).ok, true, 'the key did not change');
});

test('a command sent right after rotate is not delivered to the old panel', async t => {
  const bridge = await setup(t, { commandTimeout: 200 }), old = bridge.token;
  await bridge.connect(A, 'One');
  const held = await bridge.poll(A);
  assert.deepEqual(await bridge.call('/rotate', {}), { code: 200, rotated: true });
  const command = await bridge.call('/command', { op: 'node.create' }, { target: 'aaaaaa' });
  assert.equal(command.code, 503);
  assert.deepEqual(await held.answer, { code: 204 }, 'the held poll ends without a command');
  assert.equal((await bridge.next(A, { token: old })).code, 401);
  assert.equal((await bridge.call('/connect', { clientId: A }, { token: old })).code, 401);
});

test('a request that began with the old key is refused when its body arrives after rotate', async t => {
  const bridge = await setup(t), body = JSON.stringify({ clientId: A, document: 'Stale' });
  const request = http.request({ host: '127.0.0.1', port: bridge.port, path: '/connect', method: 'POST', headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json', 'Content-Length': body.length } });
  const answer = once(request, 'response');
  request.write(body.slice(0, 5));
  await until(() => bridge.requests.includes('/connect'), 'request');
  await bridge.call('/rotate', {});
  request.end(body.slice(5));
  const [response] = await answer; response.resume();
  assert.equal(response.statusCode, 401);
  assert.equal((await bridge.status()).client, null);
});

test('key file with a trailing newline, CRLF or BOM is accepted; other content sends an empty key', async () => {
  const token = key(), sent = async content => {
    const fake = createFake();
    await fake.figma.clientStorage.setAsync('design-bridge-token', key());
    loadPlugin(fake, { key: content });
    await fake.ui.send({ type: 'ready' });
    assert.equal(await fake.figma.clientStorage.getAsync('design-bridge-token'), undefined, 'the key 0.2.0 stored is removed');
    return fake.messages.find(message => message.type === 'settings').token;
  };
  for (const content of [token, token + '\n', token + '\r\n', '\uFEFF' + token, '\uFEFF' + token + '\r\n']) assert.equal(await sent(content), token);
  for (const content of ['', undefined, token.slice(1), token + 'a', token.toUpperCase().replace(/^./, 'F'), `<p>${token}</p>`, token + '\n' + token]) assert.equal(await sent(content), '');
});

test('second client: 409 with the first document name; takeover works when idle and gets 409 while a command is pending', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  const held = await bridge.poll(A);
  let answer = await bridge.connect(B, 'Two');
  assert.equal(answer.code, 409); assert.equal(answer.document, 'One');
  assert.equal((await bridge.connect(B, 'Two', { takeover: 'yes' })).code, 409, 'takeover must be true');
  const command = bridge.call('/command', { op: 'styles' }, { target: 'aaaaaa' });
  const job = await held.answer;
  answer = await bridge.connect(B, 'Two', { takeover: true });
  assert.equal(answer.code, 409); assert.equal(answer.document, 'One');
  await bridge.call('/result', { clientId: A, id: job.id, result: { ok: true } });
  assert.equal((await command).ok, true);
  const idle = await bridge.poll(A);
  assert.equal((await bridge.connect(B, 'Two', { takeover: true })).code, 200);
  assert.deepEqual(await idle.answer, { code: 204 });
  assert.equal((await bridge.next(A)).code, 409);
  assert.equal((await bridge.connect(A, 'One')).document, 'Two', 'the replaced panel does not take it back');
});

test('a closed poll socket frees the connection at once', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  const held = await bridge.poll(A);
  assert.equal((await bridge.status()).connected, true);
  held.cut();
  await until(async () => !(await bridge.status()).connected, 'release');
  assert.equal((await bridge.call('/command', { op: 'styles' }, { target: 'aaaaaa' })).code, 503);
  assert.equal((await bridge.connect(B, 'Two')).code, 200);
});

test('a waiting panel connects by itself after the first disconnects, and only a click takes over', async t => {
  const bridge = await setup(t), first = openPanel(t, { bridge, document: 'One' });
  first.settings();
  await until(first.connected, 'first connection');
  const second = openPanel(t, { bridge, document: 'Two' });
  second.settings();
  for (let i = 0; i < 3; i++) assert.equal(await second.tick(), 5000);
  assert.match(second.text(), /Another document is connected\nConnected: One/);
  assert.equal(second.element('takeover').hidden, false);
  assert.equal((await bridge.status()).client.document, 'One');
  assert.ok(second.requests.every(item => !item.body?.takeover), 'never takes over by itself');
  first.press('connect');
  await until(first.idle, 'first disconnected');
  assert.equal(await second.tick(), 5000);
  assert.equal(await second.tick(), 10000);
  await until(second.connected, 'second connection');
  assert.equal((await bridge.status()).client.document, 'Two');
  assert.equal(second.element('takeover').hidden, true);
  first.press('connect');
  await until(() => !first.element('takeover').hidden, 'first waits');
  first.press('takeover');
  await until(first.connected, 'takeover');
  assert.equal((await bridge.status()).client.document, 'One');
  await second.tick();
  await until(() => /Connected: One/.test(second.text()), 'second waits again');
});

test('a waiting panel does not call an earlier run in the same document another document', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  await bridge.poll(A);
  const again = openPanel(t, { bridge, document: 'One' });
  again.settings();
  await until(() => !again.element('takeover').hidden, 'waits');
  assert.match(again.text(), /^Another run of this plugin is connected\nConnected: One\nThis panel connects/);
});

test('a waiting panel connects after the other plugin is closed', async t => {
  const bridge = await setup(t), first = openPanel(t, { bridge, document: 'One' });
  first.settings();
  await until(first.connected, 'first connection');
  await until(async () => first.count('/next') > 0, 'poll');
  const second = openPanel(t, { bridge, document: 'Two' });
  second.settings();
  await until(() => !second.element('takeover').hidden, 'second waits');
  first.close();
  await until(async () => !(await bridge.status()).connected, 'release');
  assert.equal(await second.tick(), 5000);
  await until(second.connected, 'second connection');
});

test('two callers: an old target gets 409 TARGET_CHANGED naming the new document, the current target is delivered', async t => {
  const bridge = await setup(t), one = openPlugin(t, bridge, 'One');
  await until(one.panel.connected, 'document 1');
  const a = (await bridge.cli('status')).json;
  assert.deepEqual(a, { connected: true, target: one.panel.target, document: 'One', page: { id: '0:1', name: 'Page 1' }, selection: [] });
  one.panel.press('connect');
  await until(one.panel.idle, 'document 1 left');
  const two = openPlugin(t, bridge, 'Two');
  await until(two.panel.connected, 'document 2');
  const b = (await bridge.cli('status')).json;
  assert.equal(b.document, 'Two'); assert.notEqual(b.target, a.target);
  const file = join(bridge.dir, 'command.json');
  writeFileSync(file, JSON.stringify({ op: 'node.create', kind: 'FRAME' }));
  const stale = await bridge.cli('run', file, '--target', a.target);
  assert.equal(stale.code, 1); assert.match(stale.err, /^TARGET_CHANGED: .*"Two"/);
  assert.ok(!(stale.out + stale.err).includes(b.target), 'the refusal does not hand out the new target');
  assert.equal(two.fake.figma.currentPage.children.length, 0);
  const fresh = await bridge.cli('run', '--target', b.target, file);
  assert.equal(fresh.code, 0, fresh.out + fresh.err);
  assert.equal(two.fake.figma.currentPage.children.length, 1); assert.equal(one.fake.figma.currentPage.children.length, 0);
  assert.equal((await bridge.cli('document')).json.target, b.target);
  const missing = await bridge.call('/command', { op: 'styles' });
  assert.equal(missing.code, 409); assert.equal(missing.document, 'Two'); assert.ok(!missing.error.includes(b.target));
});

test('a command without --target never leaves the CLI', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  bridge.requests.length = 0;
  for (const args of [['selection'], ['styles'], ['variables'], ['fonts'], ['run', 'x.json'], ['export', '1:2', 'x.png'], ['handoff', '1:2', 'x'], ['styles', '--target']]) {
    const result = await bridge.cli(...args);
    assert.equal(result.code, 1); assert.equal(result.err, 'Run design-bridge status and pass its target with --target');
  }
  assert.deepEqual(bridge.requests, []);
});

test('the same panel reconnecting after a bridge restart keeps its target', async t => {
  const bridge = await setup(t), { panel } = openPlugin(t, bridge, 'One');
  await until(panel.connected, 'connection');
  const before = (await bridge.cli('status')).json.target;
  await bridge.close();
  await until(() => !panel.connected(), 'outage');
  await bridge.open();
  await panel.tick();
  await until(panel.connected, 'reconnection');
  assert.equal((await bridge.cli('status')).json.target, before);
});

test('service restart during a command: /result gets 409, the panel reconnects and polls again, its button is enabled', async t => {
  let finish;
  const bridge = await setup(t);
  const panel = openPanel(t, { bridge, plugin: (message, receive) => { if (message.type === 'command') finish = () => receive({ type: 'result', id: message.id, result: { ok: true } }); } });
  panel.settings();
  await until(panel.connected, 'connection');
  const lost = bridge.call('/command', { op: 'styles' }, { target: panel.target }).catch(error => error);
  await until(() => finish, 'command');
  await bridge.close(); await lost; await bridge.open();
  const polls = panel.count('/next');
  finish();
  await until(() => panel.count('/result') === 1 && !panel.connected(), 'refused result');
  assert.equal(await panel.tick(), 1000);
  await until(() => panel.connected() && panel.count('/next') > polls, 'poll');
  assert.equal(panel.count('/result'), 1, 'the result was dropped, not repeated');
  assert.equal(panel.element('connect').disabled, false); assert.equal(panel.element('connect').textContent, 'Disconnect');
});

test('a delivered command whose plugin vanished: only a takeover after commandTimeout replaces it, and result shows unknown', async t => {
  const bridge = await setup(t, { commandTimeout: 150 });
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'node.create' }, { target: 'aaaaaa' });
  const { id } = await bridge.next(A);
  assert.equal((await bridge.connect(B, 'Two')).code, 409);
  assert.equal((await bridge.connect(B, 'Two', { takeover: true })).code, 409);
  assert.equal((await command).code, 504);
  assert.equal((await bridge.call('/result/' + id)).pending, true);
  const refusal = await bridge.connect(B, 'Two');
  assert.equal(refusal.code, 409); assert.equal(refusal.document, 'One');
  assert.equal((await bridge.connect(B, 'Two', { takeover: true })).code, 200);
  assert.deepEqual((await bridge.cli('result', id)).json, { ok: false, outcome: 'unknown' });
  assert.equal((await bridge.call('/result', { clientId: A, id, result: { ok: true } })).code, 409);
  assert.equal((await bridge.status()).pending, null);
});

test('a command lost on the way to a live panel does not block the bridge after commandTimeout', async t => {
  const bridge = await setup(t, { commandTimeout: 60, pollTimeout: 20 });
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'node.create' }, { target: 'aaaaaa' });
  const { id } = await bridge.next(A);
  assert.equal((await bridge.next(A)).code, 204, 'not redelivered');
  assert.equal((await bridge.status()).pending.id, id);
  assert.equal((await command).code, 504);
  await bridge.next(A);
  assert.equal((await bridge.status()).pending, null);
  assert.equal((await bridge.call('/result/' + id)).result.outcome, 'unknown');
});

test('an undelivered command holds the connection for its document and is reported at the timeout', async t => {
  const bridge = await setup(t, { commandTimeout: 300 });
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'node.create' }, { target: 'aaaaaa' });
  const { id } = await until(async () => (await bridge.status()).pending, 'command');
  silence(t);
  for (const extra of [{}, { takeover: true }]) {
    const answer = await bridge.connect(B, 'Two', extra);
    assert.equal(answer.code, 409); assert.equal(answer.document, 'One');
  }
  assert.equal((await bridge.call('/result', { clientId: A, id, result: { ok: true } })).code, 409, 'no result for a command nobody received');
  assert.deepEqual((await bridge.status()).pending, { id, delivered: false });
  const answer = await command;
  assert.equal(answer.code, 200); assert.equal(answer.ok, false); assert.match(answer.error, /did not collect the command; no changes made/);
  assert.deepEqual((await bridge.call('/result/' + id)).result, { ok: false, error: answer.error });
  assert.equal((await bridge.status()).pending, null);
});

test('a command is never delivered to a panel of another document', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'node.create' }, { target: 'aaaaaa' });
  const { id } = await until(async () => (await bridge.status()).pending, 'command');
  silence(t);
  // Whether the bridge lets the second document in is another test; here only what it receives matters.
  await bridge.connect(B, 'Two', { takeover: true });
  const cut = AbortSignal.timeout(200);
  assert.equal((await bridge.next(B, { signal: cut }).catch(() => ({}))).command, undefined);
  await bridge.connect(A, 'One', { takeover: true });
  assert.equal((await bridge.next(A)).id, id);
  await bridge.call('/result', { clientId: A, id, result: { ok: true } });
  assert.equal((await command).ok, true);
});

test('/disconnect is refused from another client and during a command', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  assert.equal((await bridge.call('/disconnect', { clientId: B })).code, 409);
  assert.equal((await bridge.status()).client.document, 'One');
  const command = bridge.call('/command', { op: 'styles' }, { target: 'aaaaaa' });
  const { id } = await bridge.next(A);
  assert.equal((await bridge.call('/disconnect', { clientId: A })).code, 409);
  assert.equal((await bridge.status()).client.document, 'One');
  await bridge.call('/result', { clientId: A, id, result: { ok: true } });
  assert.equal((await command).ok, true);
  assert.equal((await bridge.call('/disconnect', { clientId: A })).code, 200);
});

test('only the whole target code is accepted', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  for (const target of ['a', 'aaaaa', 'aaaaaa1', A, 'AAAAAA']) assert.equal((await bridge.call('/command', { op: 'styles' }, { target })).code, 409, target);
  assert.equal((await bridge.call('/command', { op: 'styles' }, { target: '' })).code, 409);
  assert.equal((await bridge.status()).pending, null);
});

test('a waiting panel does not connect by itself while a command is pending, also after its timeout', async t => {
  let finish;
  const bridge = await setup(t, { commandTimeout: 100 });
  const first = openPanel(t, { bridge, document: 'One', plugin: (message, receive) => { if (message.type === 'command') finish = () => receive({ type: 'result', id: message.id, result: { ok: true, data: 7 } }); } });
  first.settings();
  await until(first.connected, 'first connection');
  const second = openPanel(t, { bridge, document: 'Two' });
  second.settings();
  await until(() => !second.element('takeover').hidden, 'second waits');
  const command = bridge.call('/command', { op: 'node.create' }, { target: first.target });
  await until(() => finish, 'command');
  const { id, code } = await command;
  assert.equal(code, 504);
  for (let i = 0; i < 3; i++) assert.equal(await second.tick(), 5000);
  await until(() => second.count('/status') === 3 && second.delays.length === 4, 'three looks');
  assert.equal(second.count('/connect'), 1, 'only the attempt that made it wait');
  assert.match(second.text(), /Connected: One\n.*has not finished yet.*"Use this document" works once that command ends or times out/);
  assert.equal(second.element('takeover').hidden, false);
  finish();
  await until(async () => !(await bridge.status()).pending, 'result');
  assert.deepEqual((await bridge.call('/result/' + id)).result, { ok: true, data: 7 });
  await second.tick();
  await until(() => /connects when that document disconnects/.test(second.text()), 'the usual reason again');
});

test('"Use this document" is refused while a command runs and works after its timeout', async t => {
  const bridge = await setup(t, { commandTimeout: 400 });
  const first = openPanel(t, { bridge, document: 'One' }); // its plugin never answers
  first.settings();
  await until(first.connected, 'first connection');
  const second = openPanel(t, { bridge, document: 'Two' });
  second.settings();
  await until(() => !second.element('takeover').hidden, 'second waits');
  const command = bridge.call('/command', { op: 'node.create' }, { target: first.target });
  await until(() => /Applying/.test(first.text()), 'command');
  second.press('takeover');
  await until(() => /running a command\. Try again/.test(second.text()), 'refusal');
  assert.equal((await bridge.status()).client.document, 'One');
  assert.equal((await command).code, 504);
  second.press('takeover');
  await until(second.connected, 'takeover');
  assert.equal((await bridge.status()).client.document, 'Two');
});

/** The first panel holds a command past its deadline; its plugin reports when `finish` is called. */
async function expiredCommand(t) {
  let finish;
  const bridge = await setup(t, { commandTimeout: 100 });
  const first = openPanel(t, { bridge, document: 'One', plugin: (message, receive) => { if (message.type === 'command') finish = () => receive({ type: 'result', id: message.id, result: { ok: true, data: 7 } }); } });
  first.settings();
  await until(first.connected, 'first connection');
  const { id, code } = await bridge.call('/command', { op: 'node.create' }, { target: first.target });
  assert.equal(code, 504);
  return { bridge, first, id, finish };
}

test('a panel opened after the timeout of a command waits, and the late result is still accepted', async t => {
  const { bridge, id, finish } = await expiredCommand(t);
  const fresh = openPanel(t, { bridge, document: 'Two' });
  fresh.settings();
  await until(() => fresh.delays.length || fresh.connected(), 'answer to the first attempt');
  assert.equal(fresh.count('/connect'), 1); assert.equal(fresh.connected(), false);
  assert.match(fresh.text(), /Another document is connected\nConnected: One\n.*has not finished yet/, 'the reason from the first moment');
  assert.equal(fresh.element('takeover').hidden, false);
  assert.equal(await fresh.tick(), 5000);
  finish();
  await until(async () => !(await bridge.status()).pending, 'result');
  assert.deepEqual((await bridge.call('/result/' + id)).result, { ok: true, data: 7 });
  assert.equal((await bridge.status()).client.document, 'One');
});

test('a panel opened after the timeout of a command replaces it by its button, and the outcome is unknown', async t => {
  const { bridge, id } = await expiredCommand(t);
  const fresh = openPanel(t, { bridge, document: 'Two' });
  fresh.settings();
  await until(() => !fresh.element('takeover').hidden || fresh.connected(), 'answer to the first attempt');
  assert.equal(fresh.connected(), false);
  fresh.press('takeover');
  await until(fresh.connected, 'takeover');
  assert.equal((await bridge.status()).client.document, 'Two');
  assert.deepEqual((await bridge.call('/result/' + id)).result, { ok: false, outcome: 'unknown' });
});

test('while Figma holds a command the panel says so, also after its buttons are pressed', async t => {
  let finish;
  const bridge = await setup(t);
  const panel = openPanel(t, { bridge, plugin: (message, receive) => { if (message.type === 'command') finish = () => receive({ type: 'result', id: message.id, result: { ok: true } }); } });
  panel.settings();
  await until(panel.connected, 'connection');
  const command = bridge.call('/command', { op: 'styles' }, { target: panel.target }), waits = /Command: styles\nWaiting for Figma to finish\. Closing the plugin ends the wait\./;
  await until(() => finish, 'command');
  assert.match(panel.text(), waits);
  for (const title of [/^Disconnecting…/, /^Connecting…/]) { panel.press('connect'); await turn(); assert.match(panel.text(), title); assert.match(panel.text(), waits); }
  assert.deepEqual(panel.delays, [], 'no timer gives up on the command');
  finish();
  assert.equal((await command).ok, true);
  await until(() => /finished/.test(panel.text()), 'connected again');
  assert.doesNotMatch(panel.text(), /Waiting for Figma/);
});

test('a refused /disconnect keeps the poll, so the command on its way is executed and reported', async t => {
  let deliver, executed = 0;
  const panel = openPanel(t, {
    plugin: (message, receive) => { if (message.type === 'command') { executed++; receive({ type: 'result', id: message.id, result: { ok: true } }); } },
    fetch: (path, body, init) => {
      if (path === '/next') return Promise.race([forever(init), new Promise(resolve => { deliver = () => resolve(json(200, { id: 'x', command: { op: 'styles' } })); })]);
      return path === '/disconnect' && !executed ? json(409, { error: 'Wait for the current command' }) : json(200, {});
    }
  });
  panel.settings();
  await until(() => deliver, 'poll');
  panel.press('connect');
  await until(() => panel.count('/disconnect') === 1, 'refusal'); await turn(); await turn();
  deliver();
  await until(panel.idle, 'stopped');
  assert.equal(executed, 1); assert.equal(panel.count('/result'), 1); assert.equal(panel.count('/disconnect'), 2);
});

test('the panel sends the key only in the Authorization header', async t => {
  const bridge = await setup(t), first = openPanel(t, { bridge, document: 'One', plugin: (message, receive) => { if (message.type === 'command') receive({ type: 'result', id: message.id, result: { ok: true } }); } });
  first.settings();
  await until(first.connected, 'connection');
  const second = openPanel(t, { bridge, document: 'Two' });
  second.settings();
  await second.tick();
  await until(() => second.count('/status') === 1, 'look');
  await bridge.call('/command', { op: 'styles' }, { target: first.target });
  first.press('connect');
  await until(first.idle, 'disconnected');
  const requests = [...first.requests, ...second.requests];
  assert.deepEqual(new Set(requests.map(item => item.path)), new Set(['/connect', '/next', '/status', '/result', '/disconnect']));
  for (const { url, body, headers } of requests) {
    assert.ok(!url.includes(bridge.token) && !JSON.stringify(body || '').includes(bridge.token), url.split('?')[0]);
    assert.equal(headers.Authorization, 'Bearer ' + bridge.token);
  }
});

test('status while a command is pending returns the pending id and sends no command', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'node.create' }, { target: 'aaaaaa' });
  const { id } = await bridge.next(A);
  bridge.requests.length = 0;
  for (const args of [['status'], ['status', '--wait', '1']]) {
    const result = await bridge.cli(...args);
    assert.equal(result.code, 0); assert.equal(result.json.pending.id, id); assert.equal(result.json.connected, true);
  }
  assert.deepEqual(new Set(bridge.requests), new Set(['/status']));
  await bridge.call('/result', { clientId: A, id, result: { ok: true } });
  await command;
});

test('context never commits an undo step', async () => {
  const fake = createFake(), plugin = loadPlugin(fake), { figma } = fake, commit = figma.commitUndo;
  let undo = 0;
  figma.commitUndo = () => { undo++; commit(); };
  const frame = figma.createFrame(); frame.name = 'Card';
  figma.currentPage.selection = [frame];
  const result = await plugin.run({ op: 'context' });
  assert.deepEqual(result.data, { document: 'Untitled', page: { id: '0:1', name: 'Page 1' }, selection: [{ id: frame.id, type: 'FRAME', name: 'Card' }] });
  assert.equal(undo, 0);
  await plugin.run({ op: 'node.create', kind: 'FRAME' });
  assert.equal(undo, 2, 'the counter sees real commits');
});

test('status --wait returns as soon as a client connects and exits 1 on timeout', async t => {
  const bridge = await setup(t);
  assert.deepEqual((await bridge.cli('status')).json, { connected: false });
  const late = await bridge.cli('status', '--wait', '0.3');
  assert.equal(late.code, 1); assert.deepEqual(late.json, { connected: false });
  assert.equal((await bridge.cli('status', '--wait', 'soon')).code, 1);
  const began = Date.now(), waiting = bridge.cli('status', '--wait');
  await until(() => bridge.requests.filter(path => path === '/status').length > 4, 'waiting');
  openPlugin(t, bridge, 'One');
  const result = await waiting;
  assert.equal(result.code, 0); assert.equal(result.json.document, 'One');
  assert.ok(Date.now() - began < 5000);
});

test('the panel connects by itself when a key is present, and asks for a new run when it is missing', async t => {
  const paths = path => path === '/connect' ? json(200, { connected: true }) : null;
  const token = key(), panel = openPanel(t, { token, fetch: (path, body, init) => paths(path) || forever(init) });
  panel.settings();
  await until(panel.connected, 'connection');
  assert.deepEqual(panel.requests[0].body, { clientId: panel.clientId, document: 'Doc', page: 'Page 1', takeover: false });
  assert.equal(panel.requests[0].headers.Authorization, 'Bearer ' + token);
  const empty = openPanel(t, { token: '', fetch: refused });
  empty.settings(); empty.press('connect'); await turn();
  assert.match(empty.text(), /key is missing\nAsk your agent to start Design Bridge, or run design-bridge start\. Then run this plugin again\./);
  assert.equal(empty.requests.length, 0); assert.equal(empty.element('connect').disabled, false);
});

test('retry delays grow from 1 s and cap at 5 s', async t => {
  let up = false;
  const panel = openPanel(t, { fetch: (path, body, init) => !up ? refused() : path === '/connect' ? json(200, {}) : forever(init) });
  panel.settings();
  for (const ms of [1000, 2000, 4000, 5000, 5000]) assert.equal(await panel.tick(), ms);
  await until(() => panel.delays.length === 6, 'another pause');
  assert.match(panel.text(), /service is not running/);
  up = true;
  await panel.tick();
  await until(panel.connected, 'connection');
});

test('no retry after a manual disconnect', async t => {
  let up = false;
  const panel = openPanel(t, { fetch: (path, body, init) => !up ? refused() : path === '/next' ? forever(init) : json(200, {}) });
  panel.settings();
  await until(() => panel.delays.length === 1, 'first pause');
  panel.press('connect');
  await until(panel.idle, 'stopped');
  const count = panel.requests.length;
  await turn(); await turn();
  assert.equal(panel.requests.length, count); assert.match(panel.text(), /^Disconnected/);
  up = true;
  panel.press('connect');
  await until(() => panel.count('/next') === 1, 'polling');
  up = false; // the service dies as the user disconnects
  panel.press('connect');
  await until(panel.idle, 'stopped again');
  await turn(); await turn();
  assert.equal(panel.count('/next'), 1); assert.equal(panel.element('connect').textContent, 'Connect');
});

test('disconnecting during a command delivers its result first, then disconnects', async t => {
  let finish;
  const bridge = await setup(t);
  const panel = openPanel(t, { bridge, plugin: (message, receive) => { if (message.type === 'command') finish = () => receive({ type: 'result', id: message.id, result: { ok: true, data: 7 } }); } });
  panel.settings();
  await until(panel.connected, 'connection');
  const command = bridge.call('/command', { op: 'styles' }, { target: panel.target });
  await until(() => finish, 'command');
  panel.press('connect');
  finish();
  assert.equal((await command).data, 7);
  await until(panel.idle, 'stopped');
  assert.equal((await bridge.status()).client, null);
});

test('the panel stops on 401 and asks to run the plugin again', async t => {
  for (const place of ['/connect', '/next', '/result']) {
    const panel = openPanel(t, {
      plugin: (message, receive) => { if (message.type === 'command') receive({ type: 'result', id: message.id, result: { ok: true } }); },
      fetch: path => path === place ? json(401, { error: 'Invalid connection key' }) : path === '/next' ? json(200, { id: 'x', command: { op: 'styles' } }) : json(200, {})
    });
    panel.settings();
    await until(() => /key has changed/.test(panel.text()), place);
    await until(panel.idle, 'stopped'); await turn();
    assert.equal(panel.count(place), 1); assert.deepEqual(panel.delays, []);
    assert.match(panel.text(), /run this plugin again/); assert.equal(panel.element('connect').disabled, false);
  }
});

test('a waiting panel delays 10 s after an outage, so the previous panel returns first', async t => {
  let state = 'other';
  const panel = openPanel(t, { fetch: (path, body, init) => {
    if (state === 'down') return refused();
    if (path === '/status') return json(200, { connected: state === 'other', client: state === 'other' ? { document: 'One' } : null });
    if (path === '/connect') return state === 'other' ? json(409, { error: 'Another', document: 'One' }) : json(200, {});
    return forever(init);
  } });
  panel.settings();
  assert.equal(await panel.tick(), 5000);
  state = 'down';
  assert.equal(await panel.tick(), 5000);
  for (const ms of [1000, 2000, 4000]) assert.equal(await panel.tick(), ms);
  state = 'restarted';
  assert.equal(await panel.tick(), 5000);
  await until(() => panel.delays.at(-1) === 10000, 'the long pause');
  assert.equal(panel.count('/connect'), 1, 'no attempt before the pause ends');
  state = 'other'; // the previous panel came back meanwhile
  assert.equal(await panel.tick(), 10000);
  await until(() => panel.count('/connect') === 2, 'attempt');
  assert.equal(await panel.tick(), 5000);
  assert.equal(panel.connected(), false);
});

test('a late click on "Use this document" does not turn into a takeover after the next outage', async t => {
  let accept, attempts = 0;
  const panel = openPanel(t, { fetch: (path, body, init) => {
    if (path === '/status') return json(200, { connected: false, client: {} });
    if (path === '/next') return refused();
    if (++attempts === 1) return json(409, { error: 'Another', document: 'One' });
    return attempts === 2 ? new Promise(resolve => { accept = () => resolve(json(200, {})); }) : forever(init);
  } });
  panel.settings();
  await panel.tick();
  await until(() => accept, 'second attempt');
  panel.press('takeover');
  accept();
  assert.equal(await panel.tick(), 1000);
  await until(() => attempts === 3, 'attempt after the outage');
  assert.equal(panel.requests.at(-1).body.takeover, false);
});

test('a restart with both panels open returns the connection to the same document', async t => {
  const bridge = await setup(t), first = openPanel(t, { bridge, document: 'One' });
  first.settings();
  await until(first.connected, 'first connection');
  const second = openPanel(t, { bridge, document: 'Two' });
  second.settings();
  await until(() => !second.element('takeover').hidden, 'second waits');
  await bridge.close();
  await until(() => !first.connected(), 'outage');
  await bridge.open(); // so fast that the waiting panel never saw the service down
  assert.equal(await second.tick(), 5000);
  await until(() => second.delays.at(-1) === 10000, 'second lets the first one return');
  await first.tick();
  await until(first.connected, 'first is back');
  await second.tick();
  await until(() => /Connected: One/.test(second.text()), 'second waits again');
  assert.equal((await bridge.status()).client.document, 'One');
});

test('the panel repeats /result only after a network error or 5xx, and replaces a result refused with 400', async t => {
  const answers = [refused, () => json(500, {}), () => json(400, { error: 'Request exceeds 8 MiB' }), refused, () => json(200, {})], sent = [];
  let jobs = 1, executed = 0;
  const panel = openPanel(t, {
    plugin: (message, receive) => { if (message.type === 'command') { executed++; receive({ type: 'result', id: message.id, result: { ok: true, data: 'large' } }); } },
    fetch: (path, body, init) => {
      if (path === '/next') return jobs-- > 0 ? json(200, { id: 'x', command: { op: 'styles' } }) : forever(init);
      if (path === '/result') { sent.push(body.result); return answers.shift()(); }
      return json(200, {});
    }
  });
  panel.settings();
  for (const ms of [1000, 2000, 4000]) assert.equal(await panel.tick(), ms);
  await until(() => panel.count('/next') === 2, 'next poll');
  assert.equal(executed, 1); assert.equal(sent.length, 5);
  assert.deepEqual(sent.map(result => result.ok), [true, true, true, false, false]);
  assert.match(sent[4].error, /exceeds 8 MiB.*inspect/);
});

test('the bridge answers an oversized result with 400 instead of cutting the connection', async t => {
  const bridge = await setup(t);
  await bridge.connect(A, 'One');
  const command = bridge.call('/command', { op: 'export' }, { target: 'aaaaaa' });
  const { id } = await bridge.next(A);
  const answer = await bridge.call('/result', { clientId: A, id, result: { ok: true, data: 'x'.repeat(9 * 1024 * 1024) } });
  assert.equal(answer.code, 400); assert.match(answer.error, /8 MiB/);
  await bridge.call('/result', { clientId: A, id, result: { ok: false, error: 'short' } });
  assert.equal((await command).error, 'short');
});

/** A panel against a stub that says yes to everything. `service.poll` ends the poll it holds; `service.answers` replaces the answer of a path. */
async function connectedPanel(t) {
  const service = { answers: {} };
  const panel = openPanel(t, {
    plugin: (message, receive) => { if (message.type === 'command') receive({ type: 'result', id: message.id, result: { ok: true } }); },
    fetch: (path, body, init) => {
      if (service.answers[path]) return service.answers[path]();
      if (path === '/disconnect') service.poll(() => json(204)); // As the bridge does.
      if (path === '/next') return Promise.race([forever(init), new Promise(resolve => { service.poll = answer => resolve(answer()); })]);
      return json(200, {});
    }
  });
  panel.settings();
  await until(() => service.poll, 'poll');
  return { panel, service };
}
/** Ends the connection of that panel, and gives it back. */
async function down(panel, service) {
  service.answers['/connect'] = refused;
  service.poll(refused);
  service.poll = null;
  await until(() => /not running/.test(panel.text()), 'outage');
}
async function up(panel, service) {
  service.answers = {};
  await panel.tick();
  await until(() => service.poll, 'connection');
}
const other = document => () => json(409, { error: 'Another Figma document is connected', document });

test('a plugin that connects at once never opens its panel', async t => {
  const bridge = await setup(t), { fake, panel } = openPlugin(t, bridge, 'One');
  await until(panel.connected, 'connection');
  assert.equal(panel.closing, false);
  panel.pass(60000);
  assert.equal(panel.size, SMALL); assert.deepEqual(panel.opened, []);
});

test('a plugin that starts before the service opens its panel at once, and closes it 3 seconds after it connects', async t => {
  const bridge = await setup(t);
  await bridge.close();
  const { fake, panel } = openPlugin(t, bridge, 'One');
  await until(() => panel.size === OPEN, 'panel');
  assert.match(panel.text(), /^The service is not running\. Retrying…\nAsk your agent to start Design Bridge/);
  await bridge.open();
  await panel.tick();
  await until(panel.connected, 'connection');
  assert.match(panel.text(), /^Connected\n.*\nThis panel shrinks to its title bar in a moment/);
  panel.pass(2999);
  assert.equal(panel.size, OPEN);
  panel.pass(1);
  assert.equal(panel.size, SMALL);
});

test('an open panel stays for 3 seconds after it connects, says so, and then closes', async t => {
  const { panel, service } = await connectedPanel(t);
  await down(panel, service); await up(panel, service);
  assert.match(panel.text(), /^Connected\nReady\..*\nThis panel shrinks to its title bar in a moment and opens again when it needs you\.$/);
  assert.equal(panel.size, OPEN); assert.equal(panel.closing, true);
  panel.pass3s();
  assert.equal(panel.size, SMALL); assert.equal(panel.closing, false); assert.deepEqual(panel.opened, [true, false]);
});

test('a change of state within the 3 seconds cancels the closing, and the next connection starts it anew', async t => {
  const { panel, service } = await connectedPanel(t);
  await down(panel, service); await up(panel, service);
  panel.pass(2000);
  await down(panel, service);
  assert.equal(panel.closing, false);
  panel.pass(2000);
  await up(panel, service);
  panel.pass(2999);
  assert.deepEqual(panel.opened, [true]);
  panel.pass(1);
  assert.deepEqual(panel.opened, [true, false]);
});

test('a panel that the user connects again stays open while it connects, and closes 3 seconds later', async t => {
  let accept;
  const { panel, service } = await connectedPanel(t);
  panel.press('connect');
  await until(panel.idle, 'disconnected');
  service.answers['/connect'] = () => new Promise(resolve => { accept = () => resolve(json(200, {})); });
  panel.press('connect');
  await until(() => accept, 'attempt');
  assert.match(panel.text(), /^Connecting…/);
  panel.pass(60000);
  assert.deepEqual(panel.opened, [true]); assert.equal(panel.closing, false);
  accept();
  await until(panel.connected, 'connection');
  assert.equal(panel.size, OPEN);
  panel.pass3s();
  assert.deepEqual(panel.opened, [true, false]);
});

const job = () => json(200, { id: 'x', command: { op: 'styles' } });
for (const [state, text, enter] of [
  ['the service is not running', /^The service is not running/, (panel, service) => { service.poll(refused); }],
  ['reconnecting', /^Reconnecting…/, (panel, service) => { service.poll(() => json(500, {})); }],
  ['the key has changed', /^The connection key has changed/, (panel, service) => { service.poll(() => json(401, {})); }],
  ['the key is missing', /^The connection key is missing/, panel => { panel.receive({ type: 'settings', token: '' }); }],
  ['the service does not take a result', /^Keeping the result until the service answers…/, (panel, service) => { service.answers['/result'] = () => json(500, {}); service.poll(job); }],
  ['the user disconnects', /^Disconnected/, panel => { panel.press('connect'); assert.match(panel.text(), /^Disconnecting…/); assert.equal(panel.size, OPEN); }],
  ['another document is connected', /^Another document is connected/, async (panel, service) => { service.answers['/connect'] = other('Two'); service.poll(other()); await panel.tick(); }],
  ['another run of the plugin is connected', /^Another run of this plugin is connected/, async (panel, service) => { service.answers['/connect'] = other('Doc'); service.poll(other()); await panel.tick(); }],
  ['the previous document may return', /^Waiting for the previous document…/, async (panel, service) => {
    service.answers['/connect'] = other('Two'); service.answers['/status'] = () => json(200, { connected: false, client: null });
    service.poll(other()); await panel.tick(); await panel.tick();
  }]
]) test('a closed panel opens at once and stays: ' + state, async t => {
  const { panel, service } = await connectedPanel(t);
  await enter(panel, service);
  await until(() => text.test(panel.text()), state);
  assert.deepEqual(panel.opened, [true]); assert.equal(panel.closing, false);
});

for (const [state, text, fetch, token] of [
  ['the key is missing', /^The connection key is missing/, refused, ''],
  ['the service is not running', /^The service is not running/, refused],
  ['the key has changed', /^The connection key has changed/, async () => json(401, {})],
  ['the service refuses', /^Reconnecting…/, async () => json(500, {})],
  ['another document is connected', /^Another document is connected/, other('Two')],
  ['another run of the plugin is connected', /^Another run of this plugin is connected/, other('Doc')]
]) test('a panel that cannot connect at the start is opened at once and does not close: ' + state, async t => {
  const panel = openPanel(t, { fetch, token });
  panel.settings();
  await until(() => text.test(panel.text()), state);
  assert.deepEqual(panel.opened, [true]);
  for (let i = 0; i < 50; i++) await turn();
  panel.pass(60000);
  assert.deepEqual(panel.opened, [true]); assert.equal(panel.closing, false);
});

test('the panel closes again 3 seconds after an outage, also one that began while a result was kept', async t => {
  for (const kept of [false, true]) {
    const { panel, service } = await connectedPanel(t);
    if (kept) { service.answers['/result'] = refused; service.poll(job); } else { service.answers['/connect'] = refused; service.poll(refused); }
    await until(() => panel.size === OPEN, 'outage');
    service.answers = {};
    await panel.tick();
    await until(() => /^Connected\n/.test(panel.text()), 'connection');
    assert.equal(panel.size, OPEN); assert.equal(panel.closing, true);
    panel.pass3s();
    assert.deepEqual(panel.opened, [true, false]);
  }
});

test('the 3 seconds are not prolonged by commands, and a disconnect during a command does not close the panel', async t => {
  let finish;
  const bridge = await setup(t);
  const panel = openPanel(t, { bridge, plugin: (message, receive) => { if (message.type === 'command') finish = () => receive({ type: 'result', id: message.id, result: { ok: true } }); } });
  await bridge.close();
  panel.settings();
  await until(() => panel.size === OPEN, 'no service');
  await bridge.open();
  await panel.tick();
  await until(panel.connected, 'connection');
  bridge.call('/command', { op: 'styles' }, { target: panel.target });
  await until(() => finish, 'command');
  panel.pass3s(); // The wait that began with the connection.
  assert.match(panel.text(), /^Applying changes…/); assert.equal(panel.size, SMALL);
  panel.press('connect');
  assert.equal(panel.size, OPEN);
  finish();
  await until(panel.idle, 'stopped');
  assert.deepEqual(panel.opened, [true, false, true]); assert.equal(panel.closing, false);
});

/** A closed panel on a bridge. `command()` sends one and gives what lets Figma finish it, once the panel holds it. */
async function closedPanel(t) {
  let held;
  const bridge = await setup(t), panel = openPanel(t, { bridge, plugin: (message, receive) => { if (message.type === 'command') held = () => receive({ type: 'result', id: message.id, result: { ok: true, data: 7 } }); } });
  panel.settings();
  await until(panel.connected, 'connection');
  return { panel, command: async () => {
    held = null;
    const answer = bridge.call('/command', { op: 'styles' }, { target: panel.target });
    await until(() => held, 'command');
    return async () => { held(); assert.equal((await answer).data, 7); await until(() => /^Connected\n✓ styles finished\./.test(panel.text()), 'the end of the command'); };
  } };
}

test('a command that takes 59 seconds leaves a closed panel closed, also when another one follows', async t => {
  const { panel, command } = await closedPanel(t);
  for (let i = 0; i < 2; i++) {
    const finish = await command();
    panel.pass(59000);
    await finish();
  }
  panel.pass(60000);
  assert.match(panel.text(), /^Connected/); assert.deepEqual(panel.opened, []);
});

test('a command that takes 60 seconds opens the panel, which closes 3 seconds after the command ends', async t => {
  const { panel, command } = await closedPanel(t);
  for (const opened of [[true], [true, false, true]]) { // The second command has 60 seconds of its own.
    const finish = await command();
    panel.pass(59999);
    assert.equal(panel.size, SMALL); assert.match(panel.text(), /^Applying changes…/);
    panel.pass(1);
    assert.equal(panel.text(), 'Still applying changes…\nFigma has not finished this command yet. Closing the plugin stops it.');
    assert.deepEqual(panel.opened, opened); assert.equal(panel.closing, false);
    await finish();
    assert.equal(panel.size, OPEN);
    panel.pass(2999);
    assert.equal(panel.size, OPEN);
    panel.pass(1);
    assert.equal(panel.size, SMALL);
  }
});

test('commands run while the plugin keeps its panel closed, also one that fails, and their answers arrive', async t => {
  const bridge = await setup(t), { fake, panel } = openPlugin(t, bridge, 'One');
  await until(panel.connected, 'connection');
  const made = await bridge.call('/command', { op: 'node.create', kind: 'FRAME' }, { target: panel.target });
  assert.equal(made.ok, true); assert.equal(fake.figma.currentPage.children[0].id, made.data.id);
  assert.equal((await bridge.call('/command', { op: 'nonsense' }, { target: panel.target })).ok, false);
  await until(() => /^Connected\nError: /.test(panel.text()), 'the panel is done');
  assert.equal(panel.size, SMALL); assert.deepEqual(panel.opened, []);
  await bridge.close();
  await until(() => panel.size === OPEN, 'the panel is open');
});

/** The real plugin on a canvas area of a given place, size and zoom, with `left` pixels of Figma's window to the left of it. */
function openWindow(x, y, width, height, zoom = 1, left = 338) {
  const fake = createFake();
  fake.ui.left = left;
  Object.assign(fake.figma.viewport, { bounds: { x, y, width, height }, zoom });
  loadPlugin(fake);
  return { fake, set: open => fake.ui.send({ type: 'panel', open }), is: (size, left, top) => {
    const at = fake.ui.window;
    assert.deepEqual([at.width + '×' + at.height, at.x, at.y], [size, left, top]);
  } };
}

test('the plugin opens and closes its panel only when the message says true or false', async () => {
  const { fake, set } = openWindow(0, 0, 1979, 1353);
  for (const open of [true, false]) {
    await set(open);
    const before = fake.ui.window;
    assert.equal(before.height, open ? 460 : 0);
    for (const wrong of [undefined, null, 0, 1, '', 'false', {}, []]) await set(wrong);
    await fake.ui.send({ type: 'panel' });
    assert.deepEqual(fake.ui.window, before);
  }
});

// Seen live: Figma's window of about 2557 px, 338 left of the canvas area and 240 right of it, has its toolbar from 983 to 1568.
test('the window starts as a title bar left of the toolbar, at the same pixels at any zoom, and above it on a narrow canvas', () => {
  openWindow(-389, -214, 1979, 1353).is(SMALL, 32, 1082); // 759 to 959 in Figma's window
  openWindow(0, 0, 3958, 2706, 0.5).is(SMALL, 842, 2592);
  openWindow(0, 0, 850, 800).is(SMALL, 12, 691);
  openWindow(0, 0, 1979, 1353, 1, 0).is(SMALL, 470, 1296); // No panels: the toolbar is centred in the canvas area.
});

test('the panel grows upwards from the small window and returns to its place; a second open or close changes nothing', async () => {
  const { set, is } = openWindow(-389, -214, 1979, 1353);
  for (let i = 0; i < 2; i++) { await set(true); is(OPEN, 32, 622); }
  for (let i = 0; i < 2; i++) { await set(false); is(SMALL, 32, 1082); }
});

test('a window that the user moved returns to the same pixels, also when the canvas was panned meanwhile', async () => {
  const { fake, set, is } = openWindow(-389, -214, 1979, 1353);
  fake.figma.ui.reposition(500, 300);
  await set(true); is(OPEN, 500, -160);
  fake.figma.viewport.bounds = { x: 1000, y: 1000, width: 1979, height: 1353 };
  await set(false); is(SMALL, 1889, 1514);
});

test('near the right and the top edge the panel opens inside the canvas area, and the small window returns to its place', async () => {
  const { fake, set, is } = openWindow(-389, -214, 1979, 1353);
  fake.figma.ui.reposition(1371, -114);
  await set(true); is(OPEN, 1222, -206);
  await set(false); is(SMALL, 1371, -114);
});

test('a window that cannot be placed does not stop the plugin or keep the panel closed', async () => {
  const fake = createFake();
  fake.figma.viewport.bounds = null; // Placing reads it and fails.
  loadPlugin(fake);
  assert.equal(typeof fake.figma.ui.onmessage, 'function');
  for (const [open, height] of [[true, 460], [false, 0]]) { await fake.ui.send({ type: 'panel', open }); assert.equal(fake.ui.window.height, height); }
});

test('when the canvas area became lower meanwhile, the panel and then the small window stay inside it', async () => {
  const { fake, set, is } = openWindow(-389, -214, 1979, 1353);
  fake.figma.viewport.bounds = { x: -389, y: -214, width: 1979, height: 700 };
  await set(true); is(OPEN, 32, -22);
  await set(false); is(SMALL, 32, 438);
});
