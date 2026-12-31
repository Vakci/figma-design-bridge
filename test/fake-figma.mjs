// Fake `figma` global for running the real plugin/code.js under node:vm.
// Its job is to refuse what Figma refuses under "documentAccess": "dynamic-page". Reading an API member it
// does not model throws; it never answers undefined for something Figma would have answered.
// Not modelled at all: the layout engine (positions and hugged sizes stay as written), and changes to a
// style, variable or main component reaching the nodes that already use it.
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { isUint8Array } from 'node:util/types';

const FONTS = {
  Inter: { Regular: 400, Italic: 400, Medium: 500, 'Semi Bold': 600, Bold: 700 },
  Roboto: { Regular: 400, Medium: 500, Bold: 700 },
  'Roboto Mono': { Regular: 400, Bold: 700 }
};
const EXPORTS = { PNG: [137, 80, 78, 71, 13, 10, 26, 10], JPG: [255, 216, 255, 224], SVG: [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')], PDF: [...Buffer.from('%PDF-1.4')] };
const words = text => text.split(' ');
const CORNERS = words('topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius');
const SIDES = words('strokeTopWeight strokeRightWeight strokeBottomWeight strokeLeftWeight');
const LINKED = { cornerRadius: CORNERS, strokeWeight: SIDES };
const FONT_PROPS = words('fontName fontSize lineHeight letterSpacing textCase textDecoration');
const RANGE = [...FONT_PROPS, 'fills', 'textStyleId', 'fillStyleId', 'hyperlink'];
const STYLED = { fills: 'fillStyleId', strokes: 'strokeStyleId', effects: 'effectStyleId', layoutGrids: 'gridStyleId' };
const REFERENCES = { visible: 'BOOLEAN', characters: 'TEXT', mainComponent: 'INSTANCE_SWAP' };
const BINDABLE = words('height width characters itemSpacing paddingLeft paddingRight paddingTop paddingBottom visible minWidth maxWidth minHeight maxHeight counterAxisSpacing strokeWeight opacity fontSize letterSpacing lineHeight paragraphSpacing paragraphIndent').concat(CORNERS, SIDES);
const FONT_PARTS = { fontFamily: 'STRING', fontStyle: 'STRING', fontWeight: 'FLOAT' }; // bindable, but not properties of a node
const BLEND = words('PASS_THROUGH NORMAL DARKEN MULTIPLY LINEAR_BURN COLOR_BURN LIGHTEN SCREEN LINEAR_DODGE COLOR_DODGE OVERLAY SOFT_LIGHT HARD_LIGHT DIFFERENCE EXCLUSION HUE SATURATION COLOR LUMINOSITY');
const ENUMS = {
  blendMode: BLEND, layoutMode: words('NONE HORIZONTAL VERTICAL GRID'), layoutWrap: words('NO_WRAP WRAP'),
  primaryAxisSizingMode: words('FIXED AUTO'), counterAxisSizingMode: words('FIXED AUTO'),
  primaryAxisAlignItems: words('MIN MAX CENTER SPACE_BETWEEN SPACE_EVENLY SPACE_AROUND'), counterAxisAlignItems: words('MIN MAX CENTER BASELINE'),
  layoutAlign: words('MIN CENTER MAX STRETCH INHERIT'), layoutPositioning: words('AUTO ABSOLUTE'), layoutGrow: [0, 1],
  layoutSizingHorizontal: words('FIXED HUG FILL'), layoutSizingVertical: words('FIXED HUG FILL'),
  strokeAlign: words('CENTER INSIDE OUTSIDE'), maskType: words('ALPHA VECTOR LUMINANCE'),
  textAlignHorizontal: words('LEFT CENTER RIGHT JUSTIFIED'), textAlignVertical: words('TOP CENTER BOTTOM'),
  textAutoResize: words('NONE WIDTH_AND_HEIGHT HEIGHT TRUNCATE'), textTruncation: words('DISABLED ENDING'),
  overflowDirection: words('NONE HORIZONTAL VERTICAL BOTH'), counterAxisAlignContent: words('AUTO SPACE_BETWEEN'),
  textCase: words('ORIGINAL UPPER LOWER TITLE SMALL_CAPS SMALL_CAPS_FORCED'), textDecoration: words('NONE UNDERLINE STRIKETHROUGH')
};
const PAINT_KEYS = { SOLID: ['color', 'boundVariables'], IMAGE: words('scaleMode imageHash imageTransform scalingFactor rotation filters') };
for (const kind of words('LINEAR RADIAL ANGULAR DIAMOND')) PAINT_KEYS['GRADIENT_' + kind] = ['gradientTransform', 'gradientStops'];
const EFFECT_KEYS = { DROP_SHADOW: words('color offset radius visible blendMode'), LAYER_BLUR: ['radius', 'visible'] };
const PATHS = { M: 2, L: 2, Q: 4, C: 6, Z: 0 }; // The commands of vectorPaths, and how many numbers follow each.
const PLATFORMS = words('WEB ANDROID iOS');
EFFECT_KEYS.INNER_SHADOW = EFFECT_KEYS.DROP_SHADOW; EFFECT_KEYS.BACKGROUND_BLUR = EFFECT_KEYS.LAYER_BLUR;

// Which property exists on which node type follows plugin-api.d.ts of @figma/plugin-typings 1.143.0. The values of a new node are
// those of fixtures/fresh-nodes-raw.json, captured live; GROUP, BOOLEAN_OPERATION, COMPONENT_SET, POLYGON, STAR and the styles are not in it, nor are
// the properties that the plugin reads since 0.3 (cornerSmoothing, strokeMiterLimit, arcData, overflowDirection, counterAxisAlignContent, exportSettings).
const solid = (gray, more) => [{ type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: gray, g: gray, b: gray }, boundVariables: {}, ...more }];
const all = (keys, value) => Object.fromEntries(keys.map(key => [key, value]));
const SCENE = { name: '', x: 0, y: 0, width: 100, height: 100, visible: true, locked: false, componentPropertyReferences: null, exportSettings: [], boundVariables: {}, resolvedVariableModes: {} };
const LAYER = { ...SCENE, ...all(words('minWidth maxWidth minHeight maxHeight'), null), rotation: 0, opacity: 1, blendMode: 'PASS_THROUGH', effects: [], layoutAlign: 'INHERIT', layoutGrow: 0, layoutPositioning: 'AUTO', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED', effectStyleId: '', isMask: false, maskType: 'ALPHA', constrainProportions: false };
const GEOMETRY = { fills: [], strokes: [], strokeWeight: 1, strokeAlign: 'INSIDE', strokeJoin: 'MITER', dashPattern: [], fillStyleId: '', strokeStyleId: '' };
const CORNER = { cornerRadius: 0, cornerSmoothing: 0 };
const BOX = { ...CORNER, ...all(CORNERS, 0) };
const PINNED = { constraints: { horizontal: 'MIN', vertical: 'MIN' } };
const SHAPE = { ...LAYER, ...GEOMETRY, strokeCap: 'NONE', strokeMiterLimit: 4 };
const AUTO_LAYOUT = {
  ...SHAPE, ...PINNED, ...BOX, ...all(SIDES, 1), fills: solid(1), clipsContent: true, layoutMode: 'NONE', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'FIXED', primaryAxisAlignItems: 'MIN', counterAxisAlignItems: 'MIN',
  ...all(words('paddingTop paddingRight paddingBottom paddingLeft itemSpacing'), 0), counterAxisSpacing: 0, counterAxisAlignContent: 'AUTO', layoutWrap: 'NO_WRAP', layoutGrids: [], gridStyleId: '', strokesIncludedInLayout: false, itemReverseZIndex: false
};
const FRAME = { ...AUTO_LAYOUT, overflowDirection: 'NONE' };
const FONT = { fontName: { family: 'Inter', style: 'Regular', variationSettings: { slnt: 0, wght: 400 } }, fontSize: 12, lineHeight: { unit: 'AUTO' }, letterSpacing: { unit: 'PERCENT', value: 0 }, paragraphSpacing: 0, paragraphIndent: 0, textCase: 'ORIGINAL', textDecoration: 'NONE' };
const TEXT = { ...FONT, characters: '', textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT', textStyleId: '', textTruncation: 'DISABLED', maxLines: null, hyperlink: null };
const ROUNDED = { ...CORNER, cornerRadius: 2, ...all(CORNERS, 2) };
const GRAY = solid(Math.fround(217 / 255));
const STYLE = { name: '', description: '' };
const styleSetters = words('setFillStyleIdAsync setStrokeStyleIdAsync');
const CONTAINER = words('children appendChild insertChild findAll');
const NODE = words('id removed type parent remove clone exportAsync getPluginData setPluginData');
const SCENE_MEMBERS = [...NODE, ...words('absoluteBoundingBox resize resizeWithoutConstraints getCSSAsync setBoundVariable')];
const LAYER_MEMBERS = [...SCENE_MEMBERS, 'absoluteRenderBounds', 'setEffectStyleIdAsync']; // A section has no render bounds.
const SHAPE_MEMBERS = [...LAYER_MEMBERS, ...styleSetters];
const FRAME_MEMBERS = [...SHAPE_MEMBERS, ...CONTAINER, 'setGridStyleIdAsync'];
const COMPONENT_MEMBERS = [...FRAME_MEMBERS, ...words('componentPropertyDefinitions addComponentProperty editComponentProperty deleteComponentProperty')];
const TEXT_MEMBERS = [...SHAPE_MEMBERS, ...words('autoRename setTextStyleIdAsync getStyledTextSegments getRangeAllFontNames'), ...RANGE.map(key => 'setRange' + key[0].toUpperCase() + key.slice(1) + (key.endsWith('Id') ? 'Async' : ''))];
const kind = (family, props, members) => ({ family, props, members: new Set(members) });
const KINDS = {
  DOCUMENT: kind('node', { name: 'Untitled' }, [...NODE.filter(key => !['clone', 'exportAsync'].includes(key)), ...CONTAINER]),
  PAGE: kind('node', { name: 'Page', exportSettings: [] }, [...NODE, ...CONTAINER, 'loadAsync', 'selection']),
  SECTION: kind('node', { ...SCENE, ...GEOMETRY, ...ROUNDED, name: 'Section', width: 496, height: 496, fills: solid(Math.fround(68 / 255)), strokes: solid(1, { opacity: Math.fround(0.1) }) }, [...SCENE_MEMBERS, ...styleSetters, ...CONTAINER]),
  GROUP: kind('node', { ...LAYER, name: 'Group' }, [...LAYER_MEMBERS, ...CONTAINER]),
  BOOLEAN_OPERATION: kind('node', { ...SHAPE, ...CORNER, name: 'Union', fills: GRAY }, [...SHAPE_MEMBERS, ...CONTAINER]),
  RECTANGLE: kind('node', { ...SHAPE, ...PINNED, ...BOX, ...all(SIDES, 1), name: 'Rectangle', fills: GRAY }, SHAPE_MEMBERS),
  ELLIPSE: kind('node', { ...SHAPE, ...PINNED, ...CORNER, name: 'Ellipse', fills: GRAY, arcData: { startingAngle: 0, endingAngle: Math.fround(2 * Math.PI), innerRadius: 0 } }, SHAPE_MEMBERS),
  POLYGON: kind('node', { ...SHAPE, ...PINNED, ...CORNER, name: 'Polygon', fills: GRAY, pointCount: 3 }, SHAPE_MEMBERS),
  STAR: kind('node', { ...SHAPE, ...PINNED, ...CORNER, name: 'Star', fills: GRAY, pointCount: 5, innerRadius: Math.fround(0.381966) }, SHAPE_MEMBERS),
  VECTOR: kind('node', { ...SHAPE, ...PINNED, ...CORNER, name: 'Vector', strokes: solid(0), strokeAlign: 'CENTER', vectorPaths: [] }, SHAPE_MEMBERS),
  LINE: kind('node', { ...SHAPE, ...PINNED, name: 'Line', height: 0, strokes: solid(0), strokeAlign: 'CENTER' }, SHAPE_MEMBERS),
  TEXT: kind('node', { ...SHAPE, ...PINNED, ...TEXT, name: 'Text', width: 0, height: 15, fills: solid(0), strokeAlign: 'OUTSIDE' }, TEXT_MEMBERS),
  FRAME: kind('node', { ...FRAME, name: 'Frame' }, FRAME_MEMBERS),
  COMPONENT: kind('node', { ...FRAME, name: 'Component', description: '', fills: solid(1, { visible: false }), clipsContent: false, componentPropertyReferences: {} }, [...COMPONENT_MEMBERS, 'variantProperties', 'createInstance']),
  COMPONENT_SET: kind('node', { ...AUTO_LAYOUT, name: 'Component set', description: '', fills: [] }, [...COMPONENT_MEMBERS, 'defaultVariant']),
  INSTANCE: kind('node', { ...FRAME, name: 'Instance', isExposedInstance: false, componentProperties: {}, variantProperties: null }, [...FRAME_MEMBERS, ...words('mainComponent getMainComponentAsync setProperties swapComponent detachInstance')]),
  PAINT_STYLE: kind('style', { ...STYLE, paints: [] }, words('id type remove')),
  TEXT_STYLE: kind('style', { ...STYLE, ...FONT, boundVariables: {} }, words('id type remove setBoundVariable')),
  EFFECT_STYLE: kind('style', { ...STYLE, effects: [] }, words('id type remove')),
  GRID_STYLE: kind('style', { ...STYLE, layoutGrids: [] }, words('id type remove')),
  VARIABLE: kind('variable', { name: '', resolvedType: '', variableCollectionId: '', valuesByMode: {}, scopes: ['ALL_SCOPES'], description: '', codeSyntax: {} }, words('id remove setValueForMode setVariableCodeSyntax removeVariableCodeSyntax')),
  COLLECTION: kind('collection', { name: '', modes: [], defaultModeId: '' }, words('id variableIds remove renameMode addMode'))
};
const KNOWN = {};
for (const { family, props, members } of Object.values(KINDS)) KNOWN[family] = new Set([...(KNOWN[family] || []), ...Object.keys(props), ...members]);
const READONLY = new Set(words('width height boundVariables resolvedVariableModes componentProperties variantProperties resolvedType variableCollectionId valuesByMode codeSyntax modes defaultModeId textStyleId').concat(Object.values(STYLED)));
const NULLABLE_NUMBERS = words('minWidth maxWidth minHeight maxHeight maxLines counterAxisSpacing');

const fail = message => { throw new Error(message); };
// Values cross the plugin boundary by copy, as in Figma: editing node.fills[0] in place changes nothing.
const copy = value => Array.isArray(value) ? value.map(copy) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) : value;
const same = (a, b) => typeof a === 'symbol' ? a === b : JSON.stringify(a) === JSON.stringify(b);
const bare = id => id.replace(/^I/, '');
function guard(members, label) {
  return new Proxy(members, { get(target, key) { return typeof key === 'symbol' || key === 'then' || key in target ? target[key] : fail(`fake-figma: ${label}.${key} is not modelled`); } });
}

function build({ dynamicPage = true, undo = 'works', modes: modeLimit = 1 } = {}) {
  const mixed = Symbol('figma.mixed');
  const messages = [], answers = new Map(), handlers = new Map(), handles = new Map();
  const loadedFonts = new Set(), loadedPages = new Set(['0:1']), images = new Map(), storage = new Map();
  let items = new Map(), history = [], redo = [], current = '0:1', sequence = 0, win = null, left = 0; // win: the plugin's window, placed in canvas units. left: pixels of Figma's window left of the canvas area

  // --- document store: plain states by id; handles are proxies that look the state up on every access ---
  const nextId = (prefix = '1:', suffix = '') => { let id; do id = prefix + ++sequence + suffix; while (items.has(id)); return id; };
  const live = id => items.get(id) || fail(`The node with id "${id}" does not exist`);
  const byKind = name => [...items.values()].filter(state => state.kind === name);
  function add(name, props = {}, id = nextId(), extra = {}) {
    const state = { id, kind: name, parent: null, props: { ...copy(KINDS[name].props), ...copy(props) }, ...extra };
    if (KINDS[name].members.has('children')) state.children = [];
    if (name === 'PAGE') state.selection = [];
    if (name === 'TEXT') state.autoRename = true; // Not a prop, because this fake cannot write it.
    items.set(id, state);
    return state;
  }
  function stateOf(value, ...kinds) {
    if (!value || typeof value !== 'object' || !handles.has(value.id) || handles.get(value.id) !== value) fail('Expected a live Figma object, received ' + (value === null ? 'null' : typeof value));
    const state = live(value.id);
    if (kinds.length && !kinds.includes(state.kind)) fail(`Expected ${kinds.join(' or ')}, received ${state.kind}`);
    return state;
  }
  function handle(id) {
    if (!handles.has(id)) handles.set(id, new Proxy({}, {
      // Object.defineProperty on a handle lands on the proxy target and wins, so a test can spy or break one member.
      get(target, key) {
        if (typeof key === 'symbol' || key === 'then' || Object.hasOwn(target, key)) return target[key];
        if (key === 'id') return id;
        if (key === 'removed') return !items.has(id);
        const state = live(id), { family, members } = KINDS[state.kind];
        if (members.has(key)) {
          if (getters[key]) return getters[key](state);
          if (methods[key]) return (...args) => methods[key](live(id), ...args);
        } else if (key in state.props) return copy(state.props[key]);
        return KNOWN[family].has(key) ? undefined : fail(`fake-figma: ${state.kind}.${key} is not modelled`);
      },
      has(target, key) {
        if (typeof key === 'symbol' || Object.hasOwn(target, key)) return key in target;
        const state = live(id), { family, members } = KINDS[state.kind];
        return members.has(key) || key in state.props || (KNOWN[family].has(key) ? false : fail(`fake-figma: ${state.kind}.${key} is not modelled`));
      },
      set(target, key, value) {
        const state = live(id);
        if (key === 'selection' && state.kind === 'PAGE') { select(state, value); return true; }
        if (KINDS[state.kind].members.has(key) || READONLY.has(key)) fail(`in set_${String(key)}: the property is read-only${key.endsWith('StyleId') ? ', use the async setter' : ''}`);
        if (!(key in state.props)) fail(`Cannot add property ${String(key)}, object is not extensible`);
        write(state, key, value);
        return true;
      },
      ownKeys() { return fail('fake-figma: a node cannot be enumerated or deep-compared; compare ids or snapshots'); }
    }));
    return handles.get(id);
  }

  // --- tree ---
  function ancestor(state, test) { for (let up = state.parent; up; up = live(up).parent) if (test(live(up))) return live(up); return null; }
  const inInstance = state => ancestor(state, up => up.kind === 'INSTANCE');
  const descendants = state => (state.children || []).flatMap(id => [live(id), ...descendants(live(id))]);
  function open(state, action) {
    if (state.kind === 'DOCUMENT' && action !== 'children') fail(`fake-figma: DOCUMENT.${action} is not modelled`);
    if (dynamicPage && state.kind === 'PAGE' && !loadedPages.has(state.id)) fail(`in ${action}: Cannot access ${action} on a page that has not been explicitly loaded. Call page.loadAsync() first.`);
    return state;
  }
  function detach(state) {
    if (!state.parent) return;
    const parent = live(state.parent);
    parent.children.splice(parent.children.indexOf(state.id), 1);
    state.parent = null;
    // Figma has no empty groups, boolean operations or component sets.
    if (!parent.children.length && (isGroup(parent) || parent.kind === 'COMPONENT_SET')) drop(parent);
  }
  function drop(state) { detach(state); for (const child of descendants(state)) items.delete(child.id); items.delete(state.id); }
  function place(state, parent, index = parent.children.length) { parent.children.splice(index, 0, state.id); state.parent = parent.id; moved(); return state; }
  function adopt(parent, child, index = parent.children.length) {
    const refuse = reason => fail(`in appendChild: Cannot move node. ${reason}`);
    if (['DOCUMENT', 'PAGE'].includes(child.kind)) refuse('A page or document cannot be moved into a node');
    if (parent.kind === 'INSTANCE' || inInstance(parent)) refuse('New parent is an instance or is inside of an instance');
    if (inInstance(child)) refuse('The node is inside of an instance');
    if (parent === child || ancestor(parent, up => up === child)) refuse('New parent is the node itself or its descendant');
    if (child.kind === 'SECTION' && !['PAGE', 'SECTION'].includes(parent.kind)) refuse('A SECTION can only be in a PAGE or a SECTION');
    if (parent.kind === 'COMPONENT_SET' && child.kind !== 'COMPONENT') refuse('A COMPONENT_SET can only contain COMPONENT nodes');
    const component = parent.kind === 'COMPONENT' ? parent : ancestor(parent, up => up.kind === 'COMPONENT');
    for (const moving of component ? [child, ...descendants(child)] : []) {
      if (['COMPONENT', 'COMPONENT_SET'].includes(moving.kind)) refuse('A COMPONENT node cannot be within a COMPONENT node');
      if (moving.main === component.id) refuse('A component cannot contain an instance of itself');
    }
    if (!Number.isInteger(index) || index < 0 || index > parent.children.length) fail('in insertChild: index out of range');
    detach(child);
    return place(child, parent, index);
  }
  function duplicate(state, parent, rename) {
    const twin = { ...copy(state), id: rename(state.id), parent: null };
    if (state.children) twin.children = [];
    items.set(twin.id, twin);
    place(twin, parent);
    for (const child of state.children || []) duplicate(live(child), twin, rename);
    return twin;
  }
  function select(page, nodes) {
    if (!Array.isArray(nodes)) fail('in set_selection: Expected an array');
    page.selection = [...new Set(nodes.map(item => {
      const state = stateOf(item);
      if (!ancestor(state, up => up === page)) fail('in set_selection: The selection of a page can only include nodes in that page');
      return state.id;
    }))];
    emit('selectionchange');
  }
  const emit = event => queueMicrotask(() => (handlers.get(event) || []).forEach(handler => handler()));

  // --- geometry: no layout engine ---
  function moved() { for (const state of items.values()) delete state.box; }
  // Children of a group are positioned relative to the frame around the group, so they move with it.
  const isGroup = state => ['GROUP', 'BOOLEAN_OPERATION'].includes(state.kind);
  const frameOf = state => ancestor(state, up => !isGroup(up));
  function shift(state, x, y) {
    state.props.x += x; state.props.y += y;
    if (isGroup(state)) for (const child of state.children) shift(live(child), x, y);
  }
  // shortcut: rotation is ignored, model it when a test needs the box of a rotated node.
  function origin(state) {
    if (!state || state.kind === 'PAGE' || state.kind === 'DOCUMENT') return { x: 0, y: 0 };
    const base = origin(frameOf(state));
    return { x: base.x + state.props.x, y: base.y + state.props.y };
  }
  const box = state => state.box !== undefined ? state.box : { ...origin(state), width: state.props.width, height: state.props.height };
  const flowParent = state => state.parent && !['NONE', undefined].includes(live(state.parent).props.layoutMode);

  // --- property validation ---
  const channel = value => Number.isFinite(value) && value >= 0 && value <= 1 ? Math.fround(value) : fail('Expected a color channel between 0 and 1');
  function rgb(value, keys) {
    if (!value || typeof value !== 'object') fail(`Expected ${keys.toUpperCase()}, received ${typeof value}`);
    const extra = Object.keys(value).filter(key => !keys.includes(key));
    if (extra.length) fail(`Unrecognized key(s) in color: ${extra.join(', ')}`);
    return Object.fromEntries([...keys].map(key => [key, channel(value[key])]));
  }
  function resolve(id) {
    const variable = items.get(id);
    if (!variable || variable.kind !== 'VARIABLE') fail('Variable not found: ' + id);
    const value = variable.props.valuesByMode[live(variable.props.variableCollectionId).props.defaultModeId];
    if (value === undefined) fail('fake-figma: variable has no value yet: ' + id);
    return value.type === 'VARIABLE_ALIAS' ? resolve(value.id) : value;
  }
  function paint(value) {
    const own = PAINT_KEYS[value && value.type] || fail(`Invalid or unmodelled paint type: ${value && value.type}`);
    const extra = Object.keys(value).filter(key => !['type', 'visible', 'opacity', 'blendMode', ...own].includes(key));
    if (extra.length) fail(`Unrecognized key(s) in ${value.type} paint: ${extra.join(', ')}`);
    const result = { type: value.type, visible: true, opacity: 1, blendMode: 'NORMAL', ...value };
    if (typeof result.visible !== 'boolean' || !(result.opacity >= 0 && result.opacity <= 1) || !BLEND.includes(result.blendMode)) fail('Invalid paint visibility, opacity or blend mode');
    if (value.type === 'SOLID') {
      const bound = value.boundVariables && value.boundVariables.color;
      const { r, g, b } = bound ? resolve(bound.id) : value.color && rgb(value.color, 'rgb') || fail('SOLID paint requires color');
      return { ...result, color: { r, g, b }, boundVariables: value.boundVariables || {} };
    }
    if (value.type === 'IMAGE') {
      if (!words('FILL FIT CROP TILE').includes(value.scaleMode)) fail('IMAGE paint requires scaleMode');
      if (value.imageHash !== null && typeof value.imageHash !== 'string') fail('IMAGE paint requires imageHash');
      return result;
    }
    if (!Array.isArray(value.gradientTransform) || !Array.isArray(value.gradientStops)) fail('Gradient paint requires gradientTransform and gradientStops');
    return { ...result, gradientStops: value.gradientStops.map(stop => ({ ...stop, position: channel(stop.position), color: rgb(stop.color, 'rgba') })) };
  }
  function effect(value) {
    const missing = (EFFECT_KEYS[value && value.type] || fail(`Invalid or unmodelled effect type: ${value && value.type}`)).filter(key => value[key] === undefined);
    if (missing.length) fail(`${value.type} requires ${missing.join(', ')}`);
    return value.color ? { ...value, color: rgb(value.color, 'rgba') } : value;
  }
  function measure(key, value) {
    if (key === 'lineHeight' && value && value.unit === 'AUTO') return;
    if (!value || !['PIXELS', 'PERCENT'].includes(value.unit) || !Number.isFinite(value.value)) fail(`Property "${key}" expects { unit, value }`);
  }
  /** The points of the paths, refusing what is not in the subset of SVG that Figma reads: absolute commands, everything apart by one space. */
  function points(paths) {
    return paths.flatMap(({ windingRule, data }) => {
      if (!words('NONZERO EVENODD NONE').includes(windingRule) || typeof data !== 'string') fail('in set_vectorPaths: a path needs windingRule and data');
      const tokens = data ? data.split(' ') : [], found = [];
      for (let i = 0; i < tokens.length;) {
        const command = tokens[i], count = Object.hasOwn(PATHS, command) && (i || command === 'M') ? PATHS[command] : fail('in set_vectorPaths: Failed to convert path. Invalid command at ' + command);
        const numbers = tokens.slice(i + 1, i += count + 1).map(token => token === '' ? NaN : Number(token));
        if (numbers.length < count || !numbers.every(Number.isFinite)) fail(`in set_vectorPaths: Failed to convert path. ${command} needs ${count} numbers`);
        for (let n = 0; n < count; n += 2) found.push([numbers[n], numbers[n + 1]]);
      }
      return found;
    });
  }
  function exportSetting(value) {
    const image = ['PNG', 'JPG'].includes(value && value.format), allowed = ['format', 'contentsOnly', 'useAbsoluteBounds', 'suffix', 'colorProfile', ...image ? ['constraint'] : [], ...value && value.format === 'SVG' ? words('svgOutlineText svgIdAttribute svgSimplifyStroke') : []];
    if (!image && !['SVG', 'PDF'].includes(value && value.format)) fail('in set_exportSettings: Invalid format: ' + (value && value.format));
    const extra = Object.keys(value).filter(key => !allowed.includes(key));
    if (extra.length) fail(`in set_exportSettings: Unrecognized key(s) for ${value.format}: ${extra.join(', ')}`);
    if (value.constraint && (!['SCALE', 'WIDTH', 'HEIGHT'].includes(value.constraint.type) || !(value.constraint.value > 0))) fail('in set_exportSettings: Invalid constraint');
    return { suffix: '', contentsOnly: true, ...value };
  }
  function validate(state, key, value) {
    const sample = KINDS[state.kind].props[key], invalid = () => fail(`in set_${key}: Property "${key}" failed validation: ${String(typeof value === 'object' ? JSON.stringify(value) : value)}`);
    if (value === undefined || typeof value === 'symbol') invalid();
    if (['fills', 'strokes', 'paints'].includes(key)) return Array.isArray(value) ? value.map(paint) : invalid();
    if (key === 'effects') return Array.isArray(value) ? value.map(effect) : invalid();
    if (ENUMS[key]) return ENUMS[key].includes(value) ? value : invalid();
    if (NULLABLE_NUMBERS.includes(key)) return value === null || Number.isFinite(value) ? value : invalid();
    if (['lineHeight', 'letterSpacing'].includes(key)) measure(key, value);
    if (key === 'opacity' && !(value >= 0 && value <= 1)) invalid();
    if (['cornerSmoothing', 'innerRadius'].includes(key) && !(value >= 0 && value <= 1)) invalid();
    if (key === 'pointCount' && !(Number.isInteger(value) && value >= 3)) invalid();
    if (key === 'arcData' && !(value && same(Object.keys(value).sort(), words('endingAngle innerRadius startingAngle')) && Object.values(value).every(Number.isFinite))) invalid();
    if (key === 'exportSettings') return Array.isArray(value) ? value.map(exportSetting) : invalid();
    if (key === 'vectorPaths') { if (!Array.isArray(value)) invalid(); points(value); return value; }
    if (key === 'fontName') return variation(value);
    if (sample === undefined || sample === null) return typeof value === 'object' ? value : invalid();
    if (value === null || Array.isArray(sample) !== Array.isArray(value) || typeof value !== typeof sample || typeof value === 'number' && !Number.isFinite(value)) invalid();
    return value;
  }
  function permit(state, key, value) {
    if (key in TEXT && !['fontName', 'textStyleId', 'hyperlink'].includes(key)) fontsReady(state);
    if (key === 'fontName') requireFont(value);
    if (key.startsWith('layoutSizing')) {
      if (value === 'FILL' && !flowParent(state)) fail(`in set_${key}: FILL can only be set on children of auto-layout frames`);
      if (value === 'HUG' && state.kind !== 'TEXT' && (state.props.layoutMode || 'NONE') === 'NONE') fail(`in set_${key}: HUG can only be set on auto-layout frames and text nodes`);
    }
    if (key === 'layoutPositioning' && value === 'ABSOLUTE' && !flowParent(state)) fail('in set_layoutPositioning: ABSOLUTE requires an auto-layout parent');
    if (key === 'counterAxisSpacing' && value !== null && state.props.layoutWrap !== 'WRAP') fail('in set_counterAxisSpacing: the frame does not wrap');
    if (key === 'counterAxisAlignContent' && state.props.layoutWrap !== 'WRAP') fail('in set_counterAxisAlignContent: the frame does not wrap');
    if (key === 'name' && state.kind === 'VARIABLE' && byKind('VARIABLE').some(item => item !== state && item.props.variableCollectionId === state.props.variableCollectionId && item.props.name === value)) fail('in set_name: duplicate variable name');
    if (key === 'componentPropertyReferences' && value) {
      const component = ancestor(state, up => up.kind === 'COMPONENT') || fail('in set_componentPropertyReferences: the node is not a component sublayer');
      for (const [field, name] of Object.entries(value)) {
        const definition = REFERENCES[field] && definitions(component)[name];
        if (!definition || definition.type !== REFERENCES[field]) fail(`in set_componentPropertyReferences: Component property "${name}" does not exist for ${field}`);
      }
    }
  }
  function write(state, key, raw) {
    const value = validate(state, key, copy(raw)), { props } = state;
    permit(state, key, value);
    if (key === 'characters' && state.segments) { for (const range of RANGE) props[range] = state.segments[0][range]; delete state.segments; }
    if ((key === 'x' || key === 'y') && isGroup(state)) shift(state, key === 'x' ? value - props.x : 0, key === 'y' ? value - props.y : 0);
    if (state.kind === 'TEXT' && key === 'name') state.autoRename = false; // Also for the name it already has.
    if (key.startsWith('layoutSizing') && value === 'FILL') { // From memory: a parent cannot hug a child that fills it.
      const parent = live(state.parent);
      for (const [name, mode] of axes(parent)) if (name === key) { parent.props[mode] = 'FIXED'; sizing(parent, mode); }
    }
    // The size follows the paths. shortcut: from the control points of curves too, and resize() leaves the paths as they are; model both when a test needs them.
    if (key === 'vectorPaths' && points(value).length) {
      const [width, height] = [0, 1].map(axis => { const at = points(value).map(point => point[axis]); return Math.max(...at) - Math.min(...at); });
      Object.assign(props, { width, height }); moved();
    }
    const turned = key === 'layoutMode' && value !== props.layoutMode;
    props[key] = value;
    const touched = [key, ...(LINKED[key] || [])].filter(name => name in props);
    for (const name of touched) { props[name] = value; if (props.boundVariables) delete props.boundVariables[name]; }
    const aliases = ['fills', 'strokes'].includes(key) ? value.flatMap(item => item.type === 'SOLID' && item.boundVariables.color || []) : [];
    if (aliases.length) props.boundVariables = { ...props.boundVariables, [key]: copy(aliases) }; // as the live fixtures show it
    for (const [whole, parts] of Object.entries(LINKED)) if (parts.includes(key) && whole in props) props[whole] = parts.every(part => props[part] === value) ? value : mixed;
    // From memory, not from the typings: a direct write detaches the style that supplied the value.
    if (STYLED[key] in props) props[STYLED[key]] = '';
    if (state.kind === 'TEXT') {
      if (FONT_PROPS.includes(key)) props.textStyleId = '';
      if (state.segments) { for (const segment of state.segments) for (const range of RANGE) if (props[range] !== mixed) segment[range] = copy(props[range]); settle(state); }
    }
    if (turned || key !== 'layoutMode') sizing(state, key);
    if (turned && value !== 'NONE') props.strokesIncludedInLayout = true;
    if (key === 'characters' && value) {
      if (state.autoRename) props.name = value;
      // shortcut: 7 per character, as in the captured "Sample", and only for a text that has no width yet; measure when a test needs hugged sizes.
      if (!props.width) { props.width = 7 * value.length; moved(); }
    }
    if (key === 'x' || key === 'y') moved();
  }
  /** An Auto Layout frame has two names for how it is sized: [layoutSizing…, …AxisSizingMode], first along its direction, then across. */
  function axes({ props: { layoutMode } }) {
    const [along, across] = layoutMode === 'VERTICAL' ? ['layoutSizingVertical', 'layoutSizingHorizontal'] : ['layoutSizingHorizontal', 'layoutSizingVertical'];
    return ['HORIZONTAL', 'VERTICAL'].includes(layoutMode) ? [[along, 'primaryAxisSizingMode'], [across, 'counterAxisSizingMode']] : [];
  }
  /** After a write to one of the names, brings the other in line. */
  function sizing({ props }, key) {
    for (const [name, mode] of axes({ props })) {
      if (key === name) props[mode] = props[name] === 'HUG' ? 'AUTO' : 'FIXED';
      else if (key === mode || key === 'layoutMode' && props[name] !== 'FILL') props[name] = props[mode] === 'AUTO' ? 'HUG' : props[name] === 'HUG' ? 'FIXED' : props[name];
    }
  }

  // --- text: `segments` exists only while some range property is mixed ---
  const fontKey = font => font && FONTS[font.family] && FONTS[font.family][font.style] ? `${font.family}/${font.style}` : fail(`The font "${font && font.family} ${font && font.style}" could not be loaded`);
  const requireFont = font => { if (!loadedFonts.has(fontKey(font))) fail(`Cannot write to node with unloaded font "${font.family} ${font.style}". Please call figma.loadFontAsync({ family: "${font.family}", style: "${font.style}" }) and await the returned promise first.`); };
  /** Inter is a variable font, and Figma names the place on its axes. shortcut: other families and italics as written, nothing captured says how they read. */
  const variation = font => font && font.family === 'Inter' && fontKey(font) && font.style !== 'Italic' ? { variationSettings: { slnt: 0, wght: FONTS.Inter[font.style] }, ...font } : font;
  const fontsOf = state => state.props.fontName !== mixed ? [state.props.fontName] : segments(state, ['fontName']).map(segment => segment.fontName);
  const fontsReady = state => fontsOf(state).forEach(requireFont);
  function split(state) {
    const pick = Object.fromEntries(RANGE.map(key => [key, state.props[key]]));
    return state.segments || (state.props.characters.length ? [{ ...copy(pick), start: 0, end: state.props.characters.length }] : []);
  }
  function merge(list, keys) {
    const result = [];
    for (const segment of list) {
      const last = result.at(-1);
      if (last && keys.every(key => same(last[key], segment[key]))) last.end = segment.end; else result.push({ ...segment });
    }
    return result;
  }
  function segments(state, fields) {
    for (const field of fields) if (field !== 'fontWeight' && !RANGE.includes(field)) fail(`fake-figma: text segment field ${field} is not modelled`);
    const list = split(state).map(segment => Object.fromEntries([['start', segment.start], ['end', segment.end], ...fields.map(field => {
      if (field === 'fontWeight') { fontKey(segment.fontName); return [field, FONTS[segment.fontName.family][segment.fontName.style]]; }
      return [field, segment[field] === mixed ? fail(`fake-figma: ${field} is mixed but the raw snapshot has no segments for it`) : copy(segment[field])];
    })]));
    return merge(list, fields).map(segment => ({ characters: state.props.characters.slice(segment.start, segment.end), ...segment }));
  }
  function settle(state) {
    const list = merge(state.segments, RANGE);
    for (const key of RANGE) state.props[key] = list.every(segment => same(segment[key], list[0][key])) ? list[0][key] : mixed;
    if (list.length > 1) state.segments = list; else delete state.segments;
  }
  function setRange(state, start, end, values) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > state.props.characters.length) fail('in setRange: Range outside of available characters');
    state.segments = split(state).flatMap(segment => [
      { ...segment, end: Math.min(segment.end, start) },
      { ...segment, ...copy(values), start: Math.max(segment.start, start), end: Math.min(segment.end, end) },
      { ...segment, start: Math.max(segment.start, end) }
    ]).filter(segment => segment.start < segment.end);
    settle(state);
  }

  // --- styles, components ---
  function style(id, name) {
    const found = items.get(id);
    return found && found.kind === name ? found.props : fail(`Could not find a ${name} with id "${id}"`);
  }
  async function applyStyle(state, key, id) {
    const field = Object.keys(STYLED).find(item => STYLED[item] === key);
    const [name, source] = { effects: ['EFFECT_STYLE', 'effects'], layoutGrids: ['GRID_STYLE', 'layoutGrids'] }[field] || ['PAINT_STYLE', 'paints'];
    const value = id === '' ? {} : { [field]: style(id, name)[source] };
    Object.assign(state.props, copy(value), { [key]: id });
    if (state.segments) { for (const segment of state.segments) Object.assign(segment, copy(rangeOnly({ ...value, [key]: id }))); settle(state); }
  }
  function textStyle(id) {
    if (id === '') return { textStyleId: '' };
    const { name, description, boundVariables, ...values } = style(id, 'TEXT_STYLE');
    requireFont(values.fontName);
    return { ...values, textStyleId: id };
  }
  const rangeOnly = values => Object.fromEntries(Object.entries(values).filter(([key]) => RANGE.includes(key)));
  const owner = component => component.parent && live(component.parent).kind === 'COMPONENT_SET' ? live(component.parent) : component;
  const variant = component => owner(component) === component ? null : Object.fromEntries(component.props.name.split(',').map(part => part.split('=').map(text => text.trim())));
  function definitions(component) {
    const source = owner(component), derived = {};
    for (const child of source.kind === 'COMPONENT_SET' ? source.children : []) for (const [name, value] of Object.entries(variant(live(child)))) {
      const definition = derived[name] ||= { type: 'VARIANT', defaultValue: value, variantOptions: [] };
      if (!definition.variantOptions.includes(value)) definition.variantOptions.push(value);
    }
    return copy({ ...derived, ...source.props.componentPropertyDefinitions, ...source.definitions });
  }
  function mirror(instance, main) {
    for (const child of [...instance.children]) drop(live(child));
    instance.main = main.id;
    const { x, y, name, description, componentPropertyReferences, componentPropertyDefinitions, variantProperties, ...shared } = copy(main.props);
    Object.assign(instance.props, shared, { variantProperties: variantProperties || variant(main) });
    for (const child of main.children) duplicate(live(child), instance, id => `I${bare(instance.id)};${bare(id)}`);
  }
  /** The property values of a new instance. */
  function initial(component) {
    const variants = variant(component) || {};
    return Object.fromEntries(Object.entries(definitions(component)).map(([name, { type, defaultValue }]) => [name, { type, value: type === 'VARIANT' ? variants[name] : defaultValue, boundVariables: {} }]));
  }
  const renamed = (object, from, to) => Object.fromEntries(Object.entries(object || {}).flatMap(([key, value]) => key !== from ? [[key, value]] : to === null ? [] : [[to, value]]));
  /** Gives a property of a component another key, or removes it when `to` is null: in the definitions, the layers that use it and the instances. */
  function rekey(component, from, to) {
    if (component.definitions) component.definitions = renamed(component.definitions, from, to);
    const layers = owned => { for (const item of descendants(owned)) for (const [field, name] of Object.entries(item.props.componentPropertyReferences || {})) if (name === from) item.props.componentPropertyReferences = to === null ? renamed(item.props.componentPropertyReferences, field, null) : { ...item.props.componentPropertyReferences, [field]: to }; };
    layers(component);
    for (const item of byKind('INSTANCE')) if (items.has(item.main) && owner(live(item.main)) === component) { item.props.componentProperties = renamed(item.props.componentProperties, from, to); layers(item); }
  }
  const propertyOf = (state, name, call) => {
    if (owner(state) !== state) fail(`in ${call}: Can only be called on a component set or non-variant component`);
    return definitions(state)[name] || fail(`in ${call}: Could not find a component property with name: '${name}'`);
  };
  function typed(type, value, call) {
    if (typeof value !== (type === 'BOOLEAN' ? 'boolean' : 'string')) fail(`in ${call}: wrong default value for ${type}`);
    if (type === 'INSTANCE_SWAP' && (items.get(value) || {}).kind !== 'COMPONENT') fail(`in ${call}: INSTANCE_SWAP expects a component id`);
  }
  /** Turns an instance that is in no other one into a frame, whose layers get IDs of their own. Gives old ID → new ID. From memory: whether live Figma keeps the ID of the instance is open. */
  function loosen(state) {
    const parent = live(state.parent), at = parent.children.indexOf(state.id), ids = new Map();
    const frame = duplicate(state, parent, id => {
      const cut = id.lastIndexOf(';'), from = cut > 0 && [id.slice(1, cut), id.slice(0, cut)].find(key => ids.has(key)); // A layer of a nested instance stays one.
      ids.set(id, from && from !== state.id ? `I${bare(ids.get(from))};${id.slice(cut + 1)}` : nextId());
      return ids.get(id);
    });
    parent.children.splice(at, 0, parent.children.pop());
    drop(state);
    frame.kind = 'FRAME'; delete frame.main;
    frame.props = Object.fromEntries(Object.entries(frame.props).filter(([key]) => key in KINDS.FRAME.props));
    return ids;
  }
  function wrap(nodes, parentHandle, index, name, props) {
    if (!Array.isArray(nodes) || !nodes.length) fail('Expected a non-empty list of nodes');
    const list = nodes.map(item => stateOf(item)), parent = open(stateOf(parentHandle), 'appendChild');
    const boxes = list.map(state => ({ ...origin(state), width: state.props.width, height: state.props.height }));
    const x = Math.min(...boxes.map(item => item.x)), y = Math.min(...boxes.map(item => item.y));
    const base = origin(isGroup(parent) ? frameOf(parent) : parent);
    const result = add(name, { ...props, x: x - base.x, y: y - base.y, width: Math.max(...boxes.map(item => item.x + item.width)) - x, height: Math.max(...boxes.map(item => item.y + item.height)) - y });
    try {
      adopt(parent, result, index);
      if (!result.children) for (const state of list) { if (inInstance(state) || ['PAGE', 'DOCUMENT'].includes(state.kind)) fail('Cannot flatten this node'); }
      else for (const [i, state] of list.entries()) {
        adopt(result, state);
        const inner = name === 'COMPONENT_SET' ? { x, y } : base;
        shift(state, boxes[i].x - inner.x - state.props.x, boxes[i].y - inner.y - state.props.y);
      }
    } catch (error) { if (items.has(result.id) && !(result.children || []).length) drop(result); throw error; }
    if (!result.children) list.forEach(state => { if (items.has(state.id)) drop(state); });
    moved();
    return handle(result.id);
  }

  const getters = {
    type: state => state.kind.endsWith('_STYLE') ? state.kind.slice(0, -6) : state.kind,
    parent: state => state.parent ? handle(state.parent) : null,
    children: state => open(state, 'children').children.map(handle),
    autoRename: state => state.autoRename,
    selection: state => state.selection.filter(id => items.has(id)).map(handle),
    absoluteBoundingBox: state => copy(box(state)),
    absoluteRenderBounds: state => state.props.visible ? copy(box(state)) : null, // Shadows, strokes and content outside a frame are not added.
    defaultVariant: state => handle([...state.children].sort((a, b) => live(a).props.y - live(b).props.y || live(a).props.x - live(b).props.x)[0]),
    variantProperties: state => state.props.variantProperties === undefined ? variant(state) : copy(state.props.variantProperties),
    componentPropertyDefinitions: state => owner(state) === state ? definitions(state) : fail('in get_componentPropertyDefinitions: Can only get component property definitions of a component set or non-variant component'),
    mainComponent: state => dynamicPage ? fail('in get_mainComponent: Cannot call with documentAccess: dynamic-page. Use node.getMainComponentAsync instead.') : mainOf(state),
    variableIds: state => byKind('VARIABLE').filter(item => item.props.variableCollectionId === state.id).map(item => item.id)
  };
  function mainOf(state) {
    if (state.main === undefined) fail(`fake-figma: the main component of ${state.id} is unknown; pass { handoff } to fromRaw`);
    return items.has(state.main) ? handle(state.main) : null;
  }
  const methods = {
    appendChild(state, child) { adopt(open(state, 'appendChild'), stateOf(child)); },
    insertChild(state, index, child) { adopt(open(state, 'insertChild'), stateOf(child), index); },
    findAll(state, test = () => true) { return descendants(open(state, 'findAll')).map(item => handle(item.id)).filter(item => test(item)); },
    async loadAsync(state) { loadedPages.add(state.id); },
    getPluginData: (state, key) => (state.pluginData || {})[key] || '',
    setPluginData(state, key, value) {
      if (typeof key !== 'string' || typeof value !== 'string') fail('in setPluginData: Expected a string key and value');
      const { [key]: _old, ...data } = state.pluginData || {};
      if (value) data[key] = value; // An empty string removes the key.
      if (Object.keys(data).length) state.pluginData = data; else delete state.pluginData;
    },
    remove(state) {
      if (state.kind === 'DOCUMENT' || inInstance(state)) fail('in remove: Removing this node is not allowed');
      if (state.kind === 'PAGE' && state.id === current) fail('fake-figma: removing the current page is not modelled');
      if (state.kind === 'COLLECTION') for (const id of getters.variableIds(state)) items.delete(id);
      drop(state);
    },
    clone(state) {
      if (state.kind === 'PAGE') fail('fake-figma: PAGE.clone is not modelled');
      const renamed = new Map();
      return handle(duplicate(state, live(current), id => { // sublayer ids embed the id of their instance
        const cut = id.lastIndexOf(';'), host = renamed.get(id.slice(1, cut)) || renamed.get(id.slice(0, cut));
        renamed.set(id, cut > 0 && host ? `I${bare(host)};${id.slice(cut + 1)}` : nextId());
        return renamed.get(id);
      }).id);
    },
    resize(state, width, height) {
      const line = state.kind === 'LINE';
      if (!Number.isFinite(width) || width < 0.01 || (line ? height !== 0 : !Number.isFinite(height) || height < 0.01)) fail(`in resize: ${line ? 'a line needs width >= 0.01 and height 0' : 'width and height must be >= 0.01'}`);
      Object.assign(state.props, { width, height });
      moved();
    },
    async exportAsync(state, { format, constraint } = { format: 'PNG' }) {
      if (!EXPORTS[format]) fail('Invalid or unmodelled export format: ' + format);
      if (constraint && (!['PNG', 'JPG'].includes(format) || !['SCALE', 'WIDTH', 'HEIGHT'].includes(constraint.type) || !(constraint.value > 0))) fail(`in exportAsync: invalid constraint for ${format}`);
      return Uint8Array.from(EXPORTS[format]);
    },
    async getCSSAsync(state) { return copy(state.css) || { width: state.props.width + 'px', height: state.props.height + 'px' }; },
    setBoundVariable(state, field, variable) {
      if (typeof variable === 'string') fail('in setBoundVariable: Cannot call with documentAccess: dynamic-page. Pass a Variable, not an id.');
      if (!(BINDABLE.includes(field) && field in state.props) && !(field in FONT_PARTS && 'fontName' in state.props)) fail(`in setBoundVariable: "${field}" cannot be bound on ${state.kind}, or is not modelled`);
      if (variable !== null) {
        const id = stateOf(variable, 'VARIABLE').id, type = variable.resolvedType, value = resolve(id);
        const expected = { characters: 'STRING', visible: 'BOOLEAN', ...FONT_PARTS }[field] || 'FLOAT';
        if (type !== expected) fail(`in setBoundVariable: "${field}" expects a ${expected} variable, received ${type}`);
        if (field === 'width' || field === 'height') { state.props[field] = value; moved(); }
        else if (field in FONT_PARTS) { if (type === 'STRING') write(state, 'fontName', { family: state.props.fontName.family, style: state.props.fontName.style, [field === 'fontFamily' ? 'family' : 'style']: value }); }
        else write(state, field, ['lineHeight', 'letterSpacing'].includes(field) ? { unit: 'PIXELS', value } : value);
        const alias = { type: 'VARIABLE_ALIAS', id };
        state.props.boundVariables = { ...state.props.boundVariables, [field]: state.kind === 'TEXT' && (field in FONT || field in FONT_PARTS) ? [alias] : alias };
      } else if (state.props.boundVariables) delete state.props.boundVariables[field];
    },
    async setTextStyleIdAsync(state, id) {
      const values = textStyle(id);
      Object.assign(state.props, copy(values));
      if (state.segments) { for (const segment of state.segments) Object.assign(segment, copy(rangeOnly(values))); settle(state); }
    },
    getStyledTextSegments: segments,
    getRangeAllFontNames(state, start, end) {
      if (start < 0 || end > state.props.characters.length || start > end) fail('in getRangeAllFontNames: Range outside of available characters');
      const found = segments(state, ['fontName']).filter(segment => segment.end > start && segment.start < end).map(segment => segment.fontName);
      return found.filter((font, i) => found.findIndex(other => same(font, other)) === i);
    },
    async getMainComponentAsync(state) { return mainOf(state); },
    createInstance(state) {
      const instance = add('INSTANCE', { name: owner(state).props.name });
      place(instance, live(current));
      mirror(instance, state);
      instance.props.componentProperties = initial(state);
      return handle(instance.id);
    },
    setProperties(state, values) {
      const known = state.props.componentProperties, wanted = {};
      for (const [name, value] of Object.entries(values)) {
        if (!known[name]) fail(`in setProperties: Could not find a component property with name: '${name}'`);
        if (typeof value !== (known[name].type === 'BOOLEAN' ? 'boolean' : 'string')) fail(`in setProperties: wrong value type for '${name}'`);
        if (known[name].type === 'INSTANCE_SWAP' && (items.get(value) || {}).kind !== 'COMPONENT') fail(`in setProperties: '${name}' expects a component id`);
        if (known[name].type === 'VARIANT') wanted[name] = value;
      }
      if (Object.keys(wanted).length) { // shortcut: a variant change drops sublayer overrides, Figma keeps those it can match.
        const target = { ...variant(stateOf(mainOf(state))), ...wanted };
        const match = owner(stateOf(mainOf(state))).children.map(live).find(item => Object.entries(target).every(([name, value]) => variant(item)[name] === value));
        mirror(state, match || fail('in setProperties: Unable to find a variant with those property values'));
      }
      for (const [name, value] of Object.entries(values)) {
        known[name].value = value;
        for (const item of descendants(state)) for (const [field, reference] of Object.entries(item.props.componentPropertyReferences || {})) {
          if (reference !== name) continue;
          if (field === 'mainComponent') mirror(item, live(value));
          else { if (field === 'characters') delete item.segments; item.props[field] = value; }
        }
      }
    },
    // shortcut: a swap drops every override and property value, Figma keeps those it can match.
    swapComponent(state, component) {
      const next = stateOf(component, 'COMPONENT');
      if (ancestor(state, up => up === next || [next, ...descendants(next)].some(item => item.main === up.id))) fail('in swapComponent: a component cannot contain an instance of itself');
      mirror(state, next);
      state.props.componentProperties = initial(next);
    },
    detachInstance(state) {
      for (let host; (host = inInstance(state)); ) { // Figma detaches the instances around it as well, the outer ones first.
        while (inInstance(host)) host = inInstance(host);
        state = live(loosen(host).get(state.id));
      }
      return handle(loosen(state).get(state.id));
    },
    editComponentProperty(state, name, edit) {
      const { type } = propertyOf(state, name, 'editComponentProperty'), { name: next, defaultValue } = edit;
      if (type === 'VARIANT') {
        if (defaultValue !== undefined) fail('in editComponentProperty: defaultValue is not supported for VARIANT properties');
        if (next !== name && definitions(state)[next]) fail('in editComponentProperty: duplicate property name');
        for (const child of state.children.map(live)) child.props.name = Object.entries(renamed(variant(child), name, next)).map(pair => pair.join('=')).join(', ');
        for (const item of byKind('INSTANCE')) if (state.children.includes(item.main)) item.props.variantProperties = variant(live(item.main));
        rekey(state, name, next);
        return next;
      }
      if (defaultValue !== undefined) {
        typed(type, defaultValue, 'editComponentProperty');
        state.definitions = { ...state.definitions, [name]: { ...state.definitions[name], defaultValue } };
        for (const item of descendants(state)) for (const [field, key] of Object.entries(item.props.componentPropertyReferences || {})) if (key === name) { if (field === 'mainComponent') mirror(item, live(defaultValue)); else item.props[field] = defaultValue; }
      }
      const key = next === undefined ? name : next + name.slice(name.lastIndexOf('#'));
      if (key !== name) rekey(state, name, key);
      return key;
    },
    deleteComponentProperty(state, name) {
      if (propertyOf(state, name, 'deleteComponentProperty').type === 'VARIANT') fail('in deleteComponentProperty: VARIANT properties cannot be deleted');
      rekey(state, name, null);
    },
    addComponentProperty(state, name, type, defaultValue) {
      if (owner(state) !== state) fail('in addComponentProperty: Can only add a component property to a component set or non-variant component');
      if (!Object.values(REFERENCES).includes(type)) fail(`fake-figma: component property type ${type} is not modelled`);
      typed(type, defaultValue, 'addComponentProperty');
      const key = nextId(name + '#', ':0');
      state.definitions = { ...state.definitions, [key]: { type, defaultValue } };
      for (const item of byKind('INSTANCE')) if (items.has(item.main) && owner(live(item.main)) === state) item.props.componentProperties[key] = { type, value: defaultValue, boundVariables: {} };
      return key;
    },
    setValueForMode(state, modeId, value) {
      const type = state.props.resolvedType;
      if (!live(state.props.variableCollectionId).props.modes.some(mode => mode.modeId === modeId)) fail('in setValueForMode: Mode not found');
      if (value && value.type === 'VARIABLE_ALIAS') {
        const target = items.get(value.id);
        if (!target || target.props.resolvedType !== type) fail('in setValueForMode: alias must point to a variable of the same type');
        for (let next = target; next; next = items.get((next.props.valuesByMode[modeId] || {}).id)) if (next === state) fail('in setValueForMode: alias would create a cycle');
      } else if (type === 'COLOR') value = rgb({ a: 1, ...(value && typeof value === 'object' ? value : fail(`in setValueForMode: Expected RGBA, received ${typeof value}`)) }, 'rgba');
      else if (typeof value !== { FLOAT: 'number', STRING: 'string', BOOLEAN: 'boolean' }[type]) fail(`in setValueForMode: Expected ${type}, received ${typeof value}`);
      state.props.valuesByMode[modeId] = copy(value);
    },
    setVariableCodeSyntax(state, platform, value) {
      if (!PLATFORMS.includes(platform) || typeof value !== 'string') fail('in setVariableCodeSyntax: Expected WEB, ANDROID or iOS, and a string');
      state.props.codeSyntax[platform] = value;
    },
    removeVariableCodeSyntax(state, platform) { if (!(platform in state.props.codeSyntax)) fail('in removeVariableCodeSyntax: no code syntax for ' + platform); delete state.props.codeSyntax[platform]; },
    addMode(state, name) {
      if (state.props.modes.length >= modeLimit) fail(`in addMode: Limited to ${modeLimit} modes only`); // The words are those of the typings.
      const modeId = nextId();
      state.props.modes.push({ modeId, name });
      for (const id of getters.variableIds(state)) { const values = live(id).props.valuesByMode; if (state.props.defaultModeId in values) values[modeId] = copy(values[state.props.defaultModeId]); }
      return modeId;
    },
    renameMode(state, modeId, name) { (state.props.modes.find(mode => mode.modeId === modeId) || fail('in renameMode: Mode not found')).name = name; }
  };
  methods.resizeWithoutConstraints = methods.resize;
  for (const key of Object.values(STYLED)) methods['set' + key[0].toUpperCase() + key.slice(1) + 'Async'] = (state, id) => applyStyle(state, key, id);
  for (const key of RANGE.filter(name => !name.endsWith('Id'))) methods['setRange' + key[0].toUpperCase() + key.slice(1)] = (state, start, end, value) => {
    if (key === 'fontName') requireFont(value); else fontsReady(state);
    const detached = key === 'fills' ? { fillStyleId: '' } : FONT_PROPS.includes(key) ? { textStyleId: '' } : {};
    setRange(state, start, end, { [key]: validate(state, key, copy(value)), ...detached });
  };
  methods.setRangeTextStyleIdAsync = async (state, start, end, id) => { fontsReady(state); setRange(state, start, end, rangeOnly(textStyle(id))); };
  methods.setRangeFillStyleIdAsync = async (state, start, end, id) => { fontsReady(state); setRange(state, start, end, { ...(id === '' ? {} : { fills: style(id, 'PAINT_STYLE').paints }), fillStyleId: id }); };

  add('DOCUMENT', {}, '0:0');
  place(add('PAGE', { name: 'Page 1' }, '0:1'), live('0:0'));

  // --- the figma global ---
  const base64 = /^[A-Za-z0-9+/]*={0,2}$/; // With the length below; a group per four characters overflows the stack at 5 MB.
  const create = name => () => handle(place(add(name), live(current)).id);
  const members = {
    mixed,
    ui: guard({
      onmessage: undefined,
      // Like Figma: a resize keeps the top left corner, and nothing keeps a moved window on the screen.
      resize(width, height) { Object.assign(win || fail('No UI to resize'), { width, height }); },
      reposition(x, y) { Object.assign(win || fail('No UI to move'), { x, y }); },
      getPosition() {
        const { x, y } = win || fail('No UI to locate'), { bounds, zoom } = figma.viewport;
        return { windowSpace: { x: left + (x - bounds.x) * zoom, y: (y - bounds.y) * zoom }, canvasSpace: { x, y } };
      },
      postMessage(message) {
        if (!win) fail('No UI to send a message to');
        const sent = structuredClone(message); // like Figma, refuses symbols and functions
        messages.push(sent);
        const answer = answers.get(sent.type);
        if (answer) queueMicrotask(async () => { const reply = await answer(sent); if (reply !== undefined) await ui.send(reply); });
      }
    }, 'figma.ui'),
    clientStorage: guard({ getAsync: async key => storage.get(key), setAsync: async (key, value) => { storage.set(key, copy(value)); }, deleteAsync: async key => { storage.delete(key); } }, 'figma.clientStorage'),
    // A test sets bounds and zoom as a person who pans and zooms would.
    viewport: guard({ bounds: { x: 0, y: 0, width: 1280, height: 800 }, zoom: 1, scrollAndZoomIntoView(nodes) { nodes.forEach(item => stateOf(item)); } }, 'figma.viewport'),
    showUI(html, { width = 300, height = 200, position = { x: 0, y: 0 } } = {}) { win = { width, height, ...position }; },
    on(event, handler) {
      if (!['selectionchange', 'currentpagechange'].includes(event)) fail('fake-figma: event is not modelled: ' + event);
      handlers.set(event, [...(handlers.get(event) || []), handler]);
    },
    commitUndo,
    // A plugin's undo is the person's undo, unless a test asks for one that fails.
    triggerUndo() { if (undo === 'partial') undoStep(dropCreated); else if (undo !== 'nothing') undoStep(); },
    async getNodeByIdAsync(id) { return items.has(id) && KINDS[live(id).kind].family === 'node' ? handle(id) : null; },
    async getStyleByIdAsync(id) { return items.has(id) && KINDS[live(id).kind].family === 'style' ? handle(id) : null; },
    async setCurrentPageAsync(page) { current = stateOf(page, 'PAGE').id; loadedPages.add(current); emit('currentpagechange'); },
    createFrame: create('FRAME'), createRectangle: create('RECTANGLE'), createEllipse: create('ELLIPSE'), createText: create('TEXT'),
    createComponent: create('COMPONENT'), createLine: create('LINE'), createVector: create('VECTOR'), createSection: create('SECTION'), createPolygon: create('POLYGON'), createStar: create('STAR'),
    createPage() {
      if (live('0:0').children.length >= 3) fail('The Starter plan only comes with 3 pages. Upgrade to Professional for unlimited pages.');
      return handle(place(add('PAGE'), live('0:0')).id);
    },
    createNodeFromSvg(svg) {
      if (typeof svg !== 'string' || !/<svg[\s>]/.test(svg)) fail('in createNodeFromSvg: Failed to import SVG');
      const frame = place(add('FRAME', { fills: [] }), live(current));
      place(add('VECTOR', { strokes: [] }), frame);
      return handle(frame.id);
    },
    // shortcut: converts in place and keeps the id, recheck against live Figma before testing id changes.
    createComponentFromNode(node) {
      const state = stateOf(node);
      if (['DOCUMENT', 'PAGE', 'COMPONENT', 'COMPONENT_SET'].includes(state.kind) || ancestor(state, up => ['COMPONENT', 'COMPONENT_SET', 'INSTANCE'].includes(up.kind))) fail('Cannot create component from node');
      const { componentProperties, isExposedInstance, variantProperties, componentPropertyReferences, ...props } = state.props;
      state.props = Object.fromEntries(Object.entries({ ...copy(KINDS.COMPONENT.props), ...props }).filter(([key]) => key in KINDS.COMPONENT.props));
      state.kind = 'COMPONENT'; state.children ||= []; delete state.main; delete state.segments;
      return node;
    },
    combineAsVariants(nodes, parent, index) {
      for (const item of nodes) stateOf(item, 'COMPONENT');
      return wrap(nodes, parent, index, 'COMPONENT_SET');
    },
    group: (nodes, parent, index) => wrap(nodes, parent, index, 'GROUP'),
    flatten: (nodes, parent = members.currentPage, index) => wrap(nodes, parent, index, 'VECTOR', { strokes: [] }),
    ungroup(node) {
      const state = stateOf(node), parent = open(live(state.parent), 'appendChild'), at = parent.children.indexOf(state.id), kids = [...state.children];
      const { x, y } = isGroup(state) ? { x: 0, y: 0 } : state.props;
      kids.forEach((id, i) => { const child = live(id); adopt(parent, child, at + i); shift(child, x, y); });
      if (items.has(state.id)) drop(state);
      moved();
      return kids.map(handle);
    },
    createImage(bytes) {
      if (!isUint8Array(bytes)) fail('in createImage: Expected Uint8Array');
      if (!['89504e47', 'ffd8ff', '47494638'].some(magic => Buffer.from(bytes).toString('hex').startsWith(magic))) fail('in createImage: Image type is unsupported');
      const stored = Uint8Array.from(bytes), hash = createHash('sha1').update(stored).digest('hex');
      images.set(hash, guard({ hash, getBytesAsync: async () => Uint8Array.from(stored) }, 'Image'));
      return images.get(hash);
    },
    getImageByHash: hash => images.get(hash) || null,
    base64Encode: bytes => isUint8Array(bytes) ? Buffer.from(bytes).toString('base64') : fail('in base64Encode: Expected Uint8Array'),
    base64Decode: text => typeof text === 'string' && text.length % 4 === 0 && base64.test(text) ? Uint8Array.from(Buffer.from(text, 'base64')) : fail('in base64Decode: Invalid base64'),
    listAvailableFontsAsync: async () => Object.entries(FONTS).flatMap(([family, styles]) => Object.keys(styles).map(style => ({ fontName: { family, style } }))),
    async loadFontAsync(font) { loadedFonts.add(fontKey(font)); }, // "Missing" and every other family outside FONTS rejects
    variables: guard({
      getLocalVariableCollectionsAsync: async () => byKind('COLLECTION').map(item => handle(item.id)),
      getLocalVariablesAsync: async () => byKind('VARIABLE').map(item => handle(item.id)),
      getVariableByIdAsync: async id => items.has(id) && live(id).kind === 'VARIABLE' ? handle(id) : null,
      getVariableCollectionByIdAsync: async id => items.has(id) && live(id).kind === 'COLLECTION' ? handle(id) : null,
      createVariableCollection(name) {
        const modeId = nextId();
        return handle(add('COLLECTION', { name, modes: [{ modeId, name: 'Mode 1' }], defaultModeId: modeId }, nextId('VariableCollectionId:1:')).id);
      },
      createVariable(name, collection, resolvedType) {
        if (typeof collection === 'string') fail('in createVariable: Cannot call with documentAccess: dynamic-page. Pass a VariableCollection, not an id.');
        const variableCollectionId = stateOf(collection, 'COLLECTION').id;
        if (!['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'].includes(resolvedType)) fail('in createVariable: Invalid variable type');
        if (byKind('VARIABLE').some(item => item.props.variableCollectionId === variableCollectionId && item.props.name === name)) fail('in createVariable: duplicate variable name');
        return handle(add('VARIABLE', { name, resolvedType, variableCollectionId }, nextId('VariableID:1:')).id);
      },
      createVariableAlias: variable => ({ type: 'VARIABLE_ALIAS', id: stateOf(variable, 'VARIABLE').id }),
      setBoundVariableForPaint(value, field, variable) {
        if (field !== 'color' || !value || value.type !== 'SOLID') fail('in setBoundVariableForPaint: Expected a SOLID paint and field "color"');
        const { color, ...others } = value.boundVariables || {};
        if (variable === null) return { ...copy(value), boundVariables: others };
        if (live(stateOf(variable, 'VARIABLE').id).props.resolvedType !== 'COLOR') fail('in setBoundVariableForPaint: Expected a COLOR variable');
        return { ...copy(value), boundVariables: { ...others, color: { type: 'VARIABLE_ALIAS', id: variable.id } } };
      }
    }, 'figma.variables')
  };
  for (const [name, factory] of Object.entries({ Union: 'union', Subtract: 'subtract', Intersect: 'intersect', Exclude: 'exclude' })) members[factory] = (nodes, parent, index) => wrap(nodes, parent, index, 'BOOLEAN_OPERATION', { name });
  for (const name of ['Paint', 'Text', 'Effect', 'Grid']) {
    members[`create${name}Style`] = () => handle(add(name.toUpperCase() + '_STYLE', {}, `S:${createHash('sha1').update(nextId('S:')).digest('hex')},`).id); // As long as Figma's
    members[`getLocal${name}StylesAsync`] = async () => byKind(name.toUpperCase() + '_STYLE').map(item => handle(item.id));
  }
  Object.defineProperty(members, 'root', { get: () => handle('0:0') });
  Object.defineProperty(members, 'currentPage', { get: () => handle(current), set() { fail('in set_currentPage: Cannot call with documentAccess: dynamic-page. Use figma.setCurrentPageAsync instead.'); } });
  const figma = guard(members, 'figma');
  const copyItems = source => new Map([...source].map(([id, state]) => [id, copy(state)]));
  /** The document as data: without the selection, which is view state, and the cached boxes. Key order says nothing, so compare with deepEqual. */
  const content = source => new Map([...source].map(([id, { box: _box, selection: _selection, ...state }]) => [id, copy(state)]));
  const pending = () => !isDeepStrictEqual(content(items), content(history.at(-1)));
  // Undo as recorded in live Figma, which is not what the typings say ("Reverts to the last `commitUndo()` state"). `history` holds
  // the document after every step, the first being the one it opened with. Undo drops the newest step, and whatever is pending with it.
  function commitUndo() { if (pending()) { history.push(copyItems(items)); redo = []; } }
  function show(state) { items = copyItems(state); if (!items.has(current)) current = live('0:0').children[0]; }
  function undoStep(restore = show) { if (history.length > 1) redo.push(history.pop()); restore(history.at(-1)); }
  /** Undo that removes what is new, puts plugin data back and leaves the rest as it is now; older nodes inside a new one move up to where it was. */
  function dropCreated(last) {
    const old = state => last.has(state.id);
    for (const state of [...items.values()]) if (old(state) && state.parent && !old(live(state.parent))) { // Not detach(): an emptied group would go, and home with it.
      const { children } = live(state.parent), home = ancestor(state, old);
      children.splice(children.indexOf(state.id), 1); place(state, home);
    }
    for (const state of [...items.values()]) if (!old(state) && items.has(state.id)) drop(state);
    for (const state of items.values()) { const { pluginData } = last.get(state.id); if (pluginData) state.pluginData = copy(pluginData); else delete state.pluginData; }
    if (!items.has(current)) current = live('0:0').children[0];
  }

  // The panel side: `send` delivers a message to the plugin; `answer` replies to every plugin message of one type.
  const ui = {
    send: message => (figma.ui.onmessage || fail('The plugin has not set figma.ui.onmessage'))(structuredClone(message)),
    answer(type, reply) { answers.set(type, reply); },
    get window() { return { ...win }; }, // { width, height, x, y }
    set left(pixels) { left = pixels; }
  };

  // --- rebuilding from captured snapshots ---
  const STRUCTURE = new Set(words('id type parentId children childCount truncated textSegments warnings absoluteBoundingBox componentPropertyDefinitions css mainComponent mainComponentId componentSetId'));
  function plant(raw, parent, mains) {
    if (!KINDS[raw.type] || ['DOCUMENT', 'PAGE'].includes(raw.type)) fail('fromRaw: cannot rebuild type ' + raw.type);
    const state = add(raw.type, {}, raw.id);
    if (raw.type === 'TEXT') state.autoRename = raw.name === raw.characters;
    state.props = { resolvedVariableModes: {} }; // only a handoff captures its value
    for (const [key, value] of Object.entries(raw)) {
      if (STRUCTURE.has(key)) continue;
      if (!KNOWN.node.has(key)) fail(`fromRaw: ${raw.type}.${key} is not modelled`);
      state.props[key] = value === 'MIXED' && !['name', 'characters'].includes(key) ? mixed : copy(value);
    }
    if (raw.componentPropertyDefinitions) state.definitions = copy(raw.componentPropertyDefinitions);
    if (raw.css) state.css = copy(raw.css);
    if (raw.type === 'INSTANCE') state.main = mains.has(raw.id) ? mains.get(raw.id) : raw.mainComponent && raw.mainComponent.id;
    if (RANGE.some(key => state.props[key] === mixed) && raw.textSegments) state.segments = raw.textSegments.map(({ start, end, ...values }) => ({ ...rangeOnly(copy(state.props)), ...rangeOnly(copy(values)), start, end }));
    for (const warning of raw.warnings || []) {
      const [, key, message] = warning.match(/^(\w+): ([\s\S]*)$/);
      Object.defineProperty(handle(raw.id), key, { configurable: true, get: () => fail(message) });
    }
    place(state, parent);
    for (const child of raw.children || []) if (!items.has(child.id)) plant(child, state, mains);
    // Children cut by depth or budget still count, so the rebuilt node reports the same childCount.
    for (let missing = (raw.childCount || 0) - (raw.children || []).length; missing > 0; missing--) place(add('RECTANGLE', { name: 'Not captured' }), state);
    return state;
  }
  function restore(raw, handoff) {
    const mains = new Map();
    const collect = node => { if (node.mainComponentId) mains.set(node.id, node.mainComponentId); (node.children || []).forEach(collect); };
    if (handoff) {
      [handoff.root, ...handoff.components].forEach(collect);
      if (handoff.document) live('0:0').props.name = handoff.document.name;
      for (const { id, type, ...props } of handoff.styles || []) add(type + '_STYLE', props, id);
      for (const { id, variableIds, ...props } of (handoff.variables || {}).collections || []) add('COLLECTION', props, id);
      for (const { id, ...props } of (handoff.variables || {}).variables || []) add('VARIABLE', props, id);
    }
    // Pages are not part of a snapshot; only their id is known, from parentId.
    const page = id => items.has(id) ? live(id) : place(add('PAGE', { name: 'Page ' + id }, id), live('0:0'));
    if (raw.parentId && raw.parentId !== current) { const id = raw.parentId; drop(live(current)); loadedPages.clear(); current = id; loadedPages.add(id); page(id); }
    const boxes = [[raw, live(current)], ...(handoff ? handoff.components : []).map(item => [item, page(item.parentId || current)])]
      .filter(([item]) => !items.has(item.id)).map(([item, parent]) => { plant(item, parent, mains); return item; });
    // Captured boxes win until something moves; set last because placing a node clears them.
    const keep = node => { if (node.absoluteBoundingBox !== undefined && items.has(node.id)) live(node.id).box = copy(node.absoluteBoundingBox); (node.children || []).forEach(keep); };
    boxes.forEach(keep);
    // A raw snapshot names the main component; one that was not captured has no page, like a component from a library.
    const name = node => { if (node.mainComponent && !items.has(node.mainComponent.id)) add('COMPONENT', { name: node.mainComponent.name }, node.mainComponent.id); (node.children || []).forEach(name); };
    name(raw);
    for (const instance of byKind('INSTANCE')) if (instance.main !== null && !items.has(instance.main)) instance.main = undefined;
    history = [copyItems(items)];
  }

  history = [copyItems(items)];
  // The person's side. What they finish ends the step a batch is in. A nudge was a step of its own in live Figma (fact 11); a test has to
  // hold also when it is one with the batch's changes so far (merged). A drag still held (pending) ends nothing: it goes with whatever is uncommitted.
  const by = {
    person(action, { merged = false, pending: held = false } = {}) { if (!merged && !held) commitUndo(); action(); if (!held) commitUndo(); },
    personUndo() { undoStep(); },
    personRedo() { if (redo.length) { history.push(redo.pop()); show(history.at(-1)); } }
  };
  return { fake: { figma, messages, ui, ...by, document: () => content(items) }, restore };
}

