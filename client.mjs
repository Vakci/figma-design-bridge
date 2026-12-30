import { readFileSync } from 'node:fs';
import { newToken, readSession, writeSession } from './session.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
export const targetOf = clientId => clientId.slice(0, 6);

// `offline`: no bridge of this folder is running, as opposed to one that refused.
const offline = message => Object.assign(new Error(message), { offline: true });

export function createClient({ dir, port = 3847 }) {
  async function call(path, { method = 'GET', body, headers, timeout = 5000 } = {}) {
    const token = await readSession(dir);
    if (!token) throw offline('No connection key yet. Run design-bridge start first.');
    let response, data;
    try {
      response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }
      });
      if (response.headers.get('x-design-bridge') === VERSION) data = await response.json();
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') throw offline('The bridge is not running. Run design-bridge start.');
      throw new Error(`Port ${port} did not answer as Design Bridge (${error.cause?.code || error.name}); another program may hold it. If a command was sent, check design-bridge status before resending it.`);
    }
    if (data === undefined) {
      const found = response.headers.get('x-design-bridge');
      throw new Error(`Version mismatch: port ${port} is held by ${found ? `Design Bridge ${found}` : 'an older Design Bridge or another program'}, and this is Design Bridge ${VERSION}. Stop it, then run design-bridge start.`);
    }
    if (response.status === 401) throw new Error(`The Design Bridge on port ${port} uses a different key. Stop it, then run design-bridge start.`);
    return { status: response.status, data };
  }
  return {
    status: () => call('/status'),
    result: id => call('/result/' + encodeURIComponent(id)),
    async command(command, target) {
      // A 0.2.0 bridge ignores the target and would run the command, so check the version before sending.
      await call('/status');
      return call('/command', { method: 'POST', body: command, headers: { 'X-Expect-Client': target }, timeout: 70000 });
    },
    async rotate() {
      try {
        const { status, data } = await call('/rotate', { method: 'POST' });
        if (status !== 200) throw new Error(data.error);
      } catch (error) {
        if (!error.offline) throw error;
        await writeSession(dir, newToken());
      }
    }
  };
}
