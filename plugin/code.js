/* Figma sandbox: intentionally plain JavaScript, no build step or arbitrary code execution. */
const NODE_PROPS = new Set(('name x y width height rotation visible locked opacity blendMode fills strokes strokeWeight strokeAlign strokeCap strokeJoin dashPattern cornerRadius topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius effects clipsContent layoutMode primaryAxisSizingMode counterAxisSizingMode primaryAxisAlignItems counterAxisAlignItems paddingTop paddingRight paddingBottom paddingLeft itemSpacing counterAxisSpacing layoutWrap layoutAlign layoutGrow layoutPositioning layoutSizingHorizontal layoutSizingVertical minWidth maxWidth minHeight maxHeight constraints characters fontName fontSize textAlignHorizontal textAlignVertical textAutoResize lineHeight letterSpacing paragraphSpacing paragraphIndent textCase textDecoration textStyleId fillStyleId strokeStyleId effectStyleId layoutGrids gridStyleId isMask maskType strokesIncludedInLayout itemReverseZIndex strokeTopWeight strokeRightWeight strokeBottomWeight strokeLeftWeight textTruncation maxLines hyperlink constrainProportions').split(' '));
const RANGE_PROPS = new Set('fontName fontSize fills textStyleId fillStyleId lineHeight letterSpacing textCase textDecoration hyperlink'.split(' '));
const COMBINE = { 'node.group': ['group', 1], 'node.flatten': ['flatten', 1], UNION: ['union', 2], SUBTRACT: ['subtract', 2], INTERSECT: ['intersect', 2], EXCLUDE: ['exclude', 2] };
const STYLE_PROPS = {
  PAINT: ['name', 'description', 'paints'],
  TEXT: ['name', 'description', 'fontName', 'fontSize', 'lineHeight', 'letterSpacing', 'paragraphSpacing', 'paragraphIndent', 'textCase', 'textDecoration'],
  EFFECT: ['name', 'description', 'effects'],
  GRID: ['name', 'description', 'layoutGrids']
};
const FACTORIES = { FRAME: 'createFrame', RECTANGLE: 'createRectangle', ELLIPSE: 'createEllipse', TEXT: 'createText', COMPONENT: 'createComponent', LINE: 'createLine', VECTOR: 'createVector', SECTION: 'createSection' };
const READ_OPS = new Set(['context', 'document', 'selection', 'get', 'tree', 'find', 'styles', 'variables', 'fonts', 'export', 'handoff']);
NODE_PROPS.add('componentPropertyReferences');
NODE_PROPS.add('isExposedInstance');
// A compact read leaves out a property that equals its entry here. '*' covers the types without their own entry.
// `undefined` means always shown: Figma gives a new node of that type another value than the usual one.
// A property without an entry is always shown too. skill/SKILL.md publishes this table; keep both the same.
const DEFAULTS = {
  visible: true, locked: false, opacity: 1, rotation: 0, blendMode: 'PASS_THROUGH', isMask: false, maskType: 'ALPHA', constrainProportions: false, effects: [],
  strokes: { '*': [], LINE: undefined, VECTOR: undefined }, strokeWeight: 1, strokeAlign: { '*': 'INSIDE', TEXT: 'OUTSIDE' }, strokeCap: 'NONE', strokeJoin: 'MITER',
  dashPattern: { '*': [], COMPONENT_SET: undefined }, cornerRadius: { '*': 0, COMPONENT_SET: undefined }, clipsContent: { '*': true, COMPONENT: false, INSTANCE: false },
  fillStyleId: '', strokeStyleId: '', effectStyleId: '', gridStyleId: '', textStyleId: '', layoutGrids: [],
  constraints: { horizontal: 'MIN', vertical: 'MIN' }, minWidth: null, maxWidth: null, minHeight: null, maxHeight: null,
  layoutMode: 'NONE', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'FIXED', primaryAxisAlignItems: 'MIN', counterAxisAlignItems: 'MIN',
  paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, itemSpacing: 0, counterAxisSpacing: 0, layoutWrap: 'NO_WRAP', strokesIncludedInLayout: true, itemReverseZIndex: false,
  layoutAlign: 'INHERIT', layoutGrow: 0, layoutPositioning: 'AUTO', layoutSizingHorizontal: { '*': 'FIXED', TEXT: 'HUG' }, layoutSizingVertical: { '*': 'FIXED', TEXT: 'HUG' },
  textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT', textTruncation: 'DISABLED', maxLines: null, hyperlink: null,
  lineHeight: { unit: 'AUTO' }, letterSpacing: { unit: 'PERCENT', value: 0 }, paragraphSpacing: 0, paragraphIndent: 0, textCase: 'ORIGINAL', textDecoration: 'NONE',
  componentPropertyReferences: { '*': null, COMPONENT: {} }, isExposedInstance: false, description: ''
};
const PAINT_DEFAULTS = { visible: true, opacity: 1, blendMode: 'NORMAL' };
// A part is left out when it equals its whole, whatever the whole is.
const WHOLE = { strokeTopWeight: 'strokeWeight', strokeRightWeight: 'strokeWeight', strokeBottomWeight: 'strokeWeight', strokeLeftWeight: 'strokeWeight', topLeftRadius: 'cornerRadius', topRightRadius: 'cornerRadius', bottomLeftRadius: 'cornerRadius', bottomRightRadius: 'cornerRadius' };
const PADDINGS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'];
const FIELDS = new Set([...NODE_PROPS, 'padding', 'parentId', 'component', 'componentProperties', 'componentPropertyDefinitions', 'variantProperties', 'boundVariables', 'absoluteBoundingBox', 'textSegments', 'childCount']);
function assert(condition, message) { if (!condition) throw new Error(message); }
function object(value, label) { assert(value && typeof value === 'object' && !Array.isArray(value), label + ' must be an object'); }
function required(value, label, maxLength) { assert(typeof value === 'string' && value.length > 0 && value.length <= (maxLength || 1000), label + ' must be a nonempty string'); return value; }
function id(value, context) {
  required(value, 'id');
  if (value[0] !== '$') return value;
  assert(context.refs[value.slice(1)], 'Unknown reference: ' + value);
  return context.refs[value.slice(1)];
}
function remember(ref, value, context) {
  if (ref !== undefined) {
    assert(typeof ref === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(ref), 'Invalid ref');
    assert(!context.refs[ref], 'Duplicate ref: ' + ref);
    context.refs[ref] = value.id;
  }
  return value;
}
async function node(value, context) {
  const result = await figma.getNodeByIdAsync(id(value, context));
  assert(result && !result.removed, 'Node not found: ' + value);
  return result;
}
/** For reads: loads the page of the node, which Figma does only for the pages that were opened. */
async function loadedNode(value, context) {
  const result = await node(value, context);
  let page = result;
  while (page && page.type !== 'PAGE') page = page.parent;
  if (page) await page.loadAsync();
  return result;
}
/** What a mutating operation returns: the id, or the compact node when the command says "return": "node". */
async function answer(value, command) { return command.return === 'node' ? compact(await snapshot(value, 0, { remaining: 0 })) : { id: value.id }; }
async function answers(values, command) {
  const results = [];
  for (const value of values) results.push(await answer(value, command));
  return results;
}
function color(value) {
  if (typeof value !== 'string') return value;
  assert(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value), 'Use #RRGGBB or #RRGGBBAA');
  return { r: parseInt(value.slice(1, 3), 16) / 255, g: parseInt(value.slice(3, 5), 16) / 255, b: parseInt(value.slice(5, 7), 16) / 255, a: value.length === 9 ? parseInt(value.slice(7, 9), 16) / 255 : 1 };
}
function paints(values) {
  assert(Array.isArray(values), 'paints/fills/strokes must be arrays');
  return values.map(paint => {
    if (paint.type !== 'SOLID' || typeof paint.color !== 'string') return paint;
    const c = color(paint.color);
    return Object.assign({}, paint, { color: { r: c.r, g: c.g, b: c.b }, opacity: (paint.opacity === undefined ? 1 : paint.opacity) * c.a });
  });
}
async function snapshot(value, depth, budget) {
  const result = { id: value.id, type: value.type, name: value.name };
  if (value.parent) result.parentId = value.parent.id;
  for (const key of [...NODE_PROPS, 'boundVariables', 'componentProperties', 'componentPropertyDefinitions', 'variantProperties', 'absoluteBoundingBox']) {
    if (key === 'componentPropertyDefinitions' && value.type === 'COMPONENT' && value.parent && value.parent.type === 'COMPONENT_SET') continue;
    if (key in value) {
      // A missing property reads as its default, so one that failed has to be named.
      try { result[key] = value[key]; }
      catch (error) { (result.warnings || (result.warnings = [])).push(key + ': ' + error.message); }
    }
  }
  if (value.type === 'INSTANCE') {
    try {
      const main = await value.getMainComponentAsync();
      result.mainComponent = main && { id: main.id, name: main.name };
    } catch (error) { (result.warnings || (result.warnings = [])).push('mainComponent: ' + error.message); }
  }
  if (value.type === 'TEXT' && [...RANGE_PROPS].some(k => result[k] === figma.mixed)) result.textSegments = value.getStyledTextSegments([...RANGE_PROPS]);
  if (value.type === 'PAGE') await value.loadAsync(); // Its children do not exist before that.
  if ('children' in value) {
    result.childCount = value.children.length;
    result.children = [];
    for (const child of value.children) {
      if (depth <= 0 || budget.remaining <= 0) break;
      budget.remaining--;
      result.children.push(await snapshot(child, depth - 1, budget));
    }
    result.truncated = result.children.length < result.childCount;
  }
  return JSON.parse(JSON.stringify(result, (_key, v) => typeof v === 'symbol' ? 'MIXED' : v));
}
const round = (value, scale) => Math.round(value * scale) / scale || 0; // never -0
function rounded(value, scale) {
  if (typeof value === 'number') return round(value, scale);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => rounded(item, scale));
  const result = {};
  for (const key of Object.keys(value)) result[key] = rounded(value[key], scale);
  return result;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function hex(c, opacity) {
  const alpha = c.a === undefined ? opacity : c.a;
  return '#' + [c.r, c.g, c.b].concat(alpha === undefined || alpha === 1 ? [] : alpha).map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function compactPaint(paint) {
  const solid = paint.type === 'SOLID', bound = Object.assign({}, paint.boundVariables);
  const result = solid ? { color: hex(paint.color, paint.opacity) } : { type: paint.type };
  if (bound.color) { result.var = bound.color.id; delete bound.color; }
  for (const key of Object.keys(paint)) {
    if (['type', 'color', 'boundVariables'].includes(key) || solid && key === 'opacity' || paint[key] === PAINT_DEFAULTS[key]) continue;
    if (key === 'gradientStops') result[key] = paint[key].map(stop => Object.assign({ position: round(stop.position, 1e6), color: hex(stop.color) }, stop.boundVariables && stop.boundVariables.color && { var: stop.boundVariables.color.id }));
    else result[key] = rounded(paint[key], key === 'opacity' ? 100 : 1e6);
  }
  if (Object.keys(bound).length) result.boundVariables = bound;
  return solid && Object.keys(result).length === 1 ? result.color : result;
}
function compactValue(key, value) {
  if ((key === 'fills' || key === 'strokes') && Array.isArray(value)) return value.map(compactPaint);
  // Measures get two decimals. Everything nested deeper (matrices, effects, grids) keeps six and its native, writable form.
  return rounded(value, typeof value === 'number' || key === 'lineHeight' || key === 'letterSpacing' ? 100 : 1e6);
}
function variableIds(value) {
  if (Array.isArray(value)) return value.length === 1 ? variableIds(value[0]) : value.map(variableIds);
  if (value.type === 'VARIABLE_ALIAS') return value.id;
  const result = {};
  for (const key of Object.keys(value)) result[key] = variableIds(value[key]);
  return result;
}
function defaultOf(key, type) {
  const entry = DEFAULTS[key];
  return entry && typeof entry === 'object' && '*' in entry ? entry[type in entry ? type : '*'] : entry;
}
/** The short form of a raw snapshot. `fields` picks properties by name and then shows them even at their default. */
function compact(raw, fields) {
  const result = { id: raw.id, type: raw.type, name: raw.name };
  const put = (key, value, informative) => { if (value !== undefined && (fields ? fields.includes(key) : informative)) result[key] = value; };
  const filled = value => !!value && Object.keys(value).length > 0;
  const folded = PADDINGS.every(side => side in raw); // One that could not be read keeps the others apart.
  put('parentId', raw.parentId, true);
  put('component', raw.mainComponent, true);
  for (const key of NODE_PROPS) {
    if (!(key in raw) || key === 'name') continue;
    if (key === 'paddingTop' && folded) {
      const [top, right, bottom, left] = PADDINGS.map(side => compactValue(side, raw[side]));
      put('padding', top !== bottom || right !== left ? [top, right, bottom, left] : top !== right ? [top, right] : top, PADDINGS.some(side => raw[side] !== DEFAULTS[side]));
    }
    put(key, compactValue(key, raw[key]), !(folded && PADDINGS.includes(key)) && !same(raw[key], key in WHOLE ? raw[WHOLE[key]] : defaultOf(key, raw.type)));
  }
  const bound = raw.boundVariables || {}, values = raw.componentProperties && {}, variables = {};
  for (const key of Object.keys(raw.componentProperties || {})) values[key] = raw.componentProperties[key].value;
  for (const key of Object.keys(bound)) {
    // Paints, effects and grids name their own variables.
    const shown = !fields && ['fills', 'strokes', 'effects', 'layoutGrids'].includes(key) && bound[key].every(alias => JSON.stringify(raw[key] || '').includes(JSON.stringify(alias.id)));
    if (!shown) variables[key] = variableIds(bound[key]);
  }
  put('componentProperties', values, filled(values));
  put('variantProperties', raw.variantProperties, filled(raw.variantProperties) && Object.keys(raw.variantProperties).some(key => !values || values[key] !== raw.variantProperties[key]));
  put('componentPropertyDefinitions', raw.componentPropertyDefinitions, filled(raw.componentPropertyDefinitions));
  put('boundVariables', variables, filled(variables));
  put('absoluteBoundingBox', rounded(raw.absoluteBoundingBox, 100), false);
  put('textSegments', raw.textSegments && raw.textSegments.map(segment => {
    const part = {};
    for (const key of Object.keys(segment)) if (fields || !same(segment[key], raw[key])) part[key] = compactValue(key, segment[key]);
    return part;
  }), true);
  // Structure stays whatever `fields` says: a node whose children were cut must not look like a leaf.
  put('childCount', raw.childCount, false);
  if (raw.truncated) { result.childCount = raw.childCount; result.truncated = true; }
  if (raw.warnings) result.warnings = raw.warnings;
  if (filled(raw.children)) result.children = raw.children.map(child => {
    const part = compact(child, fields);
    if (!fields) delete part.parentId;
    return part;
  });
  return result;
}
/** A test for "contains this part, in any letter case". Without a query everything passes. */
function contains(query, label) {
  if (query === undefined) return () => true;
  const part = required(query, label).toLowerCase();
  return value => value.toLowerCase().includes(part);
}
/** A name or text for a list; … at the end says it was cut. */
function clip(value, length) {
  const cut = Array.from(value).slice(0, length).join('');
  return cut.length < value.length ? cut + '…' : cut;
}
/** One quoted line, whatever the document holds: line separators and direction marks are escaped like control characters. */
function quoted(value, length) {
  return JSON.stringify(clip(value, length)).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
const variantSet = component => component.parent && component.parent.type === 'COMPONENT_SET' ? component.parent : null;
async function outlineLine(value, hiddenChildren) {
  const parts = [value.id, value.type, quoted(value.name, 80)];
  if ('width' in value) parts.push(round(value.width, 100) + '×' + round(value.height, 100));
  const direction = { HORIZONTAL: 'H', VERTICAL: 'V' }[value.layoutMode];
  if (direction) parts.push(direction);
  else if (value.layoutMode && value.layoutMode !== 'NONE') parts.push(value.layoutMode);
  if (direction && value.itemSpacing) parts.push('gap' + round(value.itemSpacing, 100));
  if (value.type === 'TEXT') parts.push(quoted(value.characters, 40));
  if (value.type === 'INSTANCE') {
    try {
      const main = await value.getMainComponentAsync(), set = variantSet(main);
      parts.push('→' + quoted((set ? set.name + '/' : '') + main.name, 80));
    } catch (_) { parts.push('→?'); } // Also when there is no main component any more.
  }
  if (value.visible === false) parts.push('hidden');
  if (hiddenChildren) parts.push('(+' + hiddenChildren + ')');
  return parts.join(' ');
}
async function outline(root, depth, maxNodes) {
  const top = { value: root, level: 0 }, items = [top];
  // Level by level, so a large first screen cannot use up the budget before its siblings are listed.
  for (const item of items) {
    if (item.value.type === 'PAGE') await item.value.loadAsync();
    const children = 'children' in item.value ? item.value.children : [];
    item.children = (item.level < depth ? children.slice(0, maxNodes - items.length) : []).map(value => ({ value, level: item.level + 1 }));
    item.hidden = children.length - item.children.length;
    items.push(...item.children);
  }
  const lines = [];
  const print = async item => {
    lines.push('  '.repeat(item.level) + await outlineLine(item.value, item.hidden));
    for (const child of item.children) await print(child);
  };
  await print(top);
  return { tree: lines.join('\n'), nodes: lines.length, truncated: items.some(item => item.hidden > 0) };
}
async function find(command, context) {
  const limit = command.limit === undefined ? 50 : command.limit;
  assert(Number.isInteger(limit) && limit >= 1 && limit <= 500, 'limit must be 1–500');
  assert(['name', 'type', 'text', 'component'].some(key => command[key] !== undefined), 'find needs name, type, text or component');
  const named = contains(command.name, 'name'), worded = contains(command.text, 'text');
  const type = command.type === undefined ? undefined : required(command.type, 'type').toUpperCase();
  const component = command.component === undefined ? undefined : id(command.component, context);
  if (component) {
    const source = await figma.getNodeByIdAsync(component); // null for a component of a library
    assert(!source || ['COMPONENT', 'COMPONENT_SET'].includes(source.type), 'component must be the ID of a component or component set');
  }
  const scope = command.in === undefined ? figma.currentPage : await loadedNode(command.in, context);
  assert('children' in scope, 'The node in "in" has no children to search');
  const matches = [], warnings = [];
  const fits = value => (!type || value.type === type) && named(value.name) && (command.text === undefined || value.type === 'TEXT' && worded(value.characters)) && (!component || value.type === 'INSTANCE');
  let truncated = false;
  for (const root of scope.type === 'DOCUMENT' ? scope.children : [scope]) {
    if (root.type === 'PAGE') await root.loadAsync();
    for (const value of root.findAll(fits)) {
      if (component) {
        try {
          const main = await value.getMainComponentAsync();
          if (!main || main.id !== component && (!variantSet(main) || main.parent.id !== component)) continue;
        } catch (error) { warnings.push(value.id + ' component: ' + error.message); continue; }
      }
      if (matches.length === limit) { truncated = true; break; }
      const path = [];
      for (let up = value.parent; up && up.id !== scope.id; up = up.parent) path.unshift(clip(up.name, 80));
      matches.push({ id: value.id, type: value.type, name: clip(value.name, 80), path: path.join(' > ') });
    }
    if (truncated) break;
  }
  return Object.assign({ matches, truncated }, warnings.length && { warnings });
}
async function loadFonts(target, fontName) {
  if (fontName) { await figma.loadFontAsync(fontName); return; }
  if (target.fontName === figma.mixed && target.type === 'TEXT') {
    const fonts = target.getRangeAllFontNames(0, target.characters.length);
    for (const font of fonts) await figma.loadFontAsync(font);
  } else if (target.fontName) await figma.loadFontAsync(target.fontName);
}
async function properties(target, props, context, allowed) {
  props = props || {};
  object(props, 'props');
  for (const key of Object.keys(props)) {
    assert(allowed.has(key), 'Unsupported property: ' + key);
    assert(key in target, target.type + ' does not support ' + key);
  }
  if (props.textStyleId !== undefined) await target.setTextStyleIdAsync(id(props.textStyleId, context));
  if ('fontName' in target) {
    await loadFonts(target, props.fontName);
    if (props.fontName) target.fontName = props.fontName;
  }
  if (props.width !== undefined || props.height !== undefined) {
    const width = props.width === undefined ? target.width : props.width;
    const height = props.height === undefined ? target.height : props.height;
    assert(Number.isFinite(width) && width >= 0.01 && Number.isFinite(height) && height >= 0.01, 'Dimensions must be finite and positive');
    if (target.type === 'SECTION') target.resizeWithoutConstraints(width, height);
    else target.resize(width, height);
  }
  // Apply layout and text in a stable order; JSON property order must not determine the result.
  const first = ['layoutMode', 'characters'];
  for (const key of first) if (props[key] !== undefined) target[key] = props[key];
  const last = ['textAutoResize', 'primaryAxisSizingMode', 'counterAxisSizingMode', 'layoutSizingHorizontal', 'layoutSizingVertical'];
  for (const key of Object.keys(props)) {
    if (['width', 'height', 'fontName', 'textStyleId'].concat(first, last).includes(key)) continue;
    if (['fillStyleId', 'strokeStyleId', 'effectStyleId', 'gridStyleId'].includes(key)) {
      await target['set' + key[0].toUpperCase() + key.slice(1) + 'Async'](props[key] === '' ? '' : id(props[key], context));
    } else target[key] = ['fills', 'strokes', 'paints'].includes(key) ? paints(props[key]) : props[key];
  }
  for (const key of last) if (props[key] !== undefined) target[key] = props[key];
}
async function create(spec, context, parent) {
  object(spec, 'node');
  assert(++context.created <= 500, 'At most 500 nodes per command');
  assert(Object.prototype.hasOwnProperty.call(FACTORIES, spec.kind), 'Unsupported node kind: ' + spec.kind);
  parent = parent || (spec.parentId ? await node(spec.parentId, context) : figma.currentPage);
  assert('appendChild' in parent && parent.type !== 'DOCUMENT', 'Invalid parent');
  const created = figma[FACTORIES[spec.kind]]();
  try {
    parent.appendChild(created);
    remember(spec.ref, created, context);
    await properties(created, spec.props, context, NODE_PROPS);
    if (spec.children !== undefined) {
      assert(Array.isArray(spec.children), 'children must be an array');
      assert('appendChild' in created, 'This node cannot contain children');
      for (const child of spec.children) await create(child, context, created);
    }
    return created;
  } catch (error) { created.remove(); throw error; }
}
/** Every local style with its native values. */
async function localStyles() {
  const data = [];
  for (const kind of Object.keys(STYLE_PROPS)) {
    const styles = await figma['getLocal' + { PAINT: 'Paint', TEXT: 'Text', EFFECT: 'Effect', GRID: 'Grid' }[kind] + 'StylesAsync']();
    for (const style of styles) {
      const entry = { id: style.id, type: style.type };
      for (const prop of STYLE_PROPS[kind]) entry[prop] = style[prop];
      data.push(entry);
    }
  }
  return data;
}
async function localVariables() { return { collections: (await figma.variables.getLocalVariableCollectionsAsync()).map(collectionInfo), variables: (await figma.variables.getLocalVariablesAsync()).map(variableInfo) }; }
/** A paint as style.upsert takes it: a solid colour is hex, a gradient or image keeps its native form. */
function writablePaint(paint) {
  const solid = paint.type === 'SOLID', result = {};
  for (const key of Object.keys(paint)) {
    if (paint[key] === PAINT_DEFAULTS[key] || solid && key === 'opacity' || key === 'boundVariables' && !Object.keys(paint[key]).length) continue;
    result[key] = solid && key === 'color' ? hex(paint.color, paint.opacity) : rounded(paint[key], 1e6);
  }
  return result;
}
function compactStyle(style) {
  const result = {};
  for (const key of Object.keys(style)) if (!same(style[key], DEFAULTS[key])) result[key] = key === 'paints' ? style.paints.map(writablePaint) : compactValue(key, style[key]);
  return result;
}
/** Values as variable.upsert takes them: a hex colour, { alias: id }, or the plain value. */
function compactVariable(variable) {
  const result = Object.assign({}, variable, { valuesByMode: {} });
  for (const modeId of Object.keys(variable.valuesByMode)) {
    const value = variable.valuesByMode[modeId];
    result.valuesByMode[modeId] = value && value.type === 'VARIABLE_ALIAS' ? { alias: value.id } : variable.resolvedType === 'COLOR' ? hex(value) : rounded(value, 1e6);
  }
  if (same(variable.scopes, ['ALL_SCOPES'])) delete result.scopes;
  return result;
}
function collectionInfo(c) { return { id: c.id, name: c.name, modes: c.modes, defaultModeId: c.defaultModeId, variableIds: c.variableIds }; }
function variableInfo(v) { return { id: v.id, name: v.name, resolvedType: v.resolvedType, variableCollectionId: v.variableCollectionId, valuesByMode: v.valuesByMode, scopes: v.scopes }; }
async function handoff(root, context, maxNodes) {
  const pending = new Map(), visited = new Set(), components = [], warnings = [];
  let count = 0;
  async function capture(value, depth) {
    assert(depth <= 64 && ++count <= maxNodes, 'Handoff exceeds node/depth limit; export a smaller frame');
    visited.add(value.id);
    const data = await snapshot(value, 0, { remaining: 0 });
    delete data.mainComponent; // The handoff package names it below.
    if (typeof value.getCSSAsync === 'function') {
      try { data.css = await value.getCSSAsync(); }
      catch (error) { warnings.push(value.id + ' CSS: ' + error.message); }
    }
    if (value.type === 'TEXT') {
      data.textSegments = value.getStyledTextSegments(['fontName', 'fontSize', 'fontWeight', 'textDecoration', 'textCase', 'lineHeight', 'letterSpacing', 'fills', 'textStyleId']);
    }
    if (value.type === 'INSTANCE') {
      const main = await value.getMainComponentAsync();
      if (main) {
        data.mainComponentId = main.id;
        const source = main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : main;
        data.componentSetId = source.type === 'COMPONENT_SET' ? source.id : null;
        pending.set(source.id, source);
      } else warnings.push(value.id + ': main component unavailable');
    }
    if ('resolvedVariableModes' in value) data.resolvedVariableModes = value.resolvedVariableModes;
    if ('children' in value) {
      data.children = [];
      for (const child of value.children) data.children.push(await capture(child, depth + 1));
      data.truncated = false;
    }
    return data;
  }
  const tree = await capture(root, 0);
  for (const source of pending.values()) {
    if (!visited.has(source.id)) components.push(await capture(source, 0));
  }
  const data = {
    version: 1,
    capturedAt: new Date().toISOString(),
    document: { name: figma.root.name },
    root: tree, components,
    styles: await localStyles(),
    variables: await localVariables(),
    nodeCount: count, warnings
  };
  // UTF-16 length times three bounds UTF-8 size, including the bridge envelope.
  assert(JSON.stringify(data).length * 3 < 7000000, 'Handoff too large; export a smaller frame');
  return data;
}
async function combine(command, context, [factory, minimum]) {
  assert(Array.isArray(command.nodeIds) && command.nodeIds.length >= minimum, 'nodeIds must list at least ' + minimum + ' node(s)');
  const nodes = [];
  for (const nodeId of command.nodeIds) {
    const target = await node(nodeId, context);
    assert(!['DOCUMENT', 'PAGE'].includes(target.type) && target.parent, 'Only scene nodes can be combined'); nodes.push(target);
  }
  assert(new Set(nodes.map(n => n.id)).size === nodes.length, 'Duplicate nodes');
  const parent = command.parentId ? await node(command.parentId, context) : nodes[0].parent;
  assert('appendChild' in parent && parent.type !== 'DOCUMENT', 'Invalid parent');
  if (command.index !== undefined) assert(Number.isInteger(command.index) && command.index >= 0 && command.index <= parent.children.length, 'Invalid child index');
  // Figma has already moved the sources; a later failure is covered by the command's Undo boundary.
  const result = figma[factory](nodes, parent, command.index);
  await properties(result, command.props, context, NODE_PROPS);
  return answer(remember(command.ref, result, context), command);
}
async function operation(command, context) {
  object(command, 'command');
  const brief = value => answer(value, command);
  switch (command.op) {
    case 'handoff': {
      const maxNodes = command.maxNodes === undefined ? 500 : command.maxNodes;
      assert(Number.isInteger(maxNodes) && maxNodes >= 1 && maxNodes <= 2000, 'maxNodes must be 1–2000');
      const root = await loadedNode(command.nodeId, context);
      assert(!['DOCUMENT', 'PAGE'].includes(root.type), 'Choose a frame or component for handoff');
      return handoff(root, context, maxNodes);
    }
    case 'context': return { document: figma.root.name, page: { id: figma.currentPage.id, name: figma.currentPage.name }, selection: figma.currentPage.selection.map(n => ({ id: n.id, type: n.type, name: n.name })) };
    case 'document': {
      const page = figma.currentPage, short = p => ({ id: p.id, name: p.name });
      const item = n => ({ id: n.id, type: n.type, name: n.name, x: round(n.x, 100), y: round(n.y, 100), width: round(n.width, 100), height: round(n.height, 100) });
      return { name: figma.root.name, page: short(page), pages: figma.root.children.map(short), selection: page.selection.map(item), nodes: page.children.slice(0, 200).map(item), truncated: page.children.length > 200 };
    }
    case 'selection': return (await Promise.all(figma.currentPage.selection.map(n => snapshot(n, 2, { remaining: 200 })))).map(raw => compact(raw));
    case 'get': {
      const depth = command.depth === undefined ? 2 : command.depth;
      assert(Number.isInteger(depth) && depth >= 0 && depth <= 5, 'depth must be 0–5');
      const { fields } = command;
      if (fields !== undefined) {
        assert(Array.isArray(fields) && fields.length > 0, 'fields must be a nonempty array of property names');
        for (const field of fields) assert(FIELDS.has(field), 'Unknown field: ' + field);
      }
      const raw = await snapshot(await loadedNode(command.nodeId, context), depth, { remaining: 500 });
      return command.raw === true ? raw : compact(raw, fields);
    }
    case 'tree': {
      const depth = command.depth === undefined ? 3 : command.depth, maxNodes = command.maxNodes === undefined ? 300 : command.maxNodes;
      assert(Number.isInteger(depth) && depth >= 0 && depth <= 20, 'depth must be 0–20');
      assert(Number.isInteger(maxNodes) && maxNodes >= 1 && maxNodes <= 2000, 'maxNodes must be 1–2000');
      return outline(command.nodeId === undefined ? figma.currentPage : await loadedNode(command.nodeId, context), depth, maxNodes);
    }
    case 'find': return find(command, context);
    case 'fonts': {
      assert(command.query !== undefined, 'fonts needs a query, a part of the family name: {"op":"fonts","query":"Inter"}');
      const wanted = contains(command.query, 'query'), families = new Map();
      for (const { fontName: { family, style } } of await figma.listAvailableFontsAsync()) {
        if (wanted(family)) families.set(family, (families.get(family) || []).concat(style));
      }
      return { families: [...families].slice(0, 100).map(([family, styles]) => ({ family, styles })), truncated: families.size > 100 };
    }
    case 'styles': {
      const wanted = contains(command.query, 'query');
      return (await localStyles()).filter(style => wanted(style.name)).map(compactStyle);
    }
    case 'variables': {
      const wanted = contains(command.query, 'query'), { collections, variables } = await localVariables();
      return {
        collections: collections.map(c => ({ id: c.id, name: c.name, modes: c.modes, defaultModeId: c.defaultModeId })), // each variable names its collection
        variables: variables.filter(variable => wanted(variable.name)).map(compactVariable)
      };
    }
    case 'node.create': return brief(await create(command, context));
    case 'image.create': {
      assert(Array.isArray(command.bytes) && command.bytes.length > 0 && command.bytes.length <= 1500000, 'Image must contain 1–1500000 bytes');
      assert(command.bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255), 'Invalid image bytes');
      const image = figma.createImage(new Uint8Array(command.bytes));
      const props = Object.assign({}, command.props || {}, { fills: [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }] });
      return brief(await create({ kind: 'RECTANGLE', parentId: command.parentId, ref: command.ref, props }, context));
    }
    case 'component.fromNode': {
      const target = await node(command.nodeId, context);
      assert(!['DOCUMENT', 'PAGE', 'COMPONENT', 'COMPONENT_SET'].includes(target.type), 'Choose a scene node that is not already a component');
      return brief(remember(command.ref, figma.createComponentFromNode(target), context));
    }
    case 'node.update': {
      const target = await node(command.nodeId, context);
      assert(target.type !== 'DOCUMENT' && target.type !== 'PAGE', 'Use page commands for pages');
      if (command.parentId) {
        const parent = await node(command.parentId, context);
        assert('appendChild' in parent && parent.type !== 'DOCUMENT', 'Invalid parent');
        if (command.index !== undefined) {
          assert(Number.isInteger(command.index) && command.index >= 0 && command.index <= parent.children.length, 'Invalid child index');
          parent.insertChild(command.index, target);
        } else parent.appendChild(target);
      } else assert(command.index === undefined, 'index requires parentId');
      await properties(target, command.props, context, NODE_PROPS);
      return brief(target);
    }
    case 'node.delete': {
      assert(command.confirm === true, 'node.delete requires confirm: true');
      const target = await node(command.nodeId, context);
      assert(!['DOCUMENT', 'PAGE'].includes(target.type), 'Cannot delete a document or page');
      const result = await brief(target); target.remove(); return result;
    }
    case 'node.clone': {
      const original = await node(command.nodeId, context);
      assert('clone' in original && !['DOCUMENT', 'PAGE'].includes(original.type), 'Cannot clone this node');
      const clone = original.clone();
      try {
        if (command.parentId) (await node(command.parentId, context)).appendChild(clone);
        await properties(clone, command.props, context, NODE_PROPS);
        return await brief(remember(command.ref, clone, context));
      } catch (error) { clone.remove(); throw error; }
    }
    case 'component.instance': {
      const component = await node(command.componentId, context);
      assert(component.type === 'COMPONENT', 'Expected a COMPONENT');
      const instance = component.createInstance();
      try {
        (command.parentId ? await node(command.parentId, context) : figma.currentPage).appendChild(instance);
        await properties(instance, command.props, context, NODE_PROPS);
        if (command.componentProperties) instance.setProperties(command.componentProperties);
        return await brief(remember(command.ref, instance, context));
      } catch (error) { instance.remove(); throw error; }
    }
    case 'component.variants': {
      assert(Array.isArray(command.componentIds) && command.componentIds.length >= 2, 'At least two components required');
      const components = [];
      for (const componentId of command.componentIds) {
        const component = await node(componentId, context);
        assert(component.type === 'COMPONENT', 'Expected a COMPONENT'); components.push(component);
      }
      assert(new Set(components.map(c => c.id)).size === components.length, 'Duplicate components');
      const parent = command.parentId ? await node(command.parentId, context) : figma.currentPage;
      const set = figma.combineAsVariants(components, parent);
      await properties(set, command.props, context, NODE_PROPS);
      return brief(remember(command.ref, set, context));
    }
    case 'component.property': {
      const component = await node(command.nodeId, context);
      assert(['COMPONENT', 'COMPONENT_SET'].includes(component.type), 'Expected component or component set');
      const propertyName = component.addComponentProperty(required(command.name, 'name'), command.type, command.defaultValue);
      return Object.assign(await brief(component), { propertyName });
    }
    case 'instance.properties': {
      const instance = await node(command.nodeId, context);
      assert(instance.type === 'INSTANCE', 'Expected instance'); object(command.properties, 'properties');
      instance.setProperties(command.properties); return brief(instance);
    }
    case 'style.upsert': {
      assert(Object.prototype.hasOwnProperty.call(STYLE_PROPS, command.kind), 'Invalid style kind');
      required(command.name, 'name');
      const label = { PAINT: 'Paint', TEXT: 'Text', EFFECT: 'Effect', GRID: 'Grid' }[command.kind];
      const matches = (await figma['getLocal' + label + 'StylesAsync']()).filter(s => s.name === command.name);
      assert(matches.length <= 1, 'Ambiguous style name: ' + command.name);
      const style = matches[0] || figma['create' + label + 'Style']();
      try {
        await properties(style, Object.assign({}, command.props || {}, { name: command.name }), context, new Set(STYLE_PROPS[command.kind]));
        remember(command.ref, style, context); return { id: style.id };
      } catch (error) { if (!matches.length) style.remove(); throw error; }
    }
    case 'collection.upsert': {
      required(command.name, 'name');
      // Starter-compatible default: use the collection's single existing mode.
      const matches = (await figma.variables.getLocalVariableCollectionsAsync()).filter(c => c.name === command.name);
      assert(matches.length <= 1, 'Ambiguous collection name');
      const collection = matches[0] || figma.variables.createVariableCollection(command.name);
      try {
        if (command.modeName) collection.renameMode(collection.defaultModeId, required(command.modeName, 'modeName'));
        remember(command.ref, collection, context); return { id: collection.id };
      } catch (error) { if (!matches.length) collection.remove(); throw error; }
    }
    case 'variable.upsert': {
      required(command.name, 'name');
      assert(['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'].includes(command.type), 'Invalid variable type');
      const collection = await figma.variables.getVariableCollectionByIdAsync(id(command.collectionId, context));
      assert(collection, 'Collection not found');
      const matches = (await figma.variables.getLocalVariablesAsync()).filter(v => v.variableCollectionId === collection.id && v.name === command.name);
      assert(matches.length <= 1, 'Ambiguous variable name');
      assert(!matches.length || matches[0].resolvedType === command.type, 'Existing variable has another type');
      const variable = matches[0] || figma.variables.createVariable(command.name, collection, command.type);
      try {
        let value = command.value;
        if (value && typeof value === 'object' && value.alias) {
          const alias = await figma.variables.getVariableByIdAsync(id(value.alias, context));
          assert(alias && alias.resolvedType === command.type, 'Alias must reference a variable of the same type');
          value = figma.variables.createVariableAlias(alias);
        } else if (command.type === 'COLOR') value = color(value);
        const modeId = command.modeId || collection.defaultModeId;
        assert(collection.modes.some(m => m.modeId === modeId), 'Mode not found');
        variable.setValueForMode(modeId, value);
        if (command.scopes) variable.scopes = command.scopes;
        remember(command.ref, variable, context); return { id: variable.id };
      } catch (error) { if (!matches.length) variable.remove(); throw error; }
    }
    case 'variable.bind': {
      const target = await node(command.nodeId, context);
      const variable = command.variableId === null ? null : await figma.variables.getVariableByIdAsync(id(command.variableId, context));
      assert(command.variableId === null || variable, 'Variable not found');
      if (['fills', 'strokes'].includes(command.field)) {
        const values = target[command.field];
        const index = command.index === undefined ? 0 : command.index;
        assert(Array.isArray(values) && Number.isInteger(index) && values[index] && values[index].type === 'SOLID', 'Binding requires a solid paint');
        target[command.field] = values.map((p, i) => i === index ? figma.variables.setBoundVariableForPaint(p, 'color', variable) : p);
      } else {
        if (target.type === 'TEXT') await loadFonts(target);
        target.setBoundVariable(required(command.field, 'field'), variable);
      }
      return brief(target);
    }
    case 'page.create': {
      const page = figma.createPage();
      try { page.name = required(command.name, 'name'); await figma.setCurrentPageAsync(page); return await brief(remember(command.ref, page, context)); }
      catch (error) { page.remove(); throw error; }
    }
    case 'page.set': {
      const page = await node(command.nodeId, context); assert(page.type === 'PAGE', 'Expected page');
      await figma.setCurrentPageAsync(page); return brief(page);
    }
    case 'selection.set': {
      assert(Array.isArray(command.nodeIds), 'nodeIds must be an array');
      const nodes = [];
      for (const nodeId of command.nodeIds) nodes.push(await node(nodeId, context));
      figma.currentPage.selection = nodes;
      if (nodes.length && command.zoom !== false) figma.viewport.scrollAndZoomIntoView(nodes);
      return command.return === 'node' ? answers(nodes, command) : { ids: nodes.map(n => n.id) };
    }
    case 'node.group': case 'node.flatten': return combine(command, context, COMBINE[command.op]);
    case 'node.boolean': {
      assert(Object.prototype.hasOwnProperty.call(COMBINE, command.operation) && !String(command.operation).startsWith('node.'), 'operation must be UNION, SUBTRACT, INTERSECT or EXCLUDE');
      return combine(command, context, COMBINE[command.operation]);
    }
    case 'node.ungroup': {
      const target = await node(command.nodeId, context);
      assert('children' in target && !['DOCUMENT', 'PAGE', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE'].includes(target.type), 'Ungroup a GROUP, FRAME or BOOLEAN_OPERATION');
      const { id: groupId } = target, children = figma.ungroup(target);
      return command.return === 'node' ? answers(children, command) : { id: groupId, childIds: children.map(n => n.id) };
    }
    case 'text.range': {
      const target = await node(command.nodeId, context);
      assert(target.type === 'TEXT', 'Expected a TEXT node');
      assert(Array.isArray(command.ranges) && command.ranges.length > 0 && command.ranges.length <= 200, 'Supply 1–200 ranges');
      await loadFonts(target);
      for (const range of command.ranges) {
        object(range, 'range');
        const { start, end } = range;
        assert(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= target.characters.length, 'Range must satisfy 0 <= start < end <= text length');
        const keys = Object.keys(range).filter(k => k !== 'start' && k !== 'end').sort((a, b) => (b === 'fontName') - (a === 'fontName'));
        for (const key of keys) {
          assert(RANGE_PROPS.has(key), 'Unsupported range property: ' + key);
          const setter = 'setRange' + key[0].toUpperCase() + key.slice(1);
          if (key.endsWith('StyleId')) await target[setter + 'Async'](start, end, id(range[key], context));
          else {
            if (key === 'fontName') await figma.loadFontAsync(range[key]);
            target[setter](start, end, key === 'fills' ? paints(range[key]) : range[key]);
          }
        }
      }
      return brief(target);
    }
    case 'svg.create': {
      required(command.svg, 'svg', 1000000);
      const svg = figma.createNodeFromSvg(command.svg);
      try {
        if (command.parentId) (await node(command.parentId, context)).appendChild(svg);
        await properties(svg, command.props, context, NODE_PROPS);
        return await brief(remember(command.ref, svg, context));
      } catch (error) { svg.remove(); throw error; }
    }
    case 'export': {
      const target = await loadedNode(command.nodeId, context);
      assert(['PNG', 'SVG'].includes(command.format || 'PNG'), 'Only PNG and SVG supported');
      const scale = command.scale === undefined ? 1 : command.scale;
      assert(Number.isFinite(scale) && scale >= 0.1 && scale <= 4, 'scale must be 0.1–4');
      const options = command.format === 'SVG' ? { format: 'SVG' } : { format: 'PNG', constraint: { type: 'SCALE', value: scale } };
      const bytes = await target.exportAsync(options);
      assert(bytes.length <= 1500000, 'Export too large for bridge; export a smaller frame or lower scale');
      return { format: options.format, bytes: Array.from(bytes) };
    }
    default: throw new Error('Unknown operation: ' + command.op);
  }
}
async function execute(command) {
  const context = { refs: Object.create(null), created: 0 };
  const results = [];
  let index = 0, mutating = false;
  try {
    object(command, 'command');
    const commands = command.op === 'batch' ? command.commands : [command];
    assert(Array.isArray(commands) && commands.length > 0 && commands.length <= 200, 'Supply 1–200 commands');
    for (const item of commands) { object(item, 'command'); required(item.op, 'op'); assert(item.op !== 'batch', 'Nested batches are unsupported'); assert(item.return === undefined || item.return === 'node', 'return can only be "node"'); }
    mutating = commands.some(c => !READ_OPS.has(c.op));
    if (mutating) figma.commitUndo();
    for (; index < commands.length; index++) results.push(await operation(commands[index], context));
    return { ok: true, data: command.op === 'batch' ? results : results[0], refs: context.refs };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error), failedIndex: index, completed: results, refs: context.refs, mayHaveChanges: mutating, recovery: mutating ? 'Batch stopped. Inspect the document before retrying. Figma Undo can revert the command.' : undefined };
  } finally { if (mutating) figma.commitUndo(); }
}

