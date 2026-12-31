#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, readlink, realpath, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { rotateOffline, start } from './bridge.mjs';
import { createClient, targetOf } from './client.mjs';
import { imagesOf, writeHandoff } from './handoff.mjs';
import { imageType, inlineFiles } from './inline.mjs';

// Usage and description of each command. The help, the parser and the usage errors all read the usage.
const COMMANDS = {
  start: ['', 'run the bridge; ends by itself'],
  rotate: ['', 'replace the connection key'],
  'install-skill': ['[--claude | --codex]', 'link the agent skill'],
  status: ['[--wait s]', 'document, target, page, selection; --wait: for the plugin (60 s)'],
  document: ['', 'target, pages and root nodes'],
  result: ['<request-id>', 'answer of an earlier run'],
  tree: ['[id] [--depth n]', 'outline of a node or the page, depth 3'],
  find: ['[name] [--type T] [--text s] [--component id] [--in id] [--limit n]', 'nodes by part of name or text'],
  get: ['<id> [--depth n] [--fields a,b] [--raw]', 'properties, depth 2; --fields: only those, depth 0'],
  selection: ['', 'the selected nodes'],
  colors: ['<id> [--hex RRGGBB]', 'colors of a node, their uses; --hex: all nodes of one'],
  palette: ['[id|file] [--count n] [--points x,y;x,y] [--harmony [rule]] [--base RRGGBB]', 'main colors; --points: exact ones at x%,y%; --harmony: six-color sets'],
  styles: ['[name]', 'local styles'],
  variables: ['[name]', 'local variables'],
  fonts: ['<name>', 'font families'],
  run: ['<file|-> [--out file]', 'send JSON; - is stdin; --out saves the answer, prints a summary'],
  export: ['<id> <file> [--scale n] [--max n]', 'as .png, .jpg, .svg or .pdf; --max: longer side, px'],
  preview: ['<id> <file.png>', 'PNG to check, at most 1568 px'],
  image: ['<id> <file>', 'original of an image fill'],
  handoff: ['<id> <new-directory> [--max-nodes n] [--assets]', 'design package for code']
};
const NO_TARGET = ['help', 'start', 'rotate', 'install-skill', 'status', 'document', 'result'], NOT_JSON = ['help', 'start', 'rotate', 'install-skill', 'tree', 'export', 'preview', 'image'];
const FORMATS = { '.png': 'PNG', '.jpg': 'JPG', '.jpeg': 'JPG', '.svg': 'SVG', '.pdf': 'PDF' };
const HELP = `design-bridge <command>: works on the document open in Figma while the Design Bridge plugin runs.
From tree on, commands need --target <target from status>. Output is compact JSON (--pretty indents), text for tree.

${Object.entries(COMMANDS).map(([name, [usage, about]]) => `${name}${usage && ' ' + usage}: ${about}`).join('\n')}

Quote an argument that contains ";".`;
const NODE_ID = /^I?\d+:\d+(;\d+:\d+)*$/;
const NEEDS_TARGET = 'Run design-bridge status and pass its target with --target';

/** Positional arguments and options of a command. Throws for anything its usage does not name. */
function parse(action, args) {
  const usage = action === 'help' ? '' : COMMANDS[action][0], options = {}, places = usage.match(/<[^>]+>|(?<!--[a-z]+ )\[[a-z|]+\]/g) || [];
  const refuse = message => { throw new Error(`${message}. Usage: ${['design-bridge', action, usage].filter(Boolean).join(' ')}`); };
  for (const [, name, value] of usage.matchAll(/--([a-z-]+)( [^|\]]+)?(?=\]| \|)/g)) options[name] = { type: value ? 'string' : 'boolean' };
  if (action === 'find') options.name = { type: 'string' };
  if (!NOT_JSON.includes(action)) options.pretty = { type: 'boolean' };
  if (!NO_TARGET.includes(action)) options.target = { type: 'string' };
  if (args.at(-1) === '--wait') args = [...args, '60'];
  if (options.harmony) { // Its value may be missing; a file or an ID after it is not one.
    const end = args.includes('--') ? args.indexOf('--') : args.length;
    args = args.map((arg, i) => arg === '--harmony' && i < end && !/^[a-z][a-z-]*$/.test(args[i + 1] || '') ? '--harmony=' : arg);
  }
  let parsed;
  try { parsed = parseArgs({ args, options, allowPositionals: true }); }
  catch (error) {
    if (options.target && error.message.includes("'--target")) throw new Error(NEEDS_TARGET);
    refuse(error.message.replace(/\. To specify a positional.*/s, '').replace(/\.$/, ''));
  }
  const { values, positionals } = parsed;
  if (options.target && !values.target) throw new Error(NEEDS_TARGET);
  if (positionals.length > places.length) refuse('Unexpected argument ' + JSON.stringify(positionals[places.length]));
  if (positionals.length < places.filter(place => place[0] === '<').length) refuse('Missing ' + places[positionals.length]);
  if (action === 'palette' && !positionals.length && values.base === undefined) refuse('Missing <id|file> or --base');
  if (values.harmony === '') values.harmony = true;
  for (const name of ['wait', 'depth', 'limit', 'scale', 'max', 'max-nodes', 'count']) {
    if (values[name] === undefined) continue;
    if (!/^\d+(\.\d+)?$/.test(values[name])) refuse(`--${name} takes a number`);
    values[name] = Number(values[name]);
  }
  if (values.points !== undefined) {
    // PowerShell hands over 50,50 as "50 50".
    values.points = values.points.split(';').map(point => point.trim().split(/[\s,]+/));
    if (!values.points.every(point => point.length === 2 && point.every(value => /^\d+(\.\d+)?$/.test(value)))) refuse('--points takes x,y;x,y in percent');
    values.points = values.points.map(point => point.map(Number));
  }
  for (const name of ['hex', 'base']) if (values[name] !== undefined) values[name] = '#' + values[name].replace(/^#/, ''); // Without quotes a shell takes # as the start of a comment.
  if (action === 'find' && positionals.length && values.name !== undefined) refuse('Give one name');
  return { values, positionals };
}

