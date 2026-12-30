// The stored key, `start` and `rotate`. Every test uses a temporary folder and an ephemeral port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge, start } from '../bridge.mjs';
import { main } from '../cli.mjs';
import { loadOrCreateToken, readSession, writeSession } from '../session.mjs';

const key = () => randomBytes(32).toString('hex');
const quiet = { log() {} };
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const stop = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
async function started(t, dir, options = quiet) {
  const server = await start({ dir, port: 0, ...options });
  t.after(() => stop(server));
  return { server, port: server.address().port };
}
async function listening(t, server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => stop(server));
  return server.address().port;
}
async function cli(args, options) {
  const out = [], err = [];
  const code = await main(args, { log: line => out.push(line), error: line => err.push(line), ...options });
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
  assert.equal((await cli(['rotate'], { dir, port })).code, 0);
  const token = await readSession(dir);
  assert.notEqual(token, old); assert.match(token, /^[a-f0-9]{64}$/); assert.equal(files(dir)[1], token);
});

test('a rotate that cannot save the new key keeps the old one', async t => {
  const token = key();
  const port = await listening(t, createBridge({ token, onRotate: async () => { throw new Error('disk full'); } }).server);
  const refused = await post(port, token, '/rotate', {});
  assert.equal(refused.status, 500); assert.match((await refused.json()).error, /disk full/);
  assert.equal((await get(port, token)).status, 200);
});

test('the CLI runs when it is started through a link, as npm link does', t => {
  const link = join(folder(t), 'linked');
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), link, 'junction');
  try { assert.match(execFileSync(process.execPath, [join(link, 'cli.mjs'), 'help'], { encoding: 'utf8' }), /design-bridge status/); }
  finally { unlinkSync(link); } // never leave a link to this repo inside a folder that is removed recursively
});
