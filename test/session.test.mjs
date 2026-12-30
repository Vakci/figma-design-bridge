// The stored key, `start` and `rotate`. Every test uses a temporary folder and an ephemeral port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge, start } from '../bridge.mjs';
import { main } from '../cli.mjs';
import { loadOrCreateToken, readSession, writeSession } from '../session.mjs';

const key = () => randomBytes(32).toString('hex');
const quiet = { log() {} };
const NO_IPV6 = await new Promise(resolve => {
  const probe = net.createServer().on('error', error => resolve('This machine has no IPv6 loopback: ' + error.code));
  probe.listen(0, '::1', () => probe.close(() => resolve(false)));
});
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const stop = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
async function started(t, dir, options = quiet) {
  const server = await start({ dir, port: 0, ...options });
  t.after(() => stop(server));
  return { server, port: server.address().port };
}
async function listening(t, server, host = '127.0.0.1') {
  server.listen(0, host); await once(server, 'listening');
  t.after(() => stop(server));
  return server.address().port;
}
/** Also checks that no output, on success or on any error path, contains the key. */
async function cli(args, options) {
  const out = [], err = [], keys = [await readSession(options.dir)];
  const code = await main(args, { log: line => out.push(line), error: line => err.push(line), ...options });
  keys.push(await readSession(options.dir));
  for (const stored of keys.filter(Boolean)) assert.ok(![...out, ...err].join('\n').includes(stored), args[0] + ' printed the key');
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const files = dir => ['session.json', 'key.html'].map(name => readFileSync(join(dir, name), 'utf8'));
const get = (port, token, path = '/status') => fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${token}` } });
const post = (port, token, path, data) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

test('stored valid key is reused across two starts; key.html equals the key and is not rewritten when unchanged', async t => {
  const dir = folder(t), past = new Date(2020, 0, 1);
  await stop((await started(t, dir)).server);
  const token = await readSession(dir), paths = ['session.json', 'key.html'].map(name => join(dir, name));
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(readFileSync(paths[1], 'utf8'), token);
  for (const path of paths) utimesSync(path, past, past);
  const { port } = await started(t, dir);
  assert.equal(await readSession(dir), token);
  assert.equal((await get(port, token)).status, 200);
  for (const path of paths) assert.equal(statSync(path).mtimeMs, past.getTime(), path + ' was rewritten');
  assert.deepEqual(await loadOrCreateToken(dir), { token, created: false });
});

test('an invalid session file yields a new key', async t => {
  for (const content of ['', '{', 'null', '{"token":"short"}', JSON.stringify({ token: key() + '\n' }), JSON.stringify({ token: [key()] })]) {
    const dir = folder(t);
    writeFileSync(join(dir, 'session.json'), content);
    const { server } = await started(t, dir), [, html] = files(dir), token = await readSession(dir);
    assert.match(token, /^[a-f0-9]{64}$/); assert.equal(html, token);
    assert.ok(!content.includes(token));
    await stop(server);
  }
});

test('second start exits 0 without a second listener', async t => {
  const dir = folder(t), { port } = await started(t, dir), before = files(dir);
  assert.equal(await start({ dir, port, ...quiet }), null);
  const second = await cli(['start'], { dir, port });
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /already running/);
  assert.deepEqual(files(dir), before);
});

test('a foreign listener gives start exit 1 and leaves the session files alone', async t => {
  const port = await listening(t, http.createServer((req, res) => res.end('<h1>Something else</h1>')));
  const dir = folder(t);
  let result = await cli(['start'], { dir, port });
  assert.equal(result.code, 1); assert.match(result.err, /used by another program/); assert.equal(result.err.split('\n').length, 1);
  assert.equal(await readSession(dir), null, 'nothing is written when the port was not obtained');
  const token = key();
  await writeSession(dir, token);
  result = await cli(['start'], { dir, port });
  assert.equal(result.code, 1); assert.match(result.err, /another program/); assert.doesNotMatch(result.err, /already running/);
  assert.equal(await readSession(dir), token);
  const other = createBridge({ token: key() });
  result = await cli(['start'], { dir, port: await listening(t, other.server) });
  assert.equal(result.code, 1); assert.match(result.err, /different key/);
});

test('a 0.2.0 bridge answering the stored key gives start exit 1 with a version message, and gets no command', async t => {
  const dir = folder(t), token = key(), paths = [];
  await writeSession(dir, token);
  const old = await listening(t, http.createServer((req, res) => { // 0.2.0: no version header, no version field
    paths.push(req.url);
    res.writeHead(req.headers.authorization === `Bearer ${token}` ? 200 : 401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ connected: true, client: { clientId: 'ab12cd', document: 'Doc' }, pending: null }));
  }));
  const newer = await listening(t, createBridge({ token, version: '99.0.0' }).server);
  for (const [port, name] of [[old, /older Design Bridge/], [newer, /Design Bridge 99\.0\.0/]]) {
    for (const args of [['start'], ['status'], ['styles', '--target', 'ab12cd'], ['rotate']]) {
      const result = await cli(args, { dir, port });
      assert.equal(result.code, 1, args[0]); assert.match(result.err, /Version mismatch/); assert.match(result.err, name);
      assert.doesNotMatch(result.out + result.err, /already running/);
    }
  }
  assert.ok(!paths.includes('/command'), 'a command must not reach a bridge that ignores the target');
  assert.equal(await readSession(dir), token);
});

test('stdout of start never contains the key', async t => {
  const dir = folder(t), lines = [];
  for (const name of ['log', 'error', 'info', 'warn']) t.mock.method(console, name, (...args) => lines.push(args.join(' ')));
  const { port } = await started(t, dir, {}), first = await readSession(dir);
  await main(['start'], { dir, port });
  await main(['rotate'], { dir, port });
  const second = await readSession(dir), text = lines.join('\n');
  assert.notEqual(first, second);
  assert.match(text, new RegExp(`listening on http://127.0.0.1:${port}`));
  assert.ok(!text.includes(first) && !text.includes(second));
  assert.doesNotMatch(text, /[a-f0-9]{32}/);
});

