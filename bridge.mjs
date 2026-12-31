import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createClient, MAX_BODY, targetOf, VERSION } from './client.mjs';
import { loadOrCreateToken, newToken, readSession, repairKeyFile, writeSession } from './session.mjs';

const MINUTE = 60000;
/** How long `start` stays up without a panel: `first` when none has connected yet, `panel` after one has gone. An unanswered command counts as a panel for `command`. */
const IDLE = { first: 10 * MINUTE, panel: 3 * MINUTE, command: 60 * MINUTE };
const origins = new Set(['null', 'https://www.figma.com', 'https://figma.com']);
const reply = (res, code, data) => {
  if (!res.destroyed && !res.writableEnded) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(data === undefined ? '' : JSON.stringify(data));
  }
};
async function parse(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected application/json');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    // Read to the end without keeping it: stopping here would cut the socket before the 400 is sent.
    if (size > MAX_BODY) chunks.length = 0; else chunks.push(chunk);
  }
  if (size > MAX_BODY) throw new Error('Request exceeds 8 MiB');
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** With `token: null` every request gets 503 until `useToken` is called. With `idle` (see IDLE) the bridge ends itself when nobody needs it. */
export function createBridge({ token = newToken(), version = VERSION, commandTimeout = 60000, pollTimeout = 20000, onRotate = async () => {}, idle, log = () => {} } = {}) {
  // ponytail: one connected document and one in-flight command; add routing only for simultaneous files.
  let client = null;
  let poll = null;
  let job = null;
  let rotating = false;
  let met = false; // A panel has connected in this run.
  let idleSince = null; // Every request with the key clears it.
  const history = new Map();
  let large; // ID of the one answer over 1 MB that the history keeps.
  let secret;
  function useToken(next) { token = next; secret = Buffer.from(`Bearer ${next}`); }
  if (token) useToken(token);
  const authenticated = req => {
    const supplied = Buffer.from(req.headers.authorization || '');
    return supplied.length === secret.length && timingSafeEqual(supplied, secret);
  };
  async function body(req) {
    const data = await parse(req);
    // The key may have been rotated while the body was arriving.
    if (!authenticated(req)) throw Object.assign(new Error('Invalid connection key'), { status: 401 });
    return data;
  }
  // A command decides alone while it runs: its panel is silent until it reports or the deadline passes.
  const active = () => !!client && (!!poll || (job ? !job.expired : Date.now() - client.seen < 30000));
  function finish(result) {
    clearTimeout(job.timer);
    history.set(job.id, { id: job.id, result });
    if (Buffer.byteLength(JSON.stringify(result)) > 1000000) { history.delete(large); large = job.id; }
    if (history.size > 50) history.delete(history.keys().next().value);
    reply(job.response, 200, { id: job.id, ...result });
    job = null;
  }
  // The plugin took the command and never reported. A late result can no longer arrive.
  function abandonExpired() { if (job?.expired) finish({ ok: false, outcome: 'unknown' }); }
  function closePoll() {
    if (!poll) return;
    const { response, timer } = poll;
    poll = null;
    clearTimeout(timer);
    reply(response, 204);
  }
  function deliver() {
    if (!poll || !job || job.delivered || job.clientId !== client.clientId) return;
    job.delivered = true;
    clearTimeout(poll.timer);
    reply(poll.response, 200, { id: job.id, command: job.command });
    poll = null;
  }
  function endWhenIdle() {
    const every = Math.min(5000, idle.first, idle.panel);
    let last = Date.now();
    idleSince = last;
    const timer = setInterval(() => {
      const now = Date.now(), gap = now - last - every, late = Math.abs(gap) > 30000; // The computer slept or its clock was set: the panel needs a moment to poll again.
      last = now;
      if (late) { if (job) job.since += gap; if (client) client.seen += gap; } // That time is neither the command's nor the panel's.
      if (active() || rotating || (job && now - job.since < idle.command)) { idleSince = null; return; }
      if (idleSince === null || late) idleSince = now;
      const wait = met ? idle.panel : idle.first;
      if (now - idleSince < wait) return;
      clearInterval(timer);
      log(`${met ? 'No panel for' : 'No panel connected in'} ${wait / MINUTE} minutes. Design Bridge has stopped; start it again with design-bridge start.`);
      server.close();
      server.closeAllConnections();
    }, every);
    server.on('close', () => clearInterval(timer));
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Design-Bridge', version);
    const origin = req.headers.origin;
    const hosts = ['127.0.0.1', 'localhost', '[::1]'].map(name => `${name}:${req.socket.localPort}`);
    if (!hosts.includes(req.headers.host) || (origin && !origins.has(origin))) return reply(res, 403, { error: 'Origin or Host rejected' });
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') return reply(res, 204);
    if (!secret) return reply(res, 503, { error: 'Design Bridge is starting. Try again.' });
    if (!authenticated(req)) return reply(res, 401, { error: 'Invalid connection key' });
    idleSince = null; // Whoever asks is about to need the service: `start` on a held port, or `status --wait`.
    try {
      const url = new URL(req.url, `http://${hosts[0]}`);
      if (req.method === 'GET' && url.pathname === '/status') {
        return reply(res, 200, { version, connected: active(), client, pending: job && { id: job.id, delivered: job.delivered } });
      }
      if (req.method === 'POST' && url.pathname === '/connect') {
        const info = await body(req);
        if (typeof info.clientId !== 'string' || info.clientId.length > 100 || !info.clientId) throw new Error('Missing clientId');
        // An expired command may still report, so only a click in the new panel (takeover) gives up on it.
        if (client && client.clientId !== info.clientId && (active() || job)) {
          if (job && !job.expired) return reply(res, 409, { error: 'Another Figma document is running a command. Try again when it finishes.', document: client.document, pending: true });
          if (info.takeover !== true) return reply(res, 409, { error: 'Another Figma document is connected', document: client.document, pending: !!job });
        }
        abandonExpired();
        closePoll();
        client = { clientId: info.clientId, document: String(info.document || '').slice(0, 200), page: String(info.page || '').slice(0, 200), seen: Date.now() };
        met = true;
        return reply(res, 200, { connected: true });
      }
      if (req.method === 'GET' && url.pathname === '/next') {
        if (!client || url.searchParams.get('clientId') !== client.clientId) return reply(res, 409, { error: 'Connect this document first' });
        if (poll) return reply(res, 409, { error: 'A poll is already active' });
        client.seen = Date.now();
        abandonExpired(); // A panel polls only when it holds no command, so this one was lost on the way.
        const waiting = { response: res, timer: setTimeout(() => {
          if (poll === waiting) poll = null;
          reply(res, 204);
        }, pollTimeout) };
        poll = waiting;
        res.on('close', () => { clearTimeout(waiting.timer); if (poll === waiting) { poll = null; client.seen = 0; } });
        deliver();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/result') {
        const data = await body(req);
        if (data.clientId !== client?.clientId) return reply(res, 409, { error: 'Wrong client' });
        if (history.has(data.id)) return reply(res, 200, { accepted: true });
        if (!job || data.id !== job.id || !job.delivered) return reply(res, 409, { error: 'Unknown command' });
        if (typeof data.result?.ok !== 'boolean') throw new Error('Invalid result');
        client.seen = Date.now();
        finish(data.result);
        return reply(res, 200, { accepted: true });
      }
      if (req.method === 'POST' && url.pathname === '/disconnect') {
        const data = await body(req);
        if (data.clientId !== client?.clientId) return reply(res, 409, { error: 'Wrong client' });
        if (job) return reply(res, 409, { error: 'Wait for the current command before disconnecting' });
        closePoll();
        client = null;
        return reply(res, 200, { connected: false });
      }
      if (req.method === 'POST' && url.pathname === '/rotate') {
        if (job) return reply(res, 409, { error: 'A command is still pending. Rotate the key when it finishes, or stop the bridge first.' });
        if (rotating) return reply(res, 409, { error: 'The key is already being replaced.' });
        const next = newToken();
        rotating = true;
        // The old key stays valid during the save: a panel that gets 401 stops for good.
        try { await onRotate(next); }
        catch (error) {
          await onRotate(token).catch(() => {}); // Best effort: the files may already hold part of the new key.
          return reply(res, 500, { error: 'The new key could not be saved: ' + error.message });
        } finally { rotating = false; }
        useToken(next);
        closePoll();
        client = null;
        return reply(res, 200, { rotated: true });
      }
      if (req.method === 'POST' && url.pathname === '/command') {
        const command = await body(req);
        if (!command || typeof command.op !== 'string' || command.op.length > 100) throw new Error('Command needs an op');
        if (!job && !active()) return reply(res, 503, { error: 'Open Design Bridge in Figma and connect first' });
        if (req.headers['x-expect-client'] !== targetOf(client.clientId)) return reply(res, 409, { error: `The target code is from another document or an earlier run of the plugin; ${JSON.stringify(client.document)} is connected now. Nothing was sent. Run design-bridge status and confirm the document before using its target.`, code: 'TARGET_CHANGED', document: client.document });
        if (job) return reply(res, 409, { error: 'A command is still pending. Inspect status; do not retry a mutation.', id: job.id });
        if (rotating) return reply(res, 409, { error: 'The connection key is being replaced. Nothing was sent.' });
        const id = randomUUID();
        job = { id, clientId: client.clientId, command, response: res, since: Date.now(), delivered: false, timer: setTimeout(() => {
          if (!job || job.id !== id) return;
          if (!job.delivered) { finish({ ok: false, error: 'Plugin did not collect the command; no changes made' }); return; }
          // Keep a delivered job until its result arrives or its panel is gone. Retrying could duplicate a design.
          job.expired = true;
          reply(res, 504, { id, ok: false, outcome: 'unknown', error: 'Figma is still processing or disconnected. Do not resend. Check result ' + id });
        }, commandTimeout) };
        deliver();
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/result/')) {
        const id = url.pathname.slice('/result/'.length);
        if (history.has(id)) return reply(res, 200, history.get(id));
        if (job?.id === id) return reply(res, 202, { id, pending: true, delivered: job.delivered });
        return reply(res, 404, { error: 'Result not found in this server session' });
      }
      reply(res, 404, { error: 'Unknown endpoint' });
    } catch (error) { reply(res, error.status || 400, { error: error.message }); }
  });
  server.on('close', () => { if (poll) clearTimeout(poll.timer); if (job) clearTimeout(job.timer); });
  if (idle) server.once('listening', endWhenIdle);
  server.requestTimeout = 30000;
  return { server, token, useToken };
}

