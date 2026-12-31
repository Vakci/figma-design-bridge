// The service ends itself when nobody needs it. The clock and the check of the bridge move only when a test says so;
// the tests of a real process run it with short durations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridge, start } from '../bridge.mjs';
import { readSession, writeSession } from '../session.mjs';

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const PANEL = 'aaaaaa' + '1'.repeat(26), TARGET = 'aaaaaa';
const NO_PANEL = 'No panel connected in 10 minutes. Design Bridge has stopped; start it again with design-bridge start.';
const CLOSED = 'No panel for 3 minutes. Design Bridge has stopped; start it again with design-bridge start.';
const stop = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function until(check, what) {
  for (const end = performance.now() + 5000; performance.now() < end; await new Promise(setImmediate)) { const value = await check(); if (value) return value; }
  assert.fail('Never happened: ' + what);
}
const caller = (port, token) => async (path, data, { signal, target, headers } = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: data === undefined ? 'GET' : 'POST', signal, body: data === undefined ? undefined : JSON.stringify(data),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(target && { 'X-Expect-Client': target }), ...headers }
  });
  const text = await response.text();
  return { ...(text && JSON.parse(text)), code: response.status };
};
/** Only the bridge's check and the clock are held; requests and command timeouts run in real time. */
const holdClock = t => t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
/** Lets the time pass as on a computer that is awake: no check comes late. */
function pass(t, ms) { for (let left = ms; left > 0; left -= 5 * SECOND) t.mock.timers.tick(Math.min(left, 5 * SECOND)); }

