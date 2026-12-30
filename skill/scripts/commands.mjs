import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// Offline command construction only. Send the resulting JSON with the bridge CLI.
export function paint(color, variableId) {
  assert.match(color, /^#[0-9a-f]{6}([0-9a-f]{2})?$/i, 'Use #RRGGBB or #RRGGBBAA');
  const fill = { type: 'SOLID', color };
  if (variableId !== undefined) {
    assert(typeof variableId === 'string' && variableId.startsWith('VariableID:'),
      'Paint aliases need a real variable ID; use variable.bind for $refs');
    fill.boundVariables = { color: { type: 'VARIABLE_ALIAS', id: variableId } };
  }
  return [fill];
}

export function node(kind, ref, props, children = []) {
  return { kind, ref, props: { name: ref, ...props }, ...(children.length ? { children } : {}) };
}

// Fixed width, hug height; explicit props always win, including sizing modes.
export function frame(ref, props = {}, children = []) {
  const horizontal = props.layoutMode === 'HORIZONTAL';
  return node('FRAME', ref, {
    height: 1, fills: [], clipsContent: false, layoutMode: 'VERTICAL',
    primaryAxisSizingMode: horizontal ? 'FIXED' : 'AUTO',
    counterAxisSizingMode: horizontal ? 'AUTO' : 'FIXED',
    ...props
  }, children);
}

export function text(ref, characters, props) {
  return node('TEXT', ref, { textAutoResize: 'HEIGHT', ...props, characters });
}

export function create(spec, parentId) {
  return { op: 'node.create', ...spec, ...(parentId === undefined ? {} : { parentId }) };
}

export function update(nodeId, props) {
  return { op: 'node.update', nodeId, props };
}

export function instance(componentId, ref, parentId, componentProperties = {}, props = {}) {
  return { op: 'component.instance', componentId, ref, parentId, componentProperties, props };
}

export function writeBatch(destination, commands) {
  assert(Array.isArray(commands) && commands.length > 0 && commands.length <= 200,
    'Supply 1–200 commands; split at dependency boundaries');
  assert(commands.every(c => c && typeof c.op === 'string' && c.op && c.op !== 'batch'),
    'Each entry must be a command, not a nested batch');
  const json = JSON.stringify({ op: 'batch', commands });
  assert(Buffer.byteLength(json) <= 8 * 1024 * 1024, 'Batch exceeds the bridge body limit');
  const path = resolve(destination);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, json + '\n', { encoding: 'utf8', flag: 'wx' });
  return path;
}