test('rotate with the service running: new key persisted, held poll closed, client cleared, old key gets 401', async t => {
  const dir = folder(t), { port } = await started(t, dir), old = await readSession(dir);
  assert.equal((await post(port, old, '/connect', { clientId: 'panel-one', document: 'Doc' })).status, 200);
  const held = get(port, old, '/next?clientId=panel-one');
  while (!(await (await get(port, old)).json()).connected) ;
  const result = await cli(['rotate'], { dir, port });
  assert.equal(result.code, 0, result.err);
  assert.equal((await held).status, 204);
  const [session, html] = files(dir), token = JSON.parse(session).token;
  assert.notEqual(token, old); assert.equal(html, token);
  for (const path of ['/status', '/next?clientId=panel-one']) assert.equal((await get(port, old, path)).status, 401);
  for (const path of ['/connect', '/command', '/rotate']) assert.equal((await post(port, old, path, { clientId: 'panel-one', op: 'document' })).status, 401);
  const status = await (await get(port, token)).json();
  assert.equal(status.connected, false); assert.equal(status.client, null);
});

test('rotate without the service rewrites both files', async t => {
  const dir = folder(t), old = key(), free = http.createServer(), port = await listening(t, free);
  await stop(free);
  await writeSession(dir, old);
  let released;
  const { close } = net.Server.prototype;
  t.mock.method(net.Server.prototype, 'close', function (...args) { released ??= readFileSync(join(dir, 'session.json'), 'utf8'); return close.apply(this, args); });
  assert.equal((await cli(['rotate'], { dir, port })).code, 0);
  const token = await readSession(dir);
  assert.equal(JSON.parse(released).token, token, 'the port is held until the new key is stored');
  assert.notEqual(token, old); assert.match(token, /^[a-f0-9]{64}$/); assert.equal(files(dir)[1], token);
});

test('rotate refuses while a bridge runs whose session file is gone, and the old key stays the only one', async t => {
  for (const damage of [unlinkSync, path => writeFileSync(path, '')]) {
    const dir = folder(t), { server, port } = await started(t, dir), old = await readSession(dir);
    damage(join(dir, 'session.json'));
    const result = await cli(['rotate'], { dir, port });
    assert.equal(result.code, 1, result.out); assert.match(result.err, /stop the running bridge first/i); assert.equal(result.err.split('\n').length, 1);
    assert.equal((await get(port, old)).status, 200);
    assert.equal(await readSession(dir), null); assert.equal(readFileSync(join(dir, 'key.html'), 'utf8'), old, 'nothing was written');
    await stop(server);
    assert.equal((await cli(['rotate'], { dir, port })).code, 0, 'and works as the message says');
    assert.notEqual(await readSession(dir), old);
  }
});