/**
 * options.dynamicPage (default true): false lifts the two dynamic-page refusals, a synchronous mainComponent read
 * and the children of a page that was not loaded.
 * options.undo: what figma.triggerUndo() does. 'works' (default) is what live Figma does; 'nothing' changes nothing; 'partial'
 * removes what the newest step created, puts plugin data back and leaves what it changed and deleted as it is.
 * options.modes (default 1): how many modes the plan allows in one collection, on a free account one.
 * fake.person(action, { merged, pending }) does something by hand, fake.personUndo() and fake.personRedo() are the person's Ctrl+Z and its Redo.
 * fake.document() gives the whole document as data, to compare before and after.
 */
export function createFake(options) { return build(options).fake; }

/**
 * Rebuilds a raw `get` answer as a document whose current page holds that node, with the captured ids.
 * options.handoff: the `handoff` answer for the same node ({ root, components, styles, variables, document }).
 * It supplies what a raw snapshot lacks: main components with their content, styles and variables. Other options go to createFake.
 */
export function fromRaw(rawSnapshot, { handoff, ...options } = {}) {
  const { fake, restore } = build(options);
  restore(rawSnapshot, handoff);
  return fake;
}

const PLUGIN = new vm.Script(readFileSync(new URL('../plugin/code.js', import.meta.url), 'utf8'), { filename: 'plugin/code.js' });
/**
 * Runs plugin/code.js against the fake. `run` sends one command as the panel would and returns its result.
 * `evaluate` runs source in the plugin's scope; its values belong to the vm realm, so clone them before deepEqual.
 * options.key is the content of the file manifest.json lists as ui.key. As the manifest lists several files, there
 * is no `__html__`.
 */
export function loadPlugin(fake, { key = '' } = {}) {
  const context = vm.createContext({ figma: fake.figma, __uiFiles__: guard({ main: '', key }, '__uiFiles__'), console, setTimeout, clearTimeout });
  const evaluate = source => vm.runInContext(source, context);
  PLUGIN.runInContext(context);
  let sequence = 0;
  return {
    evaluate,
    async run(command, id = 'run-' + ++sequence) {
      const before = fake.messages.length;
      await fake.ui.send({ type: 'command', id, command });
      const reply = fake.messages.slice(before).find(message => message.type === 'result' && message.id === id);
      if (!reply) fail('The plugin did not answer command ' + id);
      return reply.result;
    }
  };
}