async function listen(server, port, host) { server.listen(port, host); await once(server, 'listening'); }

/** The panel calls localhost, which may resolve to ::1 first. Whatever answers there receives the key, so it must be this server. */
async function listenOnIPv6(server) {
  const { port } = server.address();
  // The same options that http.Server gives its own sockets.
  const second = net.createServer({ allowHalfOpen: true, noDelay: true }, socket => server.emit('connection', socket));
  try { await listen(second, port, '::1'); }
  catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) return; // This machine has no IPv6 loopback.
    throw new Error(`[::1]:${port} is already used by another program, which could receive the key from Figma (${error.code}). Stop it, then run design-bridge start.`);
  }
  server.on('close', () => second.close());
}

/** Replaces the stored key while no bridge runs. Holding the port proves that, and keeps one from starting with the old key. */
export async function rotateOffline({ dir, port = 3847 }) {
  const guard = net.createServer(socket => socket.destroy());
  try { await listen(guard, port, '127.0.0.1'); }
  catch (error) { throw new Error(`The key was not changed: port ${port} is in use (${error.code}). Stop the running bridge first, then run design-bridge rotate again.`); }
  try { await writeSession(dir, newToken()); }
  finally { await new Promise(resolve => guard.close(resolve)); }
}

/** Resolves to the running server, or to null when this folder's bridge already holds the port. */
export async function start({ dir, port = 3847, log = console.log, idle = IDLE }) {
  const { server, useToken } = createBridge({ token: null, onRotate: next => writeSession(dir, next), idle, log });
  try { await listen(server, port, '127.0.0.1'); }
  catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    if (!await readSession(dir)) throw new Error(`Port ${port} is already used by another program. Stop it, then run design-bridge start.`);
    await createClient({ dir, port }).status(); // Throws unless it is this version with this key.
    await repairKeyFile(dir);
    log(`Design Bridge is already running on http://127.0.0.1:${port}`);
    return null;
  }
  let created;
  try {
    await listenOnIPv6(server);
    // Only now: while the port was free, `rotate` could replace the stored key.
    const stored = await loadOrCreateToken(dir);
    created = stored.created;
    await writeSession(dir, stored.token);
    useToken(stored.token);
  } catch (error) { server.close(); server.closeAllConnections(); throw error; }
  log(`Design Bridge is listening on http://127.0.0.1:${server.address().port}`);
  log(created ? 'A new key was created. Run the Design Bridge plugin in Figma; if it is already open, run it again.' : 'Run the Design Bridge plugin in Figma. It connects by itself.');
  log('Keep this process running. Stop with Ctrl+C.');
  log(`It stops by itself ${idle.panel / MINUTE} minutes after the plugin is stopped or its file is closed, or after ${idle.first / MINUTE} minutes if the plugin is never run.`);
  return server;
}
