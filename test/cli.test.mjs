// What an agent types and what it reads back: arguments to operations, output without waste, errors that say what to do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../cli.mjs';
import { createFake, loadPlugin } from './fake-figma.mjs';
import { openCli, TARGET } from './open-cli.mjs';

const target = ['--target', TARGET];
/** Answers every command with `data`; the commands arrive in `commands`. */
const echo = (t, data = {}) => openCli(t, () => ({ ok: true, data, refs: {} }));
/** The real plugin on an empty document. */
const live = t => openCli(t, loadPlugin(createFake()).run);
/** Asks again until `check` is satisfied, for at most five seconds. */
async function until(ask, check) {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise(setImmediate)) { const value = await ask(); if (check(value)) return value; }
  assert.fail('Never happened: ' + check);
}
const FRAME = { op: 'node.create', kind: 'FRAME', ref: 'card' };

test('each command builds its operation from its arguments', async t => {
  const { cli, commands } = await echo(t, { tree: '' });
  for (const [args, command] of [
    [['tree'], { op: 'tree' }],
    [['tree', '5:20', '--depth', '1'], { op: 'tree', nodeId: '5:20', depth: 1 }],
    [['get', '5:20'], { op: 'get', nodeId: '5:20' }],
    [['get', '5:20', '--depth', '3', '--fields', 'name,width'], { op: 'get', nodeId: '5:20', depth: 3, fields: ['name', 'width'] }],
    [['get', '5:20', '--fields', 'width'], { op: 'get', nodeId: '5:20', depth: 0, fields: ['width'] }],
    [['get', '--fields', 'name width', '5:20'], { op: 'get', nodeId: '5:20', depth: 0, fields: ['name', 'width'] }], // How PowerShell passes name,width
    [['get', '5:20', '--raw', '--depth=0'], { op: 'get', nodeId: '5:20', depth: 0, raw: true }],
    [['find', '--name', 'btn', '--type', 'INSTANCE', '--in', '5:20'], { op: 'find', name: 'btn', type: 'INSTANCE', in: '5:20' }],
    [['find', 'btn'], { op: 'find', name: 'btn' }],
    [['find', '--text', 'Save', '--component', '1:2', '--limit', '5'], { op: 'find', text: 'Save', component: '1:2', limit: 5 }],
    [['selection'], { op: 'selection' }],
    [['styles'], { op: 'styles' }], [['styles', 'Body'], { op: 'styles', query: 'Body' }],
    [['variables'], { op: 'variables' }], [['variables', 'Color/'], { op: 'variables', query: 'Color/' }],
    [['fonts', 'Inter'], { op: 'fonts', query: 'Inter' }]
  ]) {
    const result = await cli([...args, ...target]);
    assert.equal(result.code, 0, args.join(' ') + ': ' + result.err); assert.equal(result.err, '');
    assert.deepEqual(commands.pop(), command, args.join(' '));
  }
  assert.equal((await cli(['document'])).code, 0); assert.deepEqual(commands.pop(), { op: 'document' });
});

test('unknown flags, extra and missing arguments are errors on one line with the usage, and nothing is sent', async t => {
  const { cli, requests } = await echo(t);
  requests.length = 0;
  for (const [args, message] of [
    [['get', '1:2', '--dept', '1'], /'--dept'.*Usage: design-bridge get <id>/],
    [['tree', '--fields', 'name'], /'--fields'/], [['tree', '--pretty'], /'--pretty'/],
    [['document', ...target], /'--target'.*Usage: design-bridge document\n/], [['result', 'x', ...target], /'--target'/],
    [['tree', '1:2', '1:3'], /Usage: design-bridge tree \[id\]/], [['selection', '1:2'], /Usage/], [['status', 'now'], /Usage/], [['help', 'me'], /Usage/],
    [['get'], /Usage: design-bridge get <id>/], [['fonts'], /Usage: design-bridge fonts <name>/], [['run'], /Usage/], [['result'], /Usage/],
    [['export', '1:2'], /Usage/], [['handoff', '1:2'], /Usage/],
    [['tree', '--depth', 'deep'], /--depth takes a number/], [['get', '1:2', '--depth'], /--depth.*Usage/], [['find', '--text', '-30%'], /--text=/],
    [['find', 'a', '--name', 'b'], /one name/], [['constructor'], /design-bridge help/]
  ]) {
    const free = ['document', 'result', 'status', 'help', 'constructor'].includes(args[0]);
    const { code, out, err } = await cli(free ? args : [...args.slice(0, 1), ...target, ...args.slice(1)]);
    assert.equal(code, 1, args.join(' ')); assert.equal(out, ''); assert.match(err, message, args.join(' ')); assert.match(err, /^[^\n]+\n$/, args.join(' '));
  }
  assert.deepEqual(requests, []);
});

