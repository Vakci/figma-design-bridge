import { readFile, stat } from 'node:fs/promises';
import { parse, resolve } from 'node:path';
import { checkSize } from './client.mjs';

const MAX_FILE = 5000000, MAX_SVG = 1000000; // Both limits of the plugin.
const MAGIC = { png: '\x89PNG\r\n\x1a\n', jpg: '\xff\xd8\xff', gif: 'GIF8' };
/** png, jpg or gif by the first bytes; undefined for anything else. */
export const imageType = bytes => Object.keys(MAGIC).find(type => bytes.subarray(0, 8).toString('latin1').startsWith(MAGIC[type]));

/** The text of a file whose root element is <svg>; undefined for anything else. */
function svgText(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return undefined; }
  // One item at a time, because a single pattern for the whole prolog can take exponential time.
  for (let rest = text, before; rest !== before;) {
    if (/^<svg[\s/>]/.test(rest)) return text;
    before = rest;
    rest = rest.replace(/^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s[^>[]*(?:\[[\s\S]*?\]\s*)?>)/, '');
  }
}

/**
 * Reads only what Figma can place, also for palette. Untrusted text in a document can lead an agent to name any file here, and
 * a design is shared: without the content check, `file` would copy the connection key into it.
 */
async function load(file, baseDir, svg, op) {
  if (typeof file !== 'string') throw new Error('file must be a path in quotes; nothing was sent');
  const path = resolve(baseDir, file), { root } = parse(path), refuse = why => { throw new Error(`${path} ${why}; nothing was sent`); };
  // Opening \\server\share would log in to a server that the document chose.
  if (root.startsWith('\\\\') && root !== parse(resolve(baseDir)).root) refuse('is a network or device path; copy the file next to the command');
  const info = await stat(path);
  if (!info.isFile()) refuse('is not a file');
  if (info.size > MAX_FILE) refuse(`has ${info.size} bytes, and the limit is ${MAX_FILE}`);
  const bytes = await readFile(path);
  if (!svg && imageType(bytes)) return bytes.toString('base64');
  if (op === 'palette' && svgText(bytes) !== undefined) refuse('is an SVG, which states its colors exactly: place it with svg.create and run colors on that node');
  if (!svg) refuse('is not a PNG, JPEG or GIF image');
  const text = svgText(bytes);
  if (text === undefined) refuse('is not an SVG file');
  if (text.length > MAX_SVG) refuse(`has ${text.length} characters, and the limit for an SVG is ${MAX_SVG}`);
  return text;
}

/** The command with the content of each `file` in place of its path: `data` for images, `svg` for svg.create. */
export async function inlineFiles(command, baseDir) {
  let size = 0;
  async function inline(value) {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      const items = [];
      for (const item of value) items.push(await inline(item));
      return items;
    }
    const result = {}, svg = value.op === 'svg.create', reads = 'file' in value && (svg || ['image.create', 'palette'].includes(value.op) || value.type === 'IMAGE');
    for (const key of Object.keys(value)) if (!reads || key !== 'file') result[key] = await inline(value[key]);
    if (reads) {
      const content = await load(value.file, baseDir, svg, value.op);
      checkSize(size += content.length); // Before the next file is read.
      result[svg ? 'svg' : 'data'] = content;
    }
    return result;
  }
  return inline(command);
}
