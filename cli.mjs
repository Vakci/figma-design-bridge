#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { rotateOffline, start } from './bridge.mjs';
import { createClient, targetOf } from './client.mjs';
import { writeHandoff } from './handoff.mjs';

// Usage and description of each command. The help, the parser and the usage errors all read the usage.
const COMMANDS = {
  start: ['', 'run the bridge; keep it running'],
  rotate: ['', 'replace the connection key'],
  status: ['[--wait s]', 'connected document, target, page, selection; --wait waits for the plugin (60 s)'],
  document: ['', 'target, pages and root nodes'],
  result: ['<request-id>', 'answer of an earlier run'],
  tree: ['[id] [--depth n]', 'outline of a node or the current page, depth 3'],
  find: ['[name] [--type T] [--text s] [--component id] [--in id] [--limit n]', 'nodes by part of the name (also --name) or text, on the current page or in a node'],
  get: ['<id> [--depth n] [--fields a,b] [--raw]', 'properties, depth 2; with --fields only those, depth 0'],
  selection: ['', 'the selected nodes'],
  styles: ['[name]', 'local styles'],
  variables: ['[name]', 'local variables'],
  fonts: ['<name>', 'font families'],
  run: ['<file|-> [--out file]', 'send a JSON command or batch; - is stdin; --out saves the answer and prints a summary'],
  export: ['<id> <file.png|file.svg>', 'save an image'],
  handoff: ['<id> <new-directory>', 'save a design package for code']
};
const NO_TARGET = ['help', 'start', 'rotate', 'status', 'document', 'result'], NOT_JSON = ['help', 'start', 'rotate', 'tree', 'export'];
const HELP = `design-bridge <command>: works on the document open in Figma, where the Design Bridge plugin must run.
From tree on, every command needs --target <target from status>. Output is compact JSON, tree is text; --pretty indents JSON.

${Object.entries(COMMANDS).map(([name, [usage, about]]) => `${name}${usage && ' ' + usage}: ${about}`).join('\n')}

Quote an ID that contains ";".`;
const NEEDS_TARGET = 'Run design-bridge status and pass its target with --target';

/** Positional arguments and options of a command. Throws for anything its usage does not name. */
function parse(action, args) {
  const usage = action === 'help' ? '' : COMMANDS[action][0], options = {}, places = usage.match(/<[^>]+>|\[[a-z]+\]/g) || [];
  const refuse = message => { throw new Error(`${message}. Usage: ${['design-bridge', action, usage].filter(Boolean).join(' ')}`); };
  for (const [, name, value] of usage.matchAll(/--([a-z]+)( [^\]]+)?\]/g)) options[name] = { type: value ? 'string' : 'boolean' };
  if (action === 'find') options.name = { type: 'string' };
  if (!NOT_JSON.includes(action)) options.pretty = { type: 'boolean' };
  if (!NO_TARGET.includes(action)) options.target = { type: 'string' };
  if (args.at(-1) === '--wait') args = [...args, '60'];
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
  for (const name of ['wait', 'depth', 'limit']) {
    if (values[name] === undefined) continue;
    if (!/^\d+(\.\d+)?$/.test(values[name])) refuse(`--${name} takes a number`);
    values[name] = Number(values[name]);
  }
  if (action === 'find' && positionals.length && values.name !== undefined) refuse('Give one name');
  return { values, positionals };
}

/** The plugin operation behind a command that prints what it reads. */
function reading(action, first, options) {
  if (action === 'tree') return { op: action, nodeId: first, ...options };
  if (action === 'find') return { op: action, name: first, ...options };
  if (action !== 'get') return { op: action, query: first };
  const { fields, ...rest } = options;
  // PowerShell hands over name,width as "name width".
  return { op: action, nodeId: first, ...(fields !== undefined && { depth: 0, fields: fields.split(/[\s,]+/) }), ...rest };
}

const STUCK = "Figma has not reported back. Ask the person at the computer: if the plugin panel still says it is waiting for Figma, let it finish and then run design-bridge result; otherwise open Design Bridge in Figma and click 'Use this document'. The outcome of this command is unknown: read the document before repeating it.";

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

async function dispatch(action, args, { dir, port, log, stdin }) {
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
    case 'export': {
      const { bytes } = await read({ op: 'export', nodeId: first, format: /\.svg$/i.test(second) ? 'SVG' : 'PNG' });
      log(await save(second, Buffer.from(bytes)));
      return 0;
    }
    case 'handoff': {
      const design = await read({ op: 'handoff', nodeId: first }), { bytes } = await read({ op: 'export', nodeId: first, format: 'PNG' });
      print(await writeHandoff(design, Buffer.from(bytes), second));
      return 0;
    }
    default: {
      const data = await read(reading(action, first, options));
      if (action === 'tree') log(data.tree); else print(data);
      return 0;
    }
  }
}

async function save(path, content) {
  const destination = resolve(path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
  return destination;
}

/** Resolves to the exit code. */
export async function main([action = 'help', ...args], { dir = fileURLToPath(new URL('./.bridge/', import.meta.url)), port, stdin = process.stdin, log = console.log, error: report = console.error } = {}) {
  try { return await dispatch(action, args, { dir, port, log, stdin }); }
  catch (error) {
    report((error.code === 'ENOENT' ? 'File not found: ' + error.path : error.message).replace(/\s*[\r\n]\s*/g, ' '));
    return 1;
  }
}

// `npm link` starts this file through a link, so compare real paths.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
