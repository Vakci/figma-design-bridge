import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { tokenFiles, writeHandoff } from '../handoff.mjs';

test('token export preserves aliases, unique identifiers and modes, and escapes CSS strings', () => {
  const source = {
    collections: [{ id: 'c', defaultModeId: 'light', modes: [{ modeId: 'light', name: 'Light' }, { modeId: 'dark', name: 'Dark' }] }],
    variables: [
      { id: 'red', name: 'Brand / Red', variableCollectionId: 'c', resolvedType: 'COLOR', valuesByMode: { light: { r: 1, g: 0, b: 0, a: 0.5 }, dark: { r: 0, g: 0, b: 0 } } },
      { id: 'alias', name: 'Brand-Red', variableCollectionId: 'c', resolvedType: 'COLOR', valuesByMode: { light: { type: 'VARIABLE_ALIAS', id: 'red' }, dark: { type: 'VARIABLE_ALIAS', id: 'red' } } },
      { id: 'size', name: 'Space/24', variableCollectionId: 'c', resolvedType: 'FLOAT', valuesByMode: { light: 24, dark: 32 } },
      { id: 'text', name: 'Text', variableCollectionId: 'c', resolvedType: 'STRING', valuesByMode: { light: '\"; } </style><script>alert(1)</script>\n', dark: 'Zdravo' } }
    ]
  };
  const files = tokenFiles(source);
  assert.equal(files.warnings.length, 0);
  assert.notEqual(files.mapping[0].cssName, files.mapping[1].cssName);
  assert.ok(files.css.includes(`var(${files.mapping[0].cssName})`));
  assert.match(files.css, /rgb\(255 0 0 \/ 0.5\)/);
  assert.match(files.css, /: 24;/);
  assert.match(files.css, /\[data-figma-/);
  assert.ok(!files.css.includes('</style>'));
  assert.match(files.tailwind, /@theme inline/);
  source.variables[0].valuesByMode.light = { type: 'VARIABLE_ALIAS', id: 'alias' };
  assert.ok(tokenFiles(source).warnings.some(w => w.includes('Cyclic')));
});

test('handoff export refuses to overwrite an existing directory', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'design-bridge-test-'));
  t.after(async () => {
    assert.ok(resolve(scratch).startsWith(resolve(tmpdir()) + '\\') || resolve(scratch).startsWith(resolve(tmpdir()) + '/'));
    await rm(scratch, { recursive: true, force: true });
  });
  const destination = join(scratch, 'export');
  const data = { version: 1, capturedAt: '2026-09-14', root: { id: '1:1', name: 'Example' }, components: [], styles: [], variables: { variables: [], collections: [] }, warnings: [] };
  const result = await writeHandoff(data, Buffer.from('png'), destination);
  assert.equal(result.files.length, 6);
  await writeFile(join(destination, 'tokens.css'), 'User edits');
  await assert.rejects(writeHandoff(data, Buffer.from('png'), destination), { code: 'EEXIST' });
  assert.equal(await readFile(join(destination, 'tokens.css'), 'utf8'), 'User edits');
});