test('reads print only their data, on one line; --pretty indents it', async t => {
  const { cli } = await live(t);
  assert.equal((await cli(['selection', ...target])).out, '[]\n');
  const read = await cli(['get', '0:1', '--fields', 'name', ...target]);
  assert.equal(read.out, '{"id":"0:1","type":"PAGE","name":"Page 1"}\n');
  assert.equal((await cli(['get', '0:1', '--fields', 'name', '--pretty', ...target])).out, JSON.stringify(read.json, null, 2) + '\n');
  const { json } = await cli(['document']);
  assert.equal(json.target, TARGET); assert.equal(json.page.name, 'Page 1');
  assert.match((await cli(['status'])).out, /^\{"connected":true,"target":"ab12cd",.*\}\n$/);
});

test('tree prints plain text', async t => {
  const { cli } = await live(t);
  await cli(['run', '-', ...target], JSON.stringify({ ...FRAME, props: { name: 'Home' } }));
  assert.match((await cli(['tree', ...target])).out, /^0:1 PAGE "Page 1"\n {2}\S+ FRAME "Home" 100×100\n$/);
});

test('a read that fails is one line on stderr', async t => {
  const { cli } = await live(t);
  const { code, out, err } = await cli(['get', '9:9', ...target]);
  assert.deepEqual({ code, out, err }, { code: 1, out: '', err: 'Node not found: 9:9\n' });
  const other = await cli(['tree', '--target', 'ffffff']);
  assert.equal(other.code, 1); assert.equal(other.out, ''); assert.match(other.err, /^TARGET_CHANGED: .*"Doc".*design-bridge status[^\n]*\n$/); assert.ok(!other.err.includes(TARGET));
});

test('run takes a file or stdin and prints the answer without the request id', async t => {
  const { cli, dir, commands } = await live(t), file = join(dir, 'card.json');
  const batch = { op: 'batch', commands: [FRAME, { op: 'node.update', nodeId: '$card', props: { characters: 'x' } }] };
  const { code, json, out } = await cli(['run', '-', ...target], JSON.stringify(FRAME));
  assert.equal(code, 0); assert.equal(out, `{"ok":true,"data":{"id":"${json.refs.card}"},"refs":{"card":"${json.refs.card}"}}\n`);
  writeFileSync(file, '\uFEFF' + JSON.stringify(batch));
  const failed = await cli(['run', file, ...target]);
  assert.equal(failed.code, 1); assert.equal(failed.err, '');
  assert.equal(failed.json.ok, false); assert.equal(failed.json.failedIndex, 1); assert.deepEqual(failed.json.completed, [{ id: failed.json.refs.card }]); assert.ok(!('id' in failed.json));
  assert.deepEqual(commands[1], batch);
});

test('run says which input is not JSON or not there, on one line, and sends nothing', async t => {
  const { cli, dir, commands } = await live(t), file = join(dir, 'bad.json');
  writeFileSync(file, '{\n"op": nope\n}');
  for (const [args, input, message] of [[file, '', /bad\.json is not valid JSON; nothing was sent\./], ['-', '', /^stdin is not valid JSON/], [join(dir, 'none.json'), '', /^File not found: /]]) {
    const { code, out, err } = await cli(['run', args, ...target], input);
    assert.equal(code, 1); assert.equal(out, ''); assert.match(err, message); assert.match(err, /^[^\n]+\n$/);
  }
  assert.deepEqual(commands, []);
});