/** The plugin operation behind a command that prints what it reads. */
function reading(action, first, options) {
  if (action === 'tree' || action === 'colors') return { op: action, nodeId: first, ...options };
  if (action === 'find') return { op: action, name: first, ...options };
  if (action !== 'get') return { op: action, query: first };
  const { fields, ...rest } = options;
  // PowerShell hands over name,width as "name width".
  return { op: action, nodeId: first, ...(fields !== undefined && { depth: 0, fields: fields.split(/[\s,]+/) }), ...rest };
}

const STUCK = "Figma has not reported back. Ask the person at the computer what the Design Bridge window in Figma shows. While it is only a title bar, or its panel says it is applying changes or keeping the result, the command is still running: wait, then run design-bridge result. Only if the window is gone, or they close it to give up, they run Design Bridge again and click 'Use this document'. The outcome of this command is unknown: read the document before repeating it.";

/** Waits up to `wait` seconds for a document. Sends nothing to Figma while a command is pending. */
async function readStatus(client, wait) {
  const deadline = Date.now() + wait * 1000;
  for (;;) {
    const late = Date.now() >= deadline;
    // With --wait the bridge itself may still be starting.
    const { data } = await client.status().catch(error => { if (late || !error.offline) throw error; return { data: {} }; });
    if (data.connected && !data.pending) {
      const target = targetOf(data.client.clientId);
      const { status, data: answer } = await client.command({ op: 'context' }, target);
      if (answer.ok) return { connected: true, target, ...answer.data };
      // 409 and 503: the connection changed or got busy between the two requests, so look again.
      if (status !== 409 && status !== 503) throw new Error(answer.error);
    } else if (data.connected || late) {
      if (!data.pending) return { connected: false };
      return { connected: data.connected, document: data.client.document, pending: data.pending, note: data.connected ? undefined : STUCK };
    }
    await sleep(200);
  }
}

/** Links skill/ into the agent's folder for skills. Whatever is at that path already stays. */
async function installSkill({ claude, codex }, home) {
  if (!claude === !codex) throw new Error('Choose one: design-bridge install-skill --claude, or --codex');
  const skill = fileURLToPath(new URL('./skill', import.meta.url)), path = join(home, claude ? '.claude' : '.codex', 'skills', 'design-bridge');
  await mkdir(dirname(path), { recursive: true });
  try { await symlink(skill, path, 'junction'); } // The type counts only on Windows, where a junction needs no administrator.
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (await realpath(path).catch(() => null) === await realpath(skill)) return 'Already linked: ' + path;
    const found = await lstat(path);
    throw new Error(`${path} is already there: ${found.isSymbolicLink() ? 'a link to ' + await readlink(path) : found.isDirectory() ? 'a folder' : 'a file'}. Nothing was changed. Move it away, then run this command again.`);
  }
  return `Linked ${path} to ${skill}. Start a new conversation with your agent to use it.`;
}

