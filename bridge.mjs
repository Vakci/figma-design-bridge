import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const MAX_BODY = 8 * 1024 * 1024;
const origins = new Set(['null', 'https://www.figma.com', 'https://figma.com']);
const reply = (res, code, data) => {
  if (!res.destroyed && !res.writableEnded) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(data === undefined ? '' : JSON.stringify(data));
  }
};
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected application/json');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Request exceeds 8 MiB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createBridge({ token = randomBytes(32).toString('hex'), commandTimeout = 60000, pollTimeout = 20000 } = {}) {
  // ponytail: one connected document and one in-flight command; add routing only for simultaneous files.
  let client = null;
  let poll = null;
  let job = null;
  const history = new Map();
  const secret = Buffer.from(`Bearer ${token}`);
  const authenticated = req => {
    const supplied = Buffer.from(req.headers.authorization || '');
    return supplied.length === secret.length && timingSafeEqual(supplied, secret);
  };
  function finish(result) {
    clearTimeout(job.timer);
    history.set(job.id, { id: job.id, result });
    if (history.size > 50) history.delete(history.keys().next().value);
    reply(job.response, 200, { id: job.id, ...result });
    job = null;
  }
  function deliver() {
    if (!poll || !job || job.delivered) return;
    job.delivered = true;
    clearTimeout(poll.timer);
    reply(poll.response, 200, { id: job.id, command: job.command });
    poll = null;
  }
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const expectedHost = `127.0.0.1:${server.address()?.port}`;
    if (![expectedHost, `localhost:${server.address()?.port}`].includes(req.headers.host) || (origin && !origins.has(origin))) return reply(res, 403, { error: 'Origin or Host rejected' });
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') return reply(res, 204);
    if (!authenticated(req)) return reply(res, 401, { error: 'Invalid connection key' });
    try {
      const url = new URL(req.url, `http://${expectedHost}`);
      if (req.method === 'GET' && url.pathname === '/status') {
        return reply(res, 200, { connected: !!client && (!!poll || !!job || Date.now() - client.seen < 30000), client, pending: job && { id: job.id, delivered: job.delivered } });
      }
      if (req.method === 'POST' && url.pathname === '/connect') {
        const info = await body(req);
        if (typeof info.clientId !== 'string' || info.clientId.length > 100 || !info.clientId) throw new Error('Missing clientId');
        if (client && client.clientId !== info.clientId && (poll || job || Date.now() - client.seen < 30000)) return reply(res, 409, { error: 'Another Figma document is connected. Disconnect it first.' });
        client = { clientId: info.clientId, document: String(info.document || '').slice(0, 200), page: String(info.page || '').slice(0, 200), seen: Date.now() };
        return reply(res, 200, { connected: true });
      }
      if (req.method === 'GET' && url.pathname === '/next') {
        if (!client || url.searchParams.get('clientId') !== client.clientId) return reply(res, 409, { error: 'Connect this document first' });
        if (poll) return reply(res, 409, { error: 'A poll is already active' });
        client.seen = Date.now();
        const waiting = { response: res, timer: setTimeout(() => {
          if (poll === waiting) poll = null;
          reply(res, 204);
        }, pollTimeout) };
        poll = waiting;
        res.on('close', () => { clearTimeout(waiting.timer); if (poll === waiting) poll = null; });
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
        if (poll) { clearTimeout(poll.timer); reply(poll.response, 204); poll = null; }
        client = null;
        return reply(res, 200, { connected: false });
      }
      if (req.method === 'POST' && url.pathname === '/command') {
        const command = await body(req);
        if (!command || typeof command.op !== 'string' || command.op.length > 100) throw new Error('Command needs an op');
        if (job) return reply(res, 409, { error: 'A command is still pending. Inspect status; do not retry a mutation.', id: job.id });
        if (!client || (!poll && Date.now() - client.seen > 30000)) return reply(res, 503, { error: 'Open Design Bridge in Figma and connect first' });
        const id = randomUUID();
        job = { id, command, response: res, delivered: false, timer: setTimeout(() => {
          if (!job || job.id !== id) return;
          if (!job.delivered) { finish({ ok: false, error: 'Plugin did not collect the command; no changes made' }); return; }
          // Keep a delivered job until its result arrives. Retrying could duplicate a design.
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
    } catch (error) { reply(res, 400, { error: error.message }); }
  });
  server.on('close', () => { if (poll) clearTimeout(poll.timer); if (job) clearTimeout(job.timer); });
  server.requestTimeout = 30000;
  return { server, token };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server, token } = createBridge();
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(3847, '127.0.0.1', async () => {
    const directory = new URL('./.bridge/', import.meta.url);
    await mkdir(directory, { recursive: true });
    await writeFile(new URL('session.json', directory), JSON.stringify({ url: 'http://127.0.0.1:3847', token }), { mode: 0o600 });
    console.log('Design Bridge is listening on http://127.0.0.1:3847');
    console.log('Connection key (paste into the Figma plugin): ' + token);
    console.log('Keep this process running. Stop with Ctrl+C.');
  });
}