figma.showUI(__uiFiles__.main, { width: 360, height: 460, themeColors: true });
// 0.2.0 kept the connection key here.
figma.clientStorage.deleteAsync('design-bridge-token').catch(() => { /* Nothing to delete, or storage is unavailable. */ });
// The bridge writes the key to the file that manifest.json lists as ui.key. Anything else in it is never sent on.
function connectionKey() {
  const key = String(__uiFiles__.key || '').trim(); // trim also removes a BOM
  return /^[a-f0-9]{64}$/.test(key) ? key : '';
}
let busy = false;
const completed = new Map();
function sendContext() {
  figma.ui.postMessage({ type: 'context', document: figma.root.name, page: figma.currentPage.name, selection: figma.currentPage.selection.length });
}
figma.ui.onmessage = async message => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'ready') {
    sendContext();
    figma.ui.postMessage({ type: 'settings', token: connectionKey() });
  } else if (message.type === 'command') {
    if (typeof message.id !== 'string' || message.id.length > 100) return;
    if (completed.has(message.id)) { figma.ui.postMessage({ type: 'result', id: message.id, result: completed.get(message.id) }); return; }
    if (busy) { figma.ui.postMessage({ type: 'result', id: message.id, result: { ok: false, error: 'Plugin is busy' } }); return; }
    busy = true;
    try {
      const result = await execute(message.command);
      completed.set(message.id, result);
      if (completed.size > 20) completed.delete(completed.keys().next().value);
      figma.ui.postMessage({ type: 'result', id: message.id, result });
      sendContext();
    } finally { busy = false; }
  }
};
figma.on('selectionchange', sendContext);
figma.on('currentpagechange', sendContext);