async function dispatch(action, args, { dir, port, home, log, report, stdin }) {
  if (action !== 'help' && !Object.hasOwn(COMMANDS, action)) throw new Error('Unknown command. Run design-bridge help');
  const { values: { target, pretty, wait, out, ...options }, positionals: [first, second] } = parse(action, args);
  const print = value => log(JSON.stringify(value, null, pretty ? 2 : 0));
  const client = createClient({ dir, port });
  /** The plugin's answer. The request ID is dropped: an answer that is still missing names it in its error. */
  async function send(command, to = target) {
    const { data: { id, ...answer } } = await client.command(command, to);
    // Without `ok` the bridge refused the command and nothing ran.
    if (answer.ok === undefined) throw new Error([answer.code, answer.error].filter(Boolean).join(': '));
    return answer;
  }
  async function read(command, to) {
    const { ok, error, data } = await send(command, to);
    if (!ok) throw new Error(error);
    return data;
  }
  switch (action) {
    case 'help': log(HELP); return 0;
    case 'start': await start({ dir, port, log }); return 0;
    case 'rotate':
      await client.rotate().catch(error => { if (!error.offline) throw error; return rotateOffline({ dir, port }); });
      log('The key was changed. Run the Design Bridge plugin in Figma again.');
      return 0;
    case 'install-skill': log(await installSkill(options, home)); return 0;
    case 'status': {
      const status = await readStatus(client, wait || 0);
      print(status);
      return wait !== undefined && !status.connected ? 1 : 0;
    }
    case 'result': {
      const { status, data: { id, result, ...rest } } = await client.result(first);
      if (status >= 400) throw new Error(rest.error + '. Read the document to see what changed.');
      print(result || rest);
      return result && !result.ok ? 1 : 0;
    }
    case 'document': {
      const { data } = await client.status();
      if (!data.client) throw new Error('Open Design Bridge in Figma and connect first');
      const current = targetOf(data.client.clientId);
      print({ target: current, ...await read({ op: 'document' }, current) });
      return 0;
    }
    case 'run': {
      const source = first === '-' ? await text(stdin) : await readFile(resolve(first), 'utf8');
      let command;
      try { command = JSON.parse(source.replace(/^\uFEFF/, '')); }
      catch (error) { throw new Error(`${first === '-' ? 'stdin' : first} is not valid JSON; nothing was sent. ${error.message}`); }
      command = await inlineFiles(command, first === '-' ? '.' : dirname(resolve(first)));
      const answer = await send(command);
      if (out === undefined) print(answer);
      else {
        try { await save(out, JSON.stringify(answer) + '\n'); }
        catch (error) { print(answer); throw new Error(`The answer above was not saved: ${error.message}. Do not resend the command.`); }
        const { data, completed, ...summary } = answer;
        print({ ...summary, out });
      }
      return answer.ok ? 0 : 1;
    }
    case 'export': case 'preview': {
      const format = FORMATS[extname(second).toLowerCase()], preview = action === 'preview';
      if (preview ? format !== 'PNG' : !format) throw new Error(`${second}: ${action} needs a file name that ends in ${preview ? '.png' : '.png, .jpg, .svg or .pdf'}`);
      const { data } = await read({ op: 'export', nodeId: first, format, ...(preview ? { max: 1568 } : options) });
      log(await save(second, Buffer.from(data, 'base64')));
      return 0;
    }
    case 'palette': {
      const command = { op: action, ...(first !== undefined && (NODE_ID.test(first) ? { nodeId: first } : { file: first })), ...options };
      print(await read(await inlineFiles(command, '.')));
      return 0;
    }
    case 'image': {
      const { data } = await read({ op: 'image.get', nodeId: first }), bytes = Buffer.from(data, 'base64');
      // The type is known only now, and a JPEG called .png misleads the next program.
      const type = imageType(bytes), ending = '.' + (type || 'bin'), named = extname(second).toLowerCase().replace('jpeg', 'jpg') === ending;
      const saved = await save(named ? second : second + ending, bytes);
      log(saved);
      if (!type) report(saved + ' is not a PNG, JPEG or GIF; it holds the bytes as Figma gave them');
      return 0;
    }
    case 'handoff': {
      const design = await read({ op: 'handoff', nodeId: first, maxNodes: options['max-nodes'] }), picture = { op: 'export', nodeId: first, format: 'PNG' };
      let preview = await send(picture);
      if (!preview.ok) {
        if (!/bytes of images, over the limit/.test(preview.error)) throw new Error(preview.error);
        design.warnings.push('preview.png is reduced to at most 1568 px on its longer side. At full size: ' + preview.error.split('. ')[0]);
        preview = { data: await read({ ...picture, max: 1568 }) };
      }
      const assets = options.assets && {};
      if (assets) for (const [hash, place] of imagesOf(design)) {
        const answer = place ? await send({ op: 'image.get', ...place }) : { error: 'only a stroke or a part of a text has it' };
        if (answer.ok && answer.data.hash !== hash) answer.error = 'the design changed during the export';
        if (answer.error) { design.warnings.push(`Image ${hash} is not in assets: ${answer.error}`); continue; }
        const bytes = Buffer.from(answer.data.data, 'base64');
        assets[`${hash}.${imageType(bytes) || 'bin'}`] = bytes;
      }
      print(await writeHandoff(design, Buffer.from(preview.data.data, 'base64'), second, assets));
      return 0;
    }
    default: {
      const data = await read(reading(action, first, options));
      if (action === 'tree') log(data.tree); else print(data);
      return 0;
    }
  }
}

/** Gives back the path to print: a relative one as it came, which is shorter. */
async function save(path, content) {
  const destination = resolve(path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
  return isAbsolute(path) ? destination : path;
}

/** Resolves to the exit code. */
export async function main([action = 'help', ...args], { dir = fileURLToPath(new URL('./.bridge/', import.meta.url)), port, home = homedir(), stdin = process.stdin, log = console.log, error: report = console.error } = {}) {
  try { return await dispatch(action, args, { dir, port, home, log, report, stdin }); }
  catch (error) {
    report((error.code === 'ENOENT' ? 'File not found: ' + error.path : error.message).replace(/\s*[\r\n]\s*/g, ' '));
    return 1;
  }
}

// `npm link` starts this file through a link, so compare real paths.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