test('run --out writes the whole answer and prints ok, refs and out', async t => {
  const { cli, dir } = await live(t), out = join(dir, 'answers', 'one.json');
  const short = await cli(['run', '-', '--out', out, ...target], JSON.stringify({ op: 'batch', commands: [FRAME, { op: 'fonts', query: 'Inter' }] }));
  const saved = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(short.code, 0, short.err);
  assert.deepEqual(short.json, { ok: true, refs: saved.refs, out }); assert.equal(saved.data[1].families[0].family, 'Inter');
  // A failure keeps its reason in the summary: the agent should not have to open the file for it.
  const failed = await cli(['run', '-', '--out', out, ...target], JSON.stringify({ op: 'batch', commands: [FRAME, { op: 'page.set', nodeId: '0:0' }] }));
  assert.equal(failed.code, 1); assert.equal(failed.json.failedIndex, 1); assert.match(failed.json.error, /Expected page/); assert.equal(failed.json.out, out); assert.ok(!('completed' in failed.json));
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).completed.length, 1);
  const refused = join(dir, 'refused.json');
  assert.equal((await cli(['run', '-', '--out', refused, '--target', 'ffffff'], JSON.stringify(FRAME))).code, 1); assert.ok(!existsSync(refused));
});

test('an answer that cannot be saved is printed, because the command already ran', async t => {
  const { cli, dir } = await live(t), out = join(dir, 'taken');
  mkdirSync(out);
  const { code, json, err } = await cli(['run', '-', '--out', out, ...target], JSON.stringify(FRAME));
  assert.equal(code, 1); assert.equal(json.ok, true); assert.ok(json.refs.card); assert.match(err, /was not saved.*Do not resend/);
});

test('result prints what run would have printed', async t => {
  let release;
  const { cli } = await openCli(t, () => new Promise(resolve => { release = () => resolve({ ok: true, data: { id: '1:2' }, refs: { card: '1:2' } }); }), { commandTimeout: 60 });
  const lost = await cli(['run', '-', ...target], JSON.stringify(FRAME));
  assert.equal(lost.code, 1); assert.equal(lost.json.outcome, 'unknown');
  const [, id] = lost.json.error.match(/result (\S+)$/);
  const waiting = await cli(['result', id]);
  assert.equal(waiting.code, 0); assert.deepEqual(waiting.json, { pending: true, delivered: true });
  release();
  const found = await until(() => cli(['result', id]), answer => !answer.json.pending);
  assert.equal(found.code, 0); assert.equal(found.out, '{"ok":true,"data":{"id":"1:2"},"refs":{"card":"1:2"}}\n');
  const none = await cli(['result', 'nothing']);
  assert.equal(none.code, 1); assert.equal(none.out, ''); assert.match(none.err, /not found.*Read the document/);
});

for (const [how, cut] of [['stopped', socket => socket.destroy()], ['killed', socket => socket.resetAndDestroy()]]) {
  test(`a bridge that is ${how} while a command runs: the outcome is unknown`, async t => {
    let socket;
    const bridge = await openCli(t, () => { cut(socket); return null; });
    bridge.server.prependListener('request', req => { if (req.url === '/command') socket = req.socket; });
    const { code, out, err } = await bridge.cli(['run', '-', ...target], JSON.stringify(FRAME));
    assert.equal(code, 1); assert.equal(out, ''); assert.match(err, /^The bridge stopped while the command ran, so its outcome is unknown\. Run design-bridge start, then read the document[^\n]*\n$/);
  });
}

