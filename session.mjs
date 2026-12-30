import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const KEY = /^[a-f0-9]{64}$/;
export const newToken = () => randomBytes(32).toString('hex');

async function read(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/** The stored key, or null when there is no valid one. */
export async function readSession(dir) {
  const text = await read(join(dir, 'session.json'));
  try {
    const { token } = JSON.parse(text);
    return typeof token === 'string' && KEY.test(token) ? token : null;
  } catch { return null; }
}

/** Does not write: only the process that got the port may store a key. */
export async function loadOrCreateToken(dir) {
  const token = await readSession(dir);
  return token ? { token, created: false } : { token: newToken(), created: true };
}

async function save(dir, name, content) {
  const file = join(dir, name);
  // An unchanged file is left alone, so Figma's hot reload has no reason to restart the plugin.
  if (await read(file) !== content) await writeFile(file, content, { mode: 0o600 });
}

/** key.html first: session.json decides which key is valid, and the next start repairs key.html from it. */
export async function writeSession(dir, token) {
  await mkdir(dir, { recursive: true });
  await save(dir, 'key.html', token);
  await save(dir, 'session.json', JSON.stringify({ token }));
}

/** Never writes session.json, so it cannot bring back a key that is being rotated away. */
export async function repairKeyFile(dir) {
  const token = await readSession(dir);
  if (token) await save(dir, 'key.html', token);
}