test('a key rotated just before start gets the port is not undone', async t => {
  const dir = folder(t), old = key(), next = key(), { listen } = net.Server.prototype;
  await writeSession(dir, old);
  t.mock.method(net.Server.prototype, 'listen', function (...args) {
    writeFileSync(join(dir, 'key.html'), next); writeFileSync(join(dir, 'session.json'), JSON.stringify({ token: next }));
    return listen.apply(this, args);
  });
  const { port } = await started(t, dir);
  assert.equal(await readSession(dir), next); assert.equal(files(dir)[1], next);
  assert.equal((await get(port, next)).status, 200); assert.equal((await get(port, old)).status, 401);
});

test('until the key is known the bridge answers 503, which the panel retries, and never 401', async t => {
  const token = key(), { server, useToken } = createBridge({ token: null }), port = await listening(t, server);
  assert.equal((await get(port, token)).status, 503);
  assert.equal((await post(port, 'null', '/rotate', {})).status, 503);
  useToken(token);
  assert.equal((await get(port, token)).status, 200); assert.equal((await get(port, 'null')).status, 401);
});

test('a rotate that cannot save the new key keeps the old one in the files, in the bridge and in the panel', async t => {
  const dir = folder(t), { port } = await started(t, dir), token = await readSession(dir), session = join(dir, 'session.json');
  await post(port, token, '/connect', { clientId: 'panel-one', document: 'Doc' });
  const held = get(port, token, '/next?clientId=panel-one');
  while (!(await (await get(port, token)).json()).connected) ;
  unlinkSync(session); mkdirSync(session); // key.html can be written, session.json cannot
  const refused = await post(port, token, '/rotate', {});
  assert.equal(refused.status, 500); assert.match((await refused.json()).error, /could not be saved/);
  assert.equal(readFileSync(join(dir, 'key.html'), 'utf8'), token);
  assert.equal((await (await get(port, token)).json()).client.document, 'Doc');
  const command = post(port, token, '/command', {}); // refused, but proves that the bridge still takes the key
  assert.equal((await command).status, 400);
  assert.equal((await post(port, token, '/disconnect', { clientId: 'panel-one' })).status, 200);
  assert.equal((await held).status, 204, 'the poll was held until the panel left');
});

test('the bridge switches keys only after the save, and starts nothing meanwhile', async t => {
  const token = key(), saved = [];
  let finish;
  const { server } = createBridge({ token, onRotate: next => { saved.push(next); return new Promise(resolve => { finish = resolve; }); } }), port = await listening(t, server);
  await post(port, token, '/connect', { clientId: 'panel-one', document: 'Doc' });
  const rotation = post(port, token, '/rotate', {});
  while (!finish) await get(port, token);
  const status = await get(port, token);
  assert.equal(status.status, 200, 'a connected panel is not refused during the save'); assert.equal((await status.json()).client.document, 'Doc');
  assert.equal((await get(port, saved[0])).status, 401);
  assert.equal((await post(port, token, '/rotate', {})).status, 409); assert.equal(saved.length, 1);
  const command = await fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Expect-Client': 'panel-' }, body: '{"op":"styles"}' });
  assert.equal(command.status, 409); assert.match((await command.json()).error, /key is being replaced/);
  finish();
  assert.equal((await rotation).status, 200);
  assert.equal((await get(port, token)).status, 401);
  assert.equal((await (await get(port, saved[0])).json()).client, null);
});

test('start repairs a missing or different key file while the bridge runs, and leaves session.json alone', async t => {
  const dir = folder(t), { port } = await started(t, dir), before = files(dir), past = new Date(2020, 0, 1), html = join(dir, 'key.html');
  utimesSync(join(dir, 'session.json'), past, past);
  for (const damage of [() => unlinkSync(html), () => writeFileSync(html, key())]) {
    damage();
    const result = await cli(['start'], { dir, port });
    assert.equal(result.code, 0, result.err); assert.match(result.out, /already running/);
    assert.deepEqual(files(dir), before);
  }
  assert.equal(statSync(join(dir, 'session.json')).mtimeMs, past.getTime());
});

