// The CLI against a bridge on an ephemeral port, with the real plugin code on a fake document behind it.
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import { createBridge } from '../bridge.mjs';
import { main } from '../cli.mjs';
import { writeSession } from '../session.mjs';

export const TARGET = 'ab12cd';

/** `answer` gets each command the bridge delivers and returns the plugin's result, or null to never report. */
export async function openCli(t, answer, options) {
  const dir = mkdtempSync(join(tmpdir(), 'design-bridge-')), { server, token } = createBridge(options);
  const self = { dir, server, commands: [], requests: [], answers: [] }; // answers: bytes of each reply to a command
  await writeSession(dir, token);
  server.prependListener('request', (req, res) => {
    const { end } = res;
    self.requests.push(req.url);
    if (req.url === '/command') res.end = body => { self.answers.push(Buffer.byteLength(body)); return end.call(res, body); };
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const { port } = server.address(), clientId = TARGET + '0'.repeat(26);
  const call = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    const text = await response.text();
    return text && JSON.parse(text);
  };
  await call('/connect', { clientId, document: 'Doc', page: 'Page 1' });
  (async () => {
    for (;;) {
      const job = await call('/next?clientId=' + clientId);
      if (!job) continue;
      self.commands.push(job.command);
      const result = await answer(job.command);
      if (!result) return;
      await call('/result', { clientId, id: job.id, result });
    }
  })().catch(() => { /* The bridge was closed. */ });
  t.after(() => new Promise(resolve => { server.close(() => { rmSync(dir, { recursive: true, force: true }); resolve(); }); server.closeAllConnections(); }));
  /** Runs one command. `input` is what a pipe would hold; output counts the line ends a terminal gets. */
  self.cli = async (args, input = '') => {
    const out = [], err = [];
    const code = await main(args, { dir, port, stdin: Readable.from([input]), log: line => out.push(line + '\n'), error: line => err.push(line + '\n') });
    assert.ok(![...out, ...err].join('').includes(token) && !self.requests.join().includes(token), args[0] + ' exposed the key');
    return { code, out: out.join(''), err: err.join(''), get json() { return JSON.parse(out.join('')); } };
  };
  return self;
}
