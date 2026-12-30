import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frame, text } from './commands.mjs';

test('frame hugs its height in both directions, and given props win', () => {
  assert.deepEqual(frame('card', { width: 320 }).props, {
    name: 'card', height: 1, fills: [], clipsContent: false, layoutMode: 'VERTICAL', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'FIXED', width: 320
  });
  const row = frame('row', { layoutMode: 'HORIZONTAL' }).props;
  assert.equal(row.primaryAxisSizingMode, 'FIXED'); assert.equal(row.counterAxisSizingMode, 'AUTO');
  const fixed = frame('fixed', { name: 'Hero', height: 52, primaryAxisSizingMode: 'FIXED' }).props;
  assert.equal(fixed.name, 'Hero'); assert.equal(fixed.height, 52); assert.equal(fixed.primaryAxisSizingMode, 'FIXED');
});

test('text keeps its characters literally', () => {
  const characters = '$literal — Čuvaj "tekst"\nDrugi red';
  assert.deepEqual(text('title', characters, { width: 320, fills: ['$ink'] }), { kind: 'TEXT', ref: 'title', props: { name: 'title', textAutoResize: 'HEIGHT', width: 320, fills: ['$ink'], characters } });
});