test('key files are readable only by their owner', { skip: process.platform === 'win32' && 'POSIX file modes do not exist on Windows' }, async t => {
  const dir = folder(t);
  await started(t, dir);
  for (const name of ['session.json', 'key.html']) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600, name);
});

test('start binds exactly the two loopback addresses and serves both alike', { skip: NO_IPV6 }, async t => {
  const servers = [], { listen } = net.Server.prototype;
  t.mock.method(net.Server.prototype, 'listen', function (...args) { servers.push(this); return listen.apply(this, args); });
  const dir = folder(t), { server, port } = await started(t, dir), token = await readSession(dir);
  assert.deepEqual(servers.map(item => [item.address().address, item.address().port]), [['127.0.0.1', port], ['::1', port]]);
  const status = (host, headers) => new Promise((resolve, reject) => {
    http.get({ host, port, path: '/status', agent: false, headers: { Authorization: `Bearer ${token}`, ...headers } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  for (const host of ['127.0.0.1', '::1']) {
    for (const name of ['localhost', '127.0.0.1', '[::1]']) assert.equal(await status(host, { Host: `${name}:${port}` }), 200, name + ' on ' + host);
    assert.equal(await status(host, { Origin: 'null' }), 200);
    for (const headers of [{ Host: 'evil.example' }, { Host: `evil.example:${port}` }, { Host: `localhost:${port + 1}` }, { Host: 'localhost' }, { Origin: 'https://evil.example' }]) assert.equal(await status(host, headers), 403, JSON.stringify(headers) + ' on ' + host);
    assert.equal(await status(host, { Authorization: 'Bearer wrong' }), 401);
  }
  const base = `http://[::1]:${port}`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/connect', { method: 'POST', headers, body: '{"clientId":"panel-one","document":"Doc"}' })).status, 200);
  const held = fetch(base + '/next?clientId=panel-one', { headers });
  while (!(await (await get(port, token)).json()).connected) ;
  assert.equal((await cli(['rotate'], { dir, port })).code, 0);
  assert.equal((await held).status, 204, 'one bridge behind both addresses');
  await stop(server);
  assert.deepEqual(servers.slice(0, 2).map(item => item.listening), [false, false]);
});

test('start refuses when the IPv6 loopback port belongs to another program', { skip: NO_IPV6 }, async t => {
  const dir = folder(t), port = await listening(t, net.createServer(), '::1');
  const result = await cli(['start'], { dir, port });
  assert.equal(result.code, 1, result.out); assert.match(result.err, /\[::1\]:\d+ is already used by another program/); assert.equal(result.err.split('\n').length, 1);
  assert.equal(existsSync(join(dir, 'session.json')), false);
  const free = http.createServer().listen(port, '127.0.0.1'); await once(free, 'listening'); // the IPv4 address was released
  await stop(free);
});

test('start continues on 127.0.0.1 when the machine has no IPv6 loopback', async t => {
  const { listen } = net.Server.prototype;
  for (const code of ['EADDRNOTAVAIL', 'EAFNOSUPPORT']) {
    const mock = t.mock.method(net.Server.prototype, 'listen', function (...args) {
      if (args[1] !== '::1') return listen.apply(this, args);
      process.nextTick(() => this.emit('error', Object.assign(new Error(code), { code })));
      return this;
    });
    const dir = folder(t), { port } = await started(t, dir);
    assert.equal((await get(port, await readSession(dir))).status, 200);
    assert.equal(mock.mock.callCount(), 2);
    mock.mock.restore();
  }
});

test('the CLI runs when it is started through a link, as npm link does', t => {
  const link = join(folder(t), 'linked');
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), link, 'junction');
  try { assert.match(execFileSync(process.execPath, [join(link, 'cli.mjs'), 'help'], { encoding: 'utf8' }), /design-bridge status/); }
  finally { unlinkSync(link); } // never leave a link to this repo inside a folder that is removed recursively
});