async function setup(t, options) {
  holdClock(t);
  const token = randomBytes(32).toString('hex'), lines = [], polls = [];
  const { server } = createBridge({ token, idle: { first: 10 * MINUTE, panel: 3 * MINUTE, command: HOUR }, log: line => lines.push(line), ...options });
  server.prependListener('request', req => { if (req.url.startsWith('/next')) polls.push(req); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => stop(server));
  const call = caller(server.address().port, token), self = { call, lines, up: () => server.listening };
  self.connect = async () => assert.equal((await call('/connect', { clientId: PANEL, document: 'Doc' })).code, 200);
  self.next = () => call('/next?clientId=' + PANEL);
  self.command = () => call('/command', { op: 'styles' }, { target: TARGET });
  self.leave = async () => assert.equal((await call('/disconnect', { clientId: PANEL })).code, 200);
  /** A panel that holds a poll. Gives what closes it. */
  self.panel = async (connect = true) => {
    if (connect) await self.connect();
    const cut = new AbortController(), before = polls.length;
    call('/next?clientId=' + PANEL, undefined, { signal: cut.signal }).catch(() => {});
    await until(() => polls.length > before, 'poll');
    return async () => { cut.abort(); await until(async () => !(await call('/status')).connected, 'release'); };
  };
  /** The whole wait lies ahead: up until just before its end, ended just after. */
  self.waits = (ms, line = CLOSED) => {
    pass(t, ms - SECOND);
    assert.ok(self.up(), 'ended before the time'); assert.deepEqual(lines, []);
    pass(t, 6 * SECOND);
    assert.ok(!self.up(), 'did not end'); assert.deepEqual(lines, [line]);
  };
  return self;
}

test('the service stays up for an hour while a panel polls', async t => {
  const bridge = await setup(t, { pollTimeout: 1 });
  await bridge.connect();
  for (let time = 0; time < HOUR; time += 20 * SECOND) { assert.equal((await bridge.next()).code, 204); pass(t, 20 * SECOND); }
  assert.ok(bridge.up()); assert.deepEqual(bridge.lines, []);
});

test('the service ends 3 minutes after the panel is closed, disconnected or silent', async t => {
  for (const way of ['closed', 'disconnected', 'silent']) await t.test(way, async t => {
    const bridge = await setup(t);
    if (way === 'closed') await (await bridge.panel())(); else await bridge.connect();
    if (way === 'disconnected') await bridge.leave();
    bridge.waits((way === 'silent' ? 30 * SECOND : 0) + 3 * MINUTE); // A silent panel counts as connected for 30 s.
  });
});

test('a panel that comes back in time keeps the service up, and the full time runs again when it leaves', async t => {
  for (const back of ['for a while', 'between two checks', 'between two checks without a new connect']) await t.test(back, async t => {
    const bridge = await setup(t);
    await (await bridge.panel())();
    pass(t, 2 * MINUTE + 55 * SECOND);
    const close = await bridge.panel(!back.includes('without'));
    if (back === 'for a while') pass(t, HOUR);
    assert.ok(bridge.up());
    await close();
    bridge.waits(3 * MINUTE);
  });
});

test('without any panel the service ends after 10 minutes, and not after 3', async t => {
  const bridge = await setup(t);
  pass(t, 4 * MINUTE);
  assert.ok(bridge.up());
  bridge.waits(6 * MINUTE, NO_PANEL);
});

test('a delivered command keeps the service up until its result arrives, also after its timeout', async t => {
  const bridge = await setup(t, { commandTimeout: 50 });
  await bridge.connect();
  const command = bridge.command(), { id } = await bridge.next();
  assert.equal((await command).code, 504);
  pass(t, 59 * MINUTE);
  assert.ok(bridge.up()); assert.equal((await bridge.call('/status')).connected, false);
  assert.equal((await bridge.call('/result', { clientId: PANEL, id, result: { ok: true } })).code, 200);
  bridge.waits(3 * MINUTE + 30 * SECOND); // The panel that reported counts as connected for 30 s.
});

test('a delivered command that is never answered keeps the service up for an hour, and then the 3 minutes run', async t => {
  const bridge = await setup(t, { commandTimeout: 50 });
  await bridge.connect();
  const command = bridge.command();
  await bridge.next();
  assert.equal((await command).code, 504);
  pass(t, HOUR - SECOND);
  assert.ok(bridge.up());
  bridge.waits(3 * MINUTE + SECOND);
});

test('a result that arrives after that hour, before the end, is still accepted and stored', async t => {
  const bridge = await setup(t, { commandTimeout: 50 });
  await bridge.connect();
  const command = bridge.command(), { id } = await bridge.next();
  assert.equal((await command).code, 504);
  pass(t, HOUR + 2 * MINUTE);
  assert.deepEqual((await bridge.call('/status')).pending, { id, delivered: true }, 'the hold ends, not the command');
  assert.equal((await bridge.call('/result', { clientId: PANEL, id, result: { ok: true, data: 'late' } })).code, 200);
  assert.deepEqual((await bridge.call('/result/' + id)).result, { ok: true, data: 'late' });
  bridge.waits(3 * MINUTE + 30 * SECOND);
});

test('a request with the key starts the wait again; one with a wrong key or without one does not', async t => {
  for (const [name, headers] of [['key'], ['wrong key', { Authorization: 'Bearer ' + '0'.repeat(64) }], ['no key', { Authorization: '' }]]) await t.test(name, async t => {
    const bridge = await setup(t);
    await (await bridge.panel())();
    pass(t, 2 * MINUTE);
    assert.equal((await bridge.call('/status', undefined, { headers })).code, headers ? 401 : 200);
    bridge.waits(headers ? MINUTE : 3 * MINUTE);
  });
});

test('before any panel a request with the key starts the 10 minutes again', async t => {
  const bridge = await setup(t);
  pass(t, 9 * MINUTE);
  assert.equal((await bridge.call('/status')).code, 200);
  bridge.waits(10 * MINUTE, NO_PANEL);
});

test('a command nobody collected keeps the service up until it is given up', async t => {
  const bridge = await setup(t, { commandTimeout: 1000 });
  await bridge.connect();
  const command = bridge.command();
  await until(async () => (await bridge.call('/status')).pending, 'command');
  pass(t, 59 * MINUTE);
  assert.ok(bridge.up()); assert.equal((await bridge.call('/status')).pending.delivered, false);
  assert.match((await command).error, /did not collect/);
  bridge.waits(3 * MINUTE);
});

test('the service does not end while the key is replaced, and the full time runs afterwards', async t => {
  let finish;
  const bridge = await setup(t, { onRotate: () => new Promise(resolve => { finish = resolve; }) });
  pass(t, 9 * MINUTE);
  const rotation = bridge.call('/rotate', {});
  await until(() => finish, 'save');
  pass(t, HOUR);
  assert.ok(bridge.up());
  finish();
  assert.equal((await rotation).code, 200);
  bridge.waits(10 * MINUTE, NO_PANEL);
});

test('a key replaced between two checks also starts the wait again', async t => {
  const bridge = await setup(t);
  pass(t, 9 * MINUTE + 55 * SECOND);
  assert.equal((await bridge.call('/rotate', {})).code, 200);
  bridge.waits(10 * MINUTE, NO_PANEL);
});

test('a check more than 30 s late starts the wait again; one that is 30 s late does not', async t => {
  for (const late of [30 * SECOND, 30 * SECOND + 1]) await t.test(late + ' ms', async t => {
    const bridge = await setup(t);
    await (await bridge.panel())();
    pass(t, 3 * MINUTE);
    assert.ok(bridge.up());
    t.mock.timers.tick(5 * SECOND + late);
    if (late === 30 * SECOND) { assert.ok(!bridge.up()); assert.deepEqual(bridge.lines, [CLOSED]); }
    else bridge.waits(3 * MINUTE);
  });
});

test('an hour that the clock jumped, forwards or back, is neither taken from the hour of an unanswered command nor added to it', async t => {
  for (const jump of [HOUR, -HOUR]) await t.test(jump / MINUTE + ' min', async t => {
    const bridge = await setup(t, { commandTimeout: 50 });
    await bridge.connect();
    const command = bridge.command();
    await bridge.next();
    assert.equal((await command).code, 504);
    pass(t, 10 * MINUTE);
    const now = Date.now; // The clock is set while the checks go on; setTime would hold the mocked checks back until the clock caught up.
    Date.now = () => now() + jump;
    pass(t, 50 * MINUTE - SECOND);
    assert.ok(bridge.up());
    bridge.waits(3 * MINUTE + SECOND);
  });
});

test('start ends by itself without a word about the key, frees the port and leaves the key files as they were', async t => {
  holdClock(t);
  const dir = folder(t), lines = [], token = randomBytes(32).toString('hex');
  await writeSession(dir, token);
  const files = () => ['session.json', 'key.html'].map(name => readFileSync(join(dir, name))), before = files();
  const server = await start({ dir, port: 0, log: line => lines.push(line) }), { port } = server.address(), closed = once(server, 'close');
  t.after(() => stop(server));
  assert.match(lines.at(-1), /stops by itself 3 minutes after the plugin is stopped or its file is closed, or after 10 minutes if the plugin is never run\./);
  const up = lines.length;
  pass(t, 10 * MINUTE - SECOND);
  assert.ok(server.listening);
  pass(t, 6 * SECOND);
  await closed;
  assert.deepEqual(lines.slice(up), [NO_PANEL]);
  assert.ok(!lines.join('\n').includes(token));
  for (const host of ['127.0.0.1', '[::1]']) await assert.rejects(fetch(`http://${host}:${port}/status`), host + ' still answers');
  assert.deepEqual(files(), before);
  const again = await start({ dir, port: 0, log() {} });
  t.after(() => stop(again));
  assert.equal((await caller(again.address().port, token)('/status')).code, 200);
});

/** `start` in a process of its own. */
function run(t, dir, idle, port = 0) {
  const code = `import { start } from ${JSON.stringify(new URL('../bridge.mjs', import.meta.url).href)};
    await start({ dir: process.argv[1], idle: JSON.parse(process.argv[2]), port: Number(process.argv[3]) });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, dir, JSON.stringify(idle), String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const self = { child, closed: once(child, 'close'), out: '' };
  child.stdout.setEncoding('utf8').on('data', text => { self.out += text; });
  self.port = () => until(() => /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(self.out)?.[1], 'start');
  return self;
}

test('a real process ends by itself with code 0, without a panel and after one', { timeout: 20000 }, async t => {
  for (const [idle, line] of [[{ first: 300, panel: MINUTE, command: HOUR }, /^No panel connected in /m], [{ first: MINUTE, panel: 300, command: HOUR }, /^No panel for /m]]) {
    const dir = folder(t), service = run(t, dir, idle);
    if (idle.panel === 300) {
      const port = await service.port(), call = caller(port, await readSession(dir)), cut = new AbortController();
      await call('/connect', { clientId: PANEL, document: 'Doc' });
      const held = call('/next?clientId=' + PANEL, undefined, { signal: cut.signal });
      await new Promise(resolve => setTimeout(resolve, 1000));
      assert.equal(service.child.exitCode, null, 'the panel keeps it up');
      cut.abort(); await assert.rejects(held);
    }
    assert.deepEqual(await service.closed, [0, null]);
    assert.match(service.out, line);
    assert.ok(!service.out.includes(await readSession(dir)));
  }
});

test('a second start on the port of a running service says so, exits 0 and gives it a full wait more', { timeout: 20000 }, async t => {
  const dir = folder(t), idle = { first: 3000, panel: 200, command: HOUR }, service = run(t, dir, idle), port = await service.port();
  await new Promise(resolve => setTimeout(resolve, 1000));
  const began = performance.now(), second = run(t, dir, idle, port);
  assert.deepEqual(await second.closed, [0, null]);
  assert.match(second.out, /^Design Bridge is already running on [^\n]+\n$/);
  assert.deepEqual(await service.closed, [0, null]);
  assert.ok(performance.now() - began >= idle.first, 'ended ' + (performance.now() - began) + ' ms after the second start');
});

test('a bridge without the option never ends itself', async t => {
  const bridge = await setup(t, { idle: undefined });
  pass(t, HOUR);
  await bridge.connect(); await bridge.leave();
  pass(t, HOUR);
  assert.ok(bridge.up()); assert.deepEqual(bridge.lines, []);
});