test('status names a pending command and, once its plugin is gone, what to ask the person', async t => {
  const { cli, commands } = await openCli(t, () => null, { commandTimeout: 300 });
  const run = cli(['run', '-', ...target], JSON.stringify(FRAME));
  await until(() => commands.length, count => count > 0);
  const busy = await cli(['status']);
  assert.deepEqual(busy.json, { connected: true, document: 'Doc', pending: { id: busy.json.pending.id, delivered: true } });
  await run;
  const stuck = await cli(['status']);
  assert.equal(stuck.code, 0); assert.match(stuck.out, /^[^\n]+\n$/);
  assert.equal(stuck.json.connected, false); assert.deepEqual(stuck.json.pending, busy.json.pending);
  assert.match(stuck.json.note, /person at the computer what the Design Bridge window in Figma shows\. While it is only a title bar, or its panel says it is applying changes or keeping the result, the command is still running: wait.*Only if the window is gone, or they close it to give up, they run Design Bridge again and click 'Use this document'\..*unknown.*before repeating/);
});

// 1480 bytes until palette took --harmony and --base, which are 35 of the 60 more.
test('help names every command, and only those', async t => {
  const { cli } = await echo(t), { out, code } = await cli(['help']);
  assert.equal(code, 0); assert.ok(Buffer.byteLength(out) <= 1540, Buffer.byteLength(out) + ' bytes');
  assert.deepEqual(out.match(/^(?!design-bridge )[a-z-]+(?=[ :])/gm).sort(), ['colors', 'document', 'export', 'find', 'fonts', 'get', 'handoff', 'image', 'install-skill', 'palette', 'preview', 'result', 'rotate', 'run', 'selection', 'start', 'status', 'styles', 'tree', 'variables']);
});

test('install-skill links the skill into the folder of one agent and replaces nothing', async t => {
  const home = mkdtempSync(join(tmpdir(), 'design-bridge-home-')), skill = fileURLToPath(new URL('../skill', import.meta.url));
  const path = join(home, '.claude', 'skills', 'design-bridge'), codex = join(home, '.codex', 'skills', 'design-bridge');
  // The link first and by itself, so that no recursive delete can ever follow it into the real skill/.
  t.after(() => { if (existsSync(path)) unlinkSync(path); rmSync(home, { recursive: true, force: true }); });
  // Always with a home folder of its own: the real one holds the skills of whoever runs this test.
  const install = async (...args) => { const out = [], err = []; return { code: await main(['install-skill', ...args], { home, log: line => out.push(line), error: line => err.push(line) }), out: out.join('\n'), err: err.join('\n') }; };
  for (const args of [[], ['--claude', '--codex']]) { const { code, err } = await install(...args); assert.equal(code, 1); assert.match(err, /--claude, or --codex/); }
  assert.match((await install('--claude', 'x')).err, /Usage: design-bridge install-skill \[--claude \| --codex\]/);
  assert.ok(!existsSync(join(home, '.claude')) && !existsSync(join(home, '.codex')));
  const { code, out, err } = await install('--claude');
  assert.equal(code, 0, err); assert.ok(out.includes(path));
  assert.ok(lstatSync(path).isSymbolicLink()); assert.equal(realpathSync(path), realpathSync(skill)); assert.ok(existsSync(join(path, 'SKILL.md')));
  assert.ok(!existsSync(join(home, '.codex')), 'only the chosen agent');
  const again = await install('--claude');
  assert.equal(again.code, 0); assert.match(again.out, /^Already linked/);
  mkdirSync(codex, { recursive: true }); writeFileSync(join(codex, 'SKILL.md'), 'mine');
  const refused = async kind => { const { code, out, err } = await install('--codex'); assert.equal(code, 1); assert.equal(out, ''); assert.ok(err.startsWith(codex + ' is already there: ' + kind), err); assert.match(err, /Nothing was changed/); };
  await refused('a folder');
  assert.equal(readFileSync(join(codex, 'SKILL.md'), 'utf8'), 'mine'); assert.ok(!lstatSync(codex).isSymbolicLink());
  const other = join(home, 'other'), gone = join(home, 'gone');
  mkdirSync(other); mkdirSync(gone);
  for (const elsewhere of [other, gone]) {
    if (elsewhere === gone) unlinkSync(codex); else rmSync(codex, { recursive: true });
    symlinkSync(elsewhere, codex, 'junction');
    if (elsewhere === gone) rmSync(gone, { recursive: true });
    await refused('a link to ' + elsewhere);
  }
  unlinkSync(codex); writeFileSync(codex, 'mine');
  await refused('a file');
});
