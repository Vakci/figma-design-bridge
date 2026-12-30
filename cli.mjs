#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { rotateOffline, start } from './bridge.mjs';
import { createClient, targetOf } from './client.mjs';
import { writeHandoff } from './handoff.mjs';

const HELP = `Design Bridge
  design-bridge start                      run the bridge; keep it running
  design-bridge status [--wait seconds]    connected document, its target code and the selection
  design-bridge document                   the same target code, with pages and root nodes
  design-bridge rotate                     replace the connection key

These need the target code from status, so a command cannot reach another document:
  design-bridge selection --target <code>
  design-bridge styles | variables | fonts --target <code>
  design-bridge run commands.json --target <code>
  design-bridge export <node-id> output/preview.png --target <code>
  design-bridge handoff <node-id> <new-directory> --target <code>

  design-bridge result <request-id>        outcome of an earlier command

Keep the Figma plugin open. See README.md for command examples.`;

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
    } else if (data.connected || late) return data.pending ? data : { connected: false };
    await sleep(200);
  }
}

async function dispatch(action, args, { dir, port, log }) {
  const option = name => {
    const index = args.indexOf(name);
    return index < 0 ? undefined : args.splice(index, 2)[1] || '';
  };
  const print = value => log(JSON.stringify(value, null, 2));
  const client = createClient({ dir, port });
  if (action === 'help') { log(HELP); return 0; }
  if (action === 'start') { await start({ dir, port, log }); return 0; }
  if (action === 'rotate') {
    await client.rotate().catch(error => { if (!error.offline) throw error; return rotateOffline({ dir, port }); });
    log('The key was changed. Run the Design Bridge plugin in Figma again.');
    return 0;
  }
  if (action === 'status') {
    const given = option('--wait'), wait = given === undefined ? 0 : Number(given || 60);
    if (!(wait >= 0)) throw new Error('--wait takes a number of seconds');
    const status = await readStatus(client, wait);
    print(status);
    return given !== undefined && !status.connected ? 1 : 0;
  }
  if (action === 'result') {
    if (!args[0]) throw new Error('Request ID required');
    const { status, data } = await client.result(args[0]);
    print(data);
    return status < 400 ? 0 : 1;
  }
  const reads = ['selection', 'styles', 'variables', 'fonts'];
  if (!['document', 'run', 'export', 'handoff', ...reads].includes(action)) throw new Error('Unknown command. Run design-bridge help');
  let target = option('--target');
  if (action === 'document') {
    const { data } = await client.status();
    if (!data.client) throw new Error('Open Design Bridge in Figma and connect first');
    target = targetOf(data.client.clientId);
  } else if (!target) throw new Error('Run design-bridge status and pass its target with --target');
  let command = { op: action };
  if (action === 'run') { if (!args[0]) throw new Error('JSON file required'); command = JSON.parse(await readFile(resolve(args[0]), 'utf8')); }
  else if (action === 'export') { if (!args[0] || !args[1]) throw new Error('Node ID and output path required'); command = { op: 'export', nodeId: args[0], format: /\.svg$/i.test(args[1]) ? 'SVG' : 'PNG' }; }
  else if (action === 'handoff') { if (!args[0] || !args[1]) throw new Error('Node ID and a NEW output directory required'); command = { op: 'handoff', nodeId: args[0] }; }
  const { data: result } = await client.command(command, target);
  if (action === 'handoff' && result.ok) {
    const { data: preview } = await client.command({ op: 'export', nodeId: args[0], format: 'PNG' }, target);
    if (!preview.ok) throw new Error(preview.error || 'Preview export failed');
    print(await writeHandoff(result.data, Buffer.from(preview.data.bytes), args[1]));
  } else if (action === 'export' && result.ok) {
    const destination = resolve(args[1]);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, Buffer.from(result.data.bytes));
    log(destination);
  } else print(action === 'document' && result.ok ? { target, ...result } : result);
  return result.ok ? 0 : 1;
}

/** Resolves to the exit code. */
export async function main([action = 'help', ...args], { dir = fileURLToPath(new URL('./.bridge/', import.meta.url)), port, log = console.log, error: report = console.error } = {}) {
  try { return await dispatch(action, args, { dir, port, log }); }
  catch (error) {
    report(error.code === 'ENOENT' ? 'File not found: ' + error.path : error.message);
    return 1;
  }
}

// `npm link` starts this file through a link, so compare real paths.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
