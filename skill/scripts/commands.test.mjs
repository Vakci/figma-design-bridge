import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { create, frame, text, paint, instance, update, writeBatch } from './commands.mjs';

// One offline check: native command output, literal text, bindings and no overwrite.
const directory = mkdtempSync(join(tmpdir(), 'design-bridge-check-'));
const destination = join(directory, 'commands.json');
try {
  const fills = paint('#17211B', 'VariableID:1:2');
  const commands = [
    create(frame('card', { width: 320, itemSpacing: 12 }, [
      text('title', '$literal — Čuvaj "tekst"\nDrugi red', {
        width: 320, textStyleId: 'S:example,', fills
      })
    ])),
    instance('1:3', 'action', '$card', { 'Label#1:4': 'Nastavi' }),
    update('$card', { paddingTop: 24 })
  ];
  assert.equal(writeBatch(destination, commands), destination);
  const saved = JSON.parse(readFileSync(destination, 'utf8'));
  assert.deepEqual(saved, { op: 'batch', commands });
  assert.equal(saved.commands[0].children[0].props.fills[0].boundVariables.color.id, 'VariableID:1:2');
  assert.equal(saved.commands[0].props.primaryAxisSizingMode, 'AUTO');
  const row = frame('row', { width: 320, layoutMode: 'HORIZONTAL' });
  assert.equal(row.props.primaryAxisSizingMode, 'FIXED');
  assert.equal(row.props.counterAxisSizingMode, 'AUTO');
  assert.equal(frame('fixed', { height: 52, primaryAxisSizingMode: 'FIXED' }).props.height, 52);
  assert.equal(paint('#ffffff80')[0].color, '#ffffff80');
  assert.throws(() => paint('#fff'), /RRGGBB/);
  assert.throws(() => paint('#ffffff', '$newVariable'), /real variable ID/);
  assert.throws(() => writeBatch(destination, commands), { code: 'EEXIST' });
  assert.deepEqual(JSON.parse(readFileSync(destination, 'utf8')), saved, 'Existing batch is preserved');
  assert.throws(() => writeBatch(destination, []), /1–200/);
  assert.throws(() => writeBatch(destination, Array(201).fill({ op: 'document' })), /1–200/);
  assert.throws(() => writeBatch(destination, [{ op: 'batch', commands }]), /nested batch/);
  console.log('Design Bridge preparation helpers: passed (offline; no Figma commands sent).');
} finally {
  unlinkSync(destination);
  rmdirSync(directory);
}
