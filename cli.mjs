#!/usr/bin/env node
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { writeHandoff } from './handoff.mjs';

const [action = 'help', ...args] = process.argv.slice(2);
if (action === 'help') {
  console.log(`Design Bridge\n  node cli.mjs status\n  node cli.mjs document\n  node cli.mjs selection\n  node cli.mjs run commands.json\n  node cli.mjs result <request-id>\n  node cli.mjs export <node-id> output/preview.png\n  node cli.mjs handoff <node-id> <new-directory>\n\nKeep the Figma plugin connected. See README.md for command examples.`);
} else {
  try {
    const session = JSON.parse(await readFile(new URL('./.bridge/session.json', import.meta.url), 'utf8'));
    let path = '/command', command;
    if (action === 'status') path = '/status';
    else if (action === 'result') { if (!args[0]) throw new Error('Request ID required'); path = '/result/' + encodeURIComponent(args[0]); }
    else if (action === 'run') { if (!args[0]) throw new Error('JSON file required'); command = JSON.parse(await readFile(resolve(args[0]), 'utf8')); }
    else if (action === 'export') { if (!args[0] || !args[1]) throw new Error('Node ID and output path required'); command = { op: 'export', nodeId: args[0], format: /\.svg$/i.test(args[1]) ? 'SVG' : 'PNG' }; }
    else if (action === 'handoff') { if (!args[0] || !args[1]) throw new Error('Node ID and a NEW output directory required'); command = { op: 'handoff', nodeId: args[0] }; }
    else if (['document', 'selection', 'styles', 'variables', 'fonts'].includes(action)) command = { op: action };
    else throw new Error('Unknown command. Run node cli.mjs help');
    const response = await fetch(session.url + path, {
      method: command ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      body: command ? JSON.stringify(command) : undefined,
      signal: AbortSignal.timeout(70000)
    });
    const result = await response.json();
    if (action === 'handoff' && result.ok) {
      const exported = await fetch(session.url + '/command', {
        method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'export', nodeId: args[0], format: 'PNG' }), signal: AbortSignal.timeout(70000)
      });
      const preview = await exported.json();
      if (!exported.ok || !preview.ok) throw new Error(preview.error || 'Preview export failed');
      console.log(JSON.stringify(await writeHandoff(result.data, Buffer.from(preview.data.bytes), args[1]), null, 2));
    } else if (action === 'export' && result.ok) {
      const destination = resolve(args[1]);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, Buffer.from(result.data.bytes));
      console.log(destination);
    } else console.log(JSON.stringify(result, null, 2));
    if (!response.ok || result.ok === false) process.exitCode = 1;
  } catch (error) {
    console.error(error.code === 'ENOENT' ? 'File not found. Start the bridge with npm start and check the command path.' : error.message);
    process.exitCode = 1;
  }
}
