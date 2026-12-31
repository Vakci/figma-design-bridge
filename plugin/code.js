/* Figma sandbox: intentionally plain JavaScript, no build step or arbitrary code execution. */
const NODE_PROPS = new Set(('name x y width height rotation visible locked opacity blendMode fills strokes strokeWeight strokeAlign strokeCap strokeJoin dashPattern cornerRadius topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius effects clipsContent layoutMode primaryAxisSizingMode counterAxisSizingMode primaryAxisAlignItems counterAxisAlignItems paddingTop paddingRight paddingBottom paddingLeft itemSpacing counterAxisSpacing layoutWrap layoutAlign layoutGrow layoutPositioning layoutSizingHorizontal layoutSizingVertical minWidth maxWidth minHeight maxHeight constraints characters fontName fontSize textAlignHorizontal textAlignVertical textAutoResize lineHeight letterSpacing paragraphSpacing paragraphIndent textCase textDecoration textStyleId fillStyleId strokeStyleId effectStyleId layoutGrids gridStyleId isMask maskType strokesIncludedInLayout itemReverseZIndex strokeTopWeight strokeRightWeight strokeBottomWeight strokeLeftWeight textTruncation maxLines hyperlink constrainProportions cornerSmoothing strokeMiterLimit overflowDirection counterAxisAlignContent exportSettings description pointCount innerRadius arcData vectorPaths').split(' '));
const RANGE_PROPS = new Set('fontName fontSize fills textStyleId fillStyleId lineHeight letterSpacing textCase textDecoration hyperlink'.split(' '));
const COMBINE = { 'node.group': 'group', 'node.flatten': 'flatten', UNION: 'union', SUBTRACT: 'subtract', INTERSECT: 'intersect', EXCLUDE: 'exclude' };
const FONT_PROPS = 'fontName fontSize lineHeight letterSpacing paragraphSpacing paragraphIndent textCase textDecoration'.split(' ');
const STYLE_PROPS = {
  PAINT: ['name', 'description', 'paints'],
  TEXT: ['name', 'description', ...FONT_PROPS],
  EFFECT: ['name', 'description', 'effects'],
  GRID: ['name', 'description', 'layoutGrids']
};
const STYLE_LABELS = { PAINT: 'Paint', TEXT: 'Text', EFFECT: 'Effect', GRID: 'Grid' };
const MAX_BYTES = 5000000; // Of one image, and of all `data` in one answer: as base64 it has to fit the 8 MiB body of a request.
const MAX_ANSWER = 8000000; // Of everything one answer holds, in UTF-8. The rest of the 8 MiB is for the envelope, an error and its leftovers.
const FACTORIES = { FRAME: 'createFrame', RECTANGLE: 'createRectangle', ELLIPSE: 'createEllipse', TEXT: 'createText', COMPONENT: 'createComponent', LINE: 'createLine', VECTOR: 'createVector', SECTION: 'createSection', POLYGON: 'createPolygon', STAR: 'createStar' };
const READ_OPS = new Set(['context', 'document', 'selection', 'get', 'tree', 'find', 'colors', 'palette', 'styles', 'variables', 'fonts', 'export', 'image.get', 'handoff']);
const ATOMIC_DEFAULT = false; // Whether a failed batch is taken back when the command does not say. Off: in live Figma a rollback also took back a drag the person was still holding.
// What an atomic batch reads before it starts, to compare after an undo.
const RECORD_LIMIT = 2000; // Nodes; an object with more below it than that is reported as unchecked.
const LEAVES_NODES = new Set(['node.clone', 'component.instance', 'selection.set', 'page.set']); // Mutating, but the nodes they name stay as they are.
const NOT_BELOW = new Set('name visible locked opacity blendMode fills strokes effects fillStyleId strokeStyleId effectStyleId'.split(' ')); // Props that change nothing below the node.
// Mutating operations on something else than a layer: the kind of object, and the field with its ID.
const BY_ID = {
  'style.upsert': ['style', 'id'], 'style.delete': ['style', 'styleId'], 'variable.upsert': ['variable', 'id'], 'variable.delete': ['variable', 'variableId'],
  'collection.upsert': ['collection', 'id'], 'collection.mode': ['collection', 'collectionId'], 'collection.delete': ['collection', 'collectionId'], 'page.update': ['page', 'nodeId']
};
const HELD_BY_CHILDREN = ['GROUP', 'BOOLEAN_OPERATION', 'COMPONENT_SET']; // Follow their children, and go with the last one.
NODE_PROPS.add('componentPropertyReferences');
NODE_PROPS.add('isExposedInstance');
// A compact read leaves out a property that equals its entry here. '*' covers the types without their own entry.
// `undefined` means always shown: Figma gives a new node of that type another value than the usual one.
// A property without an entry is always shown too. skill/SKILL.md publishes this table; keep both the same.
const DEFAULTS = {
  visible: true, locked: false, opacity: 1, rotation: 0, blendMode: 'PASS_THROUGH', isMask: false, maskType: 'ALPHA', constrainProportions: false, effects: [],
  strokes: { '*': [], LINE: undefined, VECTOR: undefined }, strokeWeight: 1, strokeAlign: { '*': 'INSIDE', TEXT: 'OUTSIDE', LINE: 'CENTER', VECTOR: 'CENTER' }, strokeCap: 'NONE', strokeJoin: 'MITER',
  dashPattern: { '*': [], COMPONENT_SET: undefined }, cornerRadius: { '*': 0, COMPONENT_SET: undefined }, clipsContent: { '*': true, COMPONENT: false, INSTANCE: false },
  fillStyleId: '', strokeStyleId: '', effectStyleId: '', gridStyleId: '', textStyleId: '', layoutGrids: [],
  constraints: { horizontal: 'MIN', vertical: 'MIN' }, minWidth: null, maxWidth: null, minHeight: null, maxHeight: null,
  layoutMode: 'NONE', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'FIXED', primaryAxisAlignItems: 'MIN', counterAxisAlignItems: 'MIN',
  paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, itemSpacing: 0, counterAxisSpacing: 0, layoutWrap: 'NO_WRAP', strokesIncludedInLayout: true, itemReverseZIndex: false,
  layoutAlign: 'INHERIT', layoutGrow: 0, layoutPositioning: 'AUTO', layoutSizingHorizontal: { '*': 'FIXED', TEXT: 'HUG' }, layoutSizingVertical: { '*': 'FIXED', TEXT: 'HUG' },
  textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT', textTruncation: 'DISABLED', maxLines: null, hyperlink: null,
  lineHeight: { unit: 'AUTO' }, letterSpacing: { unit: 'PERCENT', value: 0 }, paragraphSpacing: 0, paragraphIndent: 0, textCase: 'ORIGINAL', textDecoration: 'NONE',
  componentPropertyReferences: { '*': null, COMPONENT: {} }, isExposedInstance: false, description: '',
  cornerSmoothing: 0, strokeMiterLimit: 4, overflowDirection: 'NONE', counterAxisAlignContent: 'AUTO', exportSettings: [], arcData: { startingAngle: 0, endingAngle: 6.2831854820251465, innerRadius: 0 }
};
// A raw read and a handoff list every property, but these only when they are set: hardly any node uses them.
const RARE = ['cornerSmoothing', 'strokeMiterLimit', 'overflowDirection', 'counterAxisAlignContent', 'exportSettings', 'description', 'arcData'];
const PAINT_DEFAULTS = { visible: true, opacity: 1, blendMode: 'NORMAL' };
// A part is left out when it equals its whole, whatever the whole is.
const WHOLE = { strokeTopWeight: 'strokeWeight', strokeRightWeight: 'strokeWeight', strokeBottomWeight: 'strokeWeight', strokeLeftWeight: 'strokeWeight', topLeftRadius: 'cornerRadius', topRightRadius: 'cornerRadius', bottomLeftRadius: 'cornerRadius', bottomRightRadius: 'cornerRadius' };
const PADDINGS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'];
const partsOf = whole => Object.keys(WHOLE).filter(part => WHOLE[part] === whole);
const PAINT_PROPS = ['fills', 'strokes', 'paints'];
const FONT_BINDINGS = ['fontFamily', 'fontStyle', 'fontWeight']; // Parts of fontName, which only a variable can set.
const NODE_INPUT = new Set([...NODE_PROPS, 'padding']);
const RANGE_INPUT = new Set(['start', 'end', 'characters', ...RANGE_PROPS]);
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const FIELDS = new Set([...NODE_INPUT, 'parentId', 'component', 'componentProperties', 'componentPropertyDefinitions', 'variantProperties', 'boundVariables', 'absoluteBoundingBox', 'textSegments', 'childCount']);
// The kinds of new nodes that have these properties, as a fresh node of each kind showed in live Figma (test/fixtures/fresh-nodes-raw.json).
// Only for the kinds in CAPTURED: about the others, and about a property that is not listed, nothing is known.
const CAPTURED = ['FRAME', 'COMPONENT', 'RECTANGLE', 'ELLIPSE', 'TEXT', 'LINE', 'VECTOR', 'SECTION'];
const ONLY_ON = [
  ['FRAME COMPONENT', 'clipsContent layoutMode primaryAxisSizingMode counterAxisSizingMode primaryAxisAlignItems counterAxisAlignItems paddingTop paddingRight paddingBottom paddingLeft itemSpacing counterAxisSpacing layoutWrap layoutGrids gridStyleId strokesIncludedInLayout itemReverseZIndex'],
  ['TEXT', 'characters fontName fontSize textAlignHorizontal textAlignVertical textAutoResize lineHeight letterSpacing paragraphSpacing paragraphIndent textCase textDecoration textStyleId textTruncation maxLines hyperlink'],
  ['FRAME COMPONENT RECTANGLE ELLIPSE TEXT LINE VECTOR', 'rotation opacity blendMode strokeCap effects effectStyleId layoutAlign layoutGrow layoutPositioning layoutSizingHorizontal layoutSizingVertical minWidth maxWidth minHeight maxHeight constraints isMask maskType constrainProportions'],
  ['FRAME COMPONENT RECTANGLE ELLIPSE VECTOR SECTION', 'cornerRadius'], ['FRAME COMPONENT RECTANGLE SECTION', 'topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius'],
  ['FRAME COMPONENT RECTANGLE', 'strokeTopWeight strokeRightWeight strokeBottomWeight strokeLeftWeight'], ['', 'isExposedInstance']
].map(pair => pair.map(names => names.split(' ')));
const lacks = (kind, key) => CAPTURED.includes(kind) && ONLY_ON.some(([kinds, keys]) => keys.includes(key) && !kinds.includes(kind));
const HOLDERS = ['FRAME', 'COMPONENT', 'SECTION']; // The kinds of new nodes that take children.
const range = (min, max) => ({ min, max }), flag = [undefined, true, false];
// The harmonies of palette: where their colours stand on the wheel, in degrees from the base. See harmonies().
const HARMONIES = { monochromatic: [0], analogous: [0, 30, -30], complementary: [0, 180], 'split-complementary': [0, 150, 210], triad: [0, 120, 240], square: [0, 90, 180, 270] };
// Every field of every operation; validate() refuses any other. Field → an ID ('id'; 'id?' may be missing), a nonempty 'text', an 'object', any 'value',
// a list of at least that many IDs (a number), one of the listed values (an array), an optional whole number in a range, or a form with its own check.
// '-': nothing to check here, or another field's form does it.
const MADE = { parentId: 'id?', props: 'props', ref: 'ref' }, COMBINED = Object.assign({ nodeIds: 1, index: range(0) }, MADE);
const SPEC = { kind: '-', props: '-', ref: 'node', children: '-' }; // Of a node to create, also inside `children`.
const OPERATIONS = {
  context: {}, document: {}, selection: {}, styles: { query: 'text?' }, variables: { query: 'text?' }, fonts: { query: 'text' },
  tree: { nodeId: 'id?', depth: range(0, 20), maxNodes: range(1, 2000) },
  find: { name: 'filter', type: 'text?', text: 'text?', component: 'main', in: 'id?', limit: range(1, 500) },
  get: { nodeId: 'id', depth: range(0, 5), fields: 'fields', raw: flag }, colors: { nodeId: 'id', maxNodes: range(1, 5000), hex: 'hex' },
  palette: { harmony: [undefined, true, ...Object.keys(HARMONIES)], base: 'base', nodeId: 'id?', data: 'image|nodeId', count: range(1, 16), points: 'points' },
  export: { nodeId: 'id', format: [undefined, 'PNG', 'JPG', 'SVG', 'PDF'], scale: 'scale', max: 'max' },
  'image.get': { nodeId: 'id', index: range(0) }, handoff: { nodeId: 'id', maxNodes: range(1, 2000) },
  'node.create': Object.assign({ parentId: 'id?' }, SPEC),
  'node.update': { nodeId: 'id', parentId: 'id?', index: 'place', props: 'props' },
  'node.delete': { nodeId: 'id', confirm: [true] },
  'node.clone': Object.assign({ nodeId: 'id' }, MADE),
  'node.group': COMBINED, 'node.flatten': COMBINED,
  'node.boolean': Object.assign({}, COMBINED, { nodeIds: 2, operation: ['UNION', 'SUBTRACT', 'INTERSECT', 'EXCLUDE'] }),
  'node.ungroup': { nodeId: 'id' },
  'image.create': Object.assign({ data: 'image', scaleMode: 'text?' }, MADE),
  'svg.create': Object.assign({ svg: 'text' }, MADE),
  'text.range': { nodeId: 'id', ranges: 'ranges' },
  'component.fromNode': { nodeId: 'id', ref: 'ref' },
  'component.instance': Object.assign({ componentId: 'id', variant: 'variant', componentProperties: '-' }, MADE),
  'component.variants': Object.assign({ componentIds: 2 }, MADE),
  'component.property': { nodeId: 'id', name: 'text', type: 'text', defaultValue: '-' },
  'component.property.update': { nodeId: 'id', propertyName: 'text', name: 'name|defaultValue', defaultValue: '-' },
  'component.property.delete': { nodeId: 'id', propertyName: 'text', confirm: [true] },
  'instance.properties': { nodeId: 'id', properties: 'object' },
  'instance.swap': { nodeId: 'id', componentId: 'id', variant: 'variant' },
  'instance.detach': { nodeId: 'id', ref: 'ref' },
  'style.upsert': { id: 'id?', kind: Object.keys(STYLE_PROPS), name: 'text', props: 'props', ref: 'ref' },
  'style.delete': { styleId: 'id', confirm: [true] },
  'collection.upsert': { id: 'id?', name: 'text', modeName: 'text?', ref: 'ref' },
  'collection.mode': { collectionId: 'id', name: 'text', modeId: 'text?' },
  'collection.delete': { collectionId: 'id', confirm: [true] },
  'variable.upsert': { id: 'id?', collectionId: 'id', name: 'text', type: ['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'], values: 'values', value: 'variable', modeId: 'text?', scopes: '-', description: 'string?', codeSyntax: 'codeSyntax', ref: 'ref' },
  'variable.delete': { variableId: 'id', confirm: [true] },
  'variable.bind': { nodeId: 'id', field: 'text', variableId: 'id|null', index: range(0) },
  'page.create': { name: 'text', ref: 'ref' }, 'page.update': { nodeId: 'id', name: 'text' }, 'page.set': { nodeId: 'id' }, 'selection.set': { nodeIds: 0, zoom: flag }
};
const ID_OF = { styleId: 'style', variableId: 'variable', collectionId: 'collection' }; // What a field with an ID names, when it is not a node.
const PLATFORMS = ['WEB', 'ANDROID', 'iOS']; // Of a variable's codeSyntax.
function assert(condition, message) { if (!condition) throw new Error(message); }
function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
function required(value, label, maxLength) { assert(typeof value === 'string' && value.length > 0 && value.length <= (maxLength || 1000), label + ' must be a nonempty string'); return value; }
function id(value, context) {
  required(value, 'id');
  if (value[0] !== '$') return value;
  assert(context.refs[value.slice(1)], 'Unknown reference: ' + value);
  return context.refs[value.slice(1)];
}
function remember(ref, value, context) {
  if (ref !== undefined) { context.refs[ref] = value.id; context.size += wireSize([ref, value.id]); }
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
function checkIndex(index, parent) { assert(Number.isInteger(index) && index >= 0 && index <= parent.children.length, 'Invalid child index'); }
async function parentNode(value, context) {
  const parent = await loadedNode(value, context);
  assert('appendChild' in parent && parent.type !== 'DOCUMENT', 'Invalid parent');
  return parent;
}
async function variableOf(value, context) {
  const variable = await figma.variables.getVariableByIdAsync(id(value, context));
  assert(variable, 'Variable not found: ' + value);
  return variable;
}
async function styleOf(value, context) {
  const style = await figma.getStyleByIdAsync(id(value, context));
  assert(style, 'Style not found: ' + value);
  return style;
}
async function collectionOf(value, context) {
  const collection = await figma.variables.getVariableCollectionByIdAsync(id(value, context));
  assert(collection, 'Collection not found');
  return collection;
}
/** A mode by its ID or, as a batch cannot know the ID of a mode it adds, by its name. */
function modeOf({ modes }, value) {
  const named = modes.filter(mode => mode.name === value), found = modes.find(mode => mode.modeId === value) || named[0];
  assert(found, 'Mode not found: ' + clip(value, 40) + '; the collection has ' + clip(modes.map(mode => mode.name).join(', '), 200));
  assert(found.modeId === value || named.length === 1, 'Ambiguous mode name: ' + clip(value, 40));
  return found.modeId;
}
function refuseTaken(name, other) { if (other) throw new Error('The name ' + quoted(name, 80) + ' is already used by ' + other); }
/** What an upsert works on: the object named by ID, which can take only a free name, or else the one of that name, if there is one. */
function upserted(found, name, matches, ambiguous) {
  if (found) { if (found.name !== name) refuseTaken(name, matches.length && matches[0].id); return found; }
  assert(matches.length <= 1, ambiguous);
  return matches[0];
}
/** The component that componentId stands for: itself, or the variant of a component set with these values, which are the default's where none is given. */
async function componentOf({ componentId, variant }, context) {
  const source = await node(componentId, context);
  if (source.type !== 'COMPONENT_SET') {
    assert(source.type === 'COMPONENT', 'Expected a COMPONENT');
    assert(variant === undefined, 'variant needs the ID of a component set' + (variantSet(source) ? ', here ' + source.parent.id : ''));
    return source;
  }
  await loadedNode(componentId, context);
  const usual = source.defaultVariant;
  if (variant === undefined) return usual;
  const pick = wanted => source.children.find(child => Object.keys(wanted).every(key => child.variantProperties[key] === wanted[key]));
  const found = pick(Object.assign({}, usual.variantProperties, variant)) || pick(variant);
  if (found) return found;
  const values = {}, listed = object => Object.keys(object).map(key => key + '=' + object[key]).join(', ');
  for (const child of source.children) for (const key of Object.keys(child.variantProperties)) if (!(values[key] || (values[key] = [])).includes(child.variantProperties[key])) values[key].push(child.variantProperties[key]);
  const fits = key => !(key in variant) || values[key].includes(variant[key]), names = Object.keys(values); // Where the mistake is comes first.
  throw new Error('No variant of ' + quoted(source.name, 40) + ' has ' + clip(listed(variant), 100) + '; there is ' + clip(names.filter(key => !fits(key)).concat(names.filter(fits)).map(key => key + ': ' + values[key].join(', ')).join('; '), 240));
}
/** A component or component set and one of its properties: by key, or by the name before the # when only one has it, as a batch cannot know the key of a property it adds. */
async function componentProperty({ nodeId, propertyName }, context) {
  const component = await loadedNode(nodeId, context);
  assert(['COMPONENT', 'COMPONENT_SET'].includes(component.type), 'Expected component or component set');
  assert(!variantSet(component), 'A variant has no properties of its own; use its component set, ' + (component.parent || {}).id);
  const definitions = component.componentPropertyDefinitions, names = Object.keys(definitions);
  const named = names.includes(propertyName) ? [propertyName] : names.filter(key => key.replace(/#[^#]*$/, '') === propertyName);
  assert(named.length === 1, (named.length ? 'More than one property ' : 'No property ') + quoted(propertyName, 80) + ' on ' + component.id + '; ' + (names.length ? 'it has ' + clip((named.length ? named : names).join(', '), 200) : 'it has none'));
  return { component, key: named[0], type: definitions[named[0]].type };
}
/** A value of a variable as Figma takes it: a hex colour, { alias: id }, or the plain value. */
async function variableValue(value, type, context) {
  if (value && typeof value === 'object' && value.alias) {
    const alias = await figma.variables.getVariableByIdAsync(id(value.alias, context));
    assert(alias && alias.resolvedType === type, 'Alias must reference a variable of the same type');
    return figma.variables.createVariableAlias(alias);
  }
  return type === 'COLOR' ? color(value) : value;
}
/** What a mutating operation returns: the id, or the compact node when the command says "return": "node". */
async function answer(value, command, context) { return command.return === 'node' ? styled(await snapshot(value, 0, { remaining: 0 }), context) : { id: value.id }; }
async function answers(values, command, context) {
  const results = [];
  for (const value of values) results.push(await answer(value, command, context));
  return results;
}
function color(value) {
  if (typeof value !== 'string') return value;
  assert(HEX.test(value), 'Use #RRGGBB or #RRGGBBAA');
  return { r: parseInt(value.slice(1, 3), 16) / 255, g: parseInt(value.slice(3, 5), 16) / 255, b: parseInt(value.slice(5, 7), 16) / 255, a: value.length === 9 ? parseInt(value.slice(7, 9), 16) / 255 : 1 };
}
/** Bytes of a value as JSON in UTF-8. The sandbox has no TextEncoder. */
function wireSize(value) {
  const text = JSON.stringify(value);
  let size = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7F) size += code < 0x800 || code >= 0xD800 && code < 0xE000 ? 1 : 2; // Half of a surrogate pair is 2 of its 4 bytes.
  }
  return size;
}
/** A result for the answer. Fails while the answer can still be delivered. */
function counted(result, context) {
  context.size += wireSize([result]);
  assert(context.size <= MAX_ANSWER, 'The answer would carry ' + context.size + ' bytes, over the limit of ' + MAX_ANSWER + '. Read or export fewer nodes per command');
  return result;
}
/** Bytes for the answer, as base64. Fails while the answer can still be delivered. */
function encoded(bytes, context) {
  context.bytes += bytes.length;
  assert(context.bytes <= MAX_BYTES, 'The answer would carry ' + context.bytes + ' bytes of images, over the limit of ' + MAX_BYTES + '. Export fewer nodes per command, or smaller ones: a smaller frame, a lower scale or max, or JPG');
  return figma.base64Encode(bytes);
}
function imageBytes(data) {
  const bytes = figma.base64Decode(data);
  assert(bytes.length <= MAX_BYTES, 'The image has ' + bytes.length + ' bytes, over the limit of ' + MAX_BYTES);
  return bytes;
}
/** The hash of a new image from base64. */
function imageHash(data) { return figma.createImage(imageBytes(data)).hash; }
/** The size for an export: as it is, or `max` pixels on the longer side when that is longer. */
function fitting(target, max) {
  // What gets exported is the rendered area: rotated, with shadows and with content outside the frame. Sections and hidden nodes have none.
  const { width, height } = 'absoluteRenderBounds' in target && target.absoluteRenderBounds || target;
  return Math.max(width, height) > max ? { type: width >= height ? 'WIDTH' : 'HEIGHT', value: max } : { type: 'SCALE', value: 1 };
}
/** A paint as Figma takes it. Accepts what compactPaint() returns, a bare variable ID or $ref, an image as `data`, and native paints. */
async function nativePaint(value, context) {
  if (typeof value === 'string') value = value[0] === '#' ? { color: value } : { var: value };
  if (value.type !== undefined && value.type !== 'SOLID') {
    if (value.type === 'IMAGE' && value.data !== undefined) {
      const image = Object.assign({ scaleMode: 'FILL' }, value, { imageHash: imageHash(value.data) });
      delete image.data;
      return image;
    }
    if (!Array.isArray(value.gradientStops)) return value;
    const gradientStops = [];
    for (const item of value.gradientStops) {
      const stop = Object.assign({}, item.var !== undefined && { color: '#000000' }, item);
      stop.color = color(stop.color);
      if (item.var !== undefined) stop.boundVariables = { color: figma.variables.createVariableAlias(await variableOf(item.var, context)) };
      delete stop.var;
      gradientStops.push(stop);
    }
    return Object.assign({}, value, { gradientStops });
  }
  // Figma shows the colour of the variable; the paint only has to carry one.
  const paint = Object.assign({ type: 'SOLID' }, value.var !== undefined && { color: '#000000' }, value);
  delete paint.var;
  if (typeof paint.color === 'string') {
    const c = color(paint.color);
    Object.assign(paint, { color: { r: c.r, g: c.g, b: c.b }, opacity: (value.opacity === undefined ? 1 : value.opacity) * c.a });
  }
  return value.var === undefined ? paint : figma.variables.setBoundVariableForPaint(paint, 'color', await variableOf(value.var, context));
}
async function nativePaints(values, context) {
  const result = [];
  for (const value of values) result.push(await nativePaint(value, context));
  return result;
}
/** What a node says about itself, without waiting for Figma. `whole`: with what other reads leave out, vectorPaths because they can be long, and autoRename, which a write of a text's name turns off. */
function ownProperties(value, whole) {
  const result = { id: value.id, type: value.type, name: value.name };
  if (value.parent) result.parentId = value.parent.id;
  for (const key of [...NODE_PROPS, 'boundVariables', 'componentProperties', 'componentPropertyDefinitions', 'variantProperties', 'absoluteBoundingBox']) {
    if (key === 'vectorPaths' && !whole) continue;
    if (key === 'componentPropertyDefinitions' && value.type === 'COMPONENT' && value.parent && value.parent.type === 'COMPONENT_SET') continue;
    if (key in value) {
      // A missing property reads as its default, so one that failed has to be named.
      try { result[key] = value[key]; }
      catch (error) { (result.warnings || (result.warnings = [])).push(key + ': ' + error.message); }
    }
  }
  if (whole && 'autoRename' in value) result.autoRename = value.autoRename;
  if (value.type === 'TEXT' && [...RANGE_PROPS].some(k => result[k] === figma.mixed)) result.textSegments = value.getStyledTextSegments([...RANGE_PROPS]);
  return result;
}
async function snapshot(value, depth, budget) {
  const result = ownProperties(value, budget.whole);
  if (value.type === 'INSTANCE') {
    try {
      const main = await value.getMainComponentAsync();
      result.mainComponent = main && { id: main.id, name: main.name };
    } catch (error) { (result.warnings || (result.warnings = [])).push('mainComponent: ' + error.message); }
  }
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
  if (result.truncated || result.warnings) budget.partial = true;
  return JSON.parse(JSON.stringify(result, (_key, v) => typeof v === 'symbol' ? 'MIXED' : v));
}
/** A raw snapshot without the rare properties that are at their default. */
function trimmed(raw) {
  for (const key of RARE) if (same(raw[key], defaultOf(key, raw.type))) delete raw[key];
  (raw.children || []).forEach(trimmed);
  return raw;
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
  if (key === 'fontName' && value && same(value.variationSettings, {})) { const font = Object.assign({}, value); delete font.variationSettings; return font; }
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
/** The text styles that the texts in a raw snapshot use, by ID, with their font properties now. One that cannot be read is left out. */
async function textStylesIn(raw, context, found = new Map()) {
  const { textStyleId } = raw;
  if (textStyleId && textStyleId !== 'MIXED' && !found.has(textStyleId)) {
    // Kept as the object and not as values, because a later operation of the batch can change the style.
    if (!context.textStyles.has(textStyleId)) context.textStyles.set(textStyleId, await figma.getStyleByIdAsync(textStyleId).catch(() => null));
    const style = context.textStyles.get(textStyleId), values = {};
    try {
      for (const key of style ? FONT_PROPS : []) if (style[key] !== undefined) values[key] = style[key];
      found.set(textStyleId, values);
    } catch (_) { /* Deleted: its texts then read as if they had no style. */ }
  }
  for (const child of raw.children || []) await textStylesIn(child, context, found);
  return found;
}
/** compact() with the font properties left out that a text has from its style. */
async function styled(raw, context) { return compact(raw, undefined, await textStylesIn(raw, context)); }
/** The named properties of a raw snapshot, as they are. */
function picked(raw, fields) {
  const names = ['id', 'type', 'name', 'warnings'].concat(fields, raw.truncated ? ['childCount', 'truncated'] : [], fields.includes('padding') ? PADDINGS : [], fields.includes('component') ? 'mainComponent' : []), result = {};
  for (const key of Object.keys(raw)) if (names.includes(key)) result[key] = raw[key];
  if (raw.children && raw.children.length) result.children = raw.children.map(child => picked(child, fields));
  return result;
}
/**
 * The short form of a raw snapshot. `fields` picks properties by name and then shows them even at their default.
 * `styles`: what textStylesIn() found. A text shows what differs from its style, also when that is a default.
 */
function compact(raw, fields, styles) {
  const result = { id: raw.id, type: raw.type, name: raw.name };
  const put = (key, value, informative) => { if (value !== undefined && (fields ? fields.includes(key) : informative)) result[key] = value; };
  const filled = value => !!value && Object.keys(value).length > 0;
  const style = styles && styles.get(raw.textStyleId) || {};
  const usual = key => key in style ? style[key] : key in WHOLE ? raw[WHOLE[key]] : defaultOf(key, raw.type);
  const idle = key => key === 'strokesIncludedInLayout' && raw.layoutMode === 'NONE'; // Means nothing without Auto Layout.
  const folded = PADDINGS.every(side => side in raw); // One that could not be read keeps the others apart.
  put('parentId', raw.parentId, true);
  put('component', raw.mainComponent, true);
  for (const key of NODE_PROPS) {
    if (!(key in raw) || key === 'name') continue;
    if (key === 'paddingTop' && folded) {
      const [top, right, bottom, left] = PADDINGS.map(side => compactValue(side, raw[side]));
      put('padding', top !== bottom || right !== left ? [top, right, bottom, left] : top !== right ? [top, right] : top, PADDINGS.some(side => raw[side] !== DEFAULTS[side]));
    }
    put(key, compactValue(key, raw[key]), !(folded && PADDINGS.includes(key)) && !idle(key) && !same(raw[key], usual(key)));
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
    const part = compact(child, fields, styles);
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
  const { limit = 50 } = command;
  const named = contains(command.name, 'name'), worded = contains(command.text, 'text');
  const type = command.type === undefined ? undefined : required(command.type, 'type').toUpperCase();
  const component = command.component === undefined ? undefined : id(command.component, context);
  if (component) {
    const source = await figma.getNodeByIdAsync(component); // null for a component of a library
    assert(!source || ['COMPONENT', 'COMPONENT_SET'].includes(source.type), 'component must be the ID of a component or component set');
  }
  const scope = command.in === undefined ? context.page : await loadedNode(command.in, context);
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
/**
 * The colours below a node, most used first, and what each use is bound to. Counts paints that are on, in hidden layers too.
 * Not masks and not the parts of a boolean operation: Figma never paints with their colours.
 * `only`: the one colour to answer for, then with every node that uses it.
 */
async function colorsOf(root, maxNodes, only) {
  const found = new Map(), warnings = [], waiting = [root];
  let scanned = 0;
  const use = (code, role, nodeId, bindings, style) => {
    if (only && code !== only) return;
    if (!found.has(code)) found.set(code, { count: 0, roles: {}, variables: new Set(), styles: new Set(), unbound: 0, free: [], tied: [] });
    const entry = found.get(code), variable = bindings && bindings.color;
    entry.count++;
    entry.roles[role] = (entry.roles[role] || 0) + 1;
    if (variable) entry.variables.add(variable.id);
    if (style) entry.styles.add(style);
    if (!variable && !style) entry.unbound++;
    (variable || style ? entry.tied : entry.free).push(nodeId);
  };
  const paints = (list, role, nodeId, style) => {
    if (list === figma.mixed) { warnings.push(nodeId + ' fills: the parts of this node differ, and are not counted'); return; }
    for (const paint of list || []) {
      if (paint.visible === false) continue;
      if (paint.type === 'SOLID') use(hex(paint.color, paint.opacity), role, nodeId, paint.boundVariables, style);
      else for (const stop of paint.gradientStops || []) use(hex(stop.color), 'gradient', nodeId, stop.boundVariables, style);
    }
  };
  while (waiting.length && scanned < maxNodes) {
    const value = waiting.pop();
    if (value !== root && value.isMask) continue;
    scanned++;
    try {
      if (value.type === 'TEXT') for (const part of value.getStyledTextSegments(['fills', 'fillStyleId'])) paints(part.fills, 'text', value.id, part.fillStyleId);
      else if ('fills' in value) paints(value.fills, 'fill', value.id, value.fillStyleId);
      if ('strokes' in value) paints(value.strokes, 'stroke', value.id, value.strokeStyleId);
      for (const effect of 'effects' in value ? value.effects : []) if (effect.color && effect.visible !== false) use(hex(effect.color), 'effect', value.id, effect.boundVariables, value.effectStyleId);
    } catch (error) { warnings.push(value.id + ': ' + error.message); }
    if (value.type === 'PAGE') await value.loadAsync();
    const children = 'children' in value && value.type !== 'BOOLEAN_OPERATION' ? value.children : [];
    for (let i = children.length - 1; i >= 0; i--) waiting.push(children[i]);
  }
  const all = [...found].sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1));
  const colors = all.slice(0, 50).map(([code, entry]) => {
    const users = [...new Set(entry.free.concat(entry.tied))], nodes = users.slice(0, only ? 500 : 3); // Unbound uses first: they are the ones to act on.
    return Object.assign(
      { hex: code, count: entry.count, roles: entry.roles },
      entry.variables.size && { variables: [...entry.variables] }, entry.styles.size && { styles: [...entry.styles] },
      { unbound: entry.unbound, nodes }, users.length > nodes.length && { more: users.length - nodes.length }
    );
  });
  return Object.assign({ colors }, all.length > colors.length && { more: all.length - colors.length }, { scanned, truncated: waiting.length > 0 }, warnings.length && { warnings });
}
const MIN_SHARE = 0.01; // Of the picture; a colour with less is not one of its main colours.
/** Squared distance of two colours, as [r, g, b] of 0–255. */
const apart = (a, b) => a.reduce((sum, value, i) => sum + (value - b[i]) * (value - b[i]), 0);
/**
 * Gives the pixels of soft edges back to the flat colours they lie between; without this the blends of an anti-aliased edge look like colours of their own.
 * A blend is on the line between two larger colours, and either rare or one of several steps of about the same size: a flat grey between black and
 * white stands out from the blends around it. A gradient is no edge, so more than a fifth of the picture on one line stays.
 * Shades that nobody can tell from a larger colour, as JPEG makes them, go to it too. Rare ones a little further off go to the nearest flat colour, unless
 * together they are more than a tenth of it: then they are a surface of their own.
 */
function joinEdges(colors, total) {
  const flat = colors.filter(item => item.weight >= total * MIN_SHARE).slice(0, 12); // Each pair costs one pass over the colours.
  flat.forEach((b, last) => flat.slice(0, last + 1).forEach(a => { // Also b with itself, for its shades.
    const shades = a === b, along = b.rgb.map((value, i) => value - a.rgb[i]), length = apart(a.rgb, b.rgb), steps = [], faint = [];
    for (const item of colors) {
      if (!item.weight || item === b || item.weight > b.weight || !shades && (item.weight === b.weight || item.weight >= total * 0.05)) continue;
      const at = length && Math.min(1, Math.max(0, along.reduce((sum, value, i) => sum + value * (item.rgb[i] - a.rgb[i]), 0) / length));
      // 2 per channel; 7 for a shade under 1%: seen in live Figma, a JPEG leaves such shades beside its shapes, 2% of a logo as two near-whites.
      const off = apart(item.rgb, a.rgb.map((value, i) => value + at * along[i]));
      if (off <= 12) steps.push({ item, end: at > 0.5 ? b : a });
      // A flat colour within 12 of this one goes to it as well, so it is no nearer home.
      else if (shades && off <= 150 && item.weight < total * MIN_SHARE && !flat.some(other => other.weight && apart(other.rgb, item.rgb) < off && apart(other.rgb, a.rgb) > 12)) faint.push({ item, end: a });
    }
    if (faint.reduce((sum, { item }) => sum + item.weight, 0) <= a.weight / 10) steps.push(...faint);
    const blends = steps.filter(({ item }) => shades || item.weight < total * MIN_SHARE || steps.filter(other => other.item.weight * 4 >= item.weight).length > 3);
    if (!shades && blends.reduce((sum, { item }) => sum + item.weight, 0) > total / 5) return;
    for (const { item, end } of blends) { end.weight += item.weight; item.weight = 0; }
  }));
}
/**
 * The main colours of a picture, largest first, by median cut. Each is a colour the picture has, never an average: it is there to be used as a brand colour.
 * rgba: four bytes per pixel. A pixel counts by its opacity, so transparent ones do not count. The same bytes always give the same answer.
 */
function quantize(rgba, count) {
  const weights = new Map();
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    const key = rgba[i] * 65536 + rgba[i + 1] * 256 + rgba[i + 2];
    weights.set(key, (weights.get(key) || 0) + rgba[i + 3]);
    total += rgba[i + 3];
  }
  const order = (a, b) => b.weight - a.weight || a.key - b.key, large = item => item.weight > 0 && item.weight >= total * MIN_SHARE;
  const colors = [...weights].map(([key, weight]) => ({ key, weight, rgb: [key >> 16, key >> 8 & 255, key & 255] })).sort(order);
  joinEdges(colors, total);
  const box = list => {
    const spans = [0, 1, 2].map(i => { const values = list.map(item => item.rgb[i]); return Math.max(...values) - Math.min(...values); });
    return { list, span: Math.max(...spans), channel: spans.indexOf(Math.max(...spans)), weight: list.reduce((sum, item) => sum + item.weight, 0) };
  };
  let boxes = [box(colors.filter(item => item.weight))].filter(large);
  while (boxes.length < Math.min(count, 16)) {
    const next = boxes.filter(item => item.list.length > 1).sort((a, b) => b.weight * b.span - a.weight * a.span)[0];
    if (!next) break;
    const { list, channel, weight } = next;
    list.sort((a, b) => a.rgb[channel] - b.rgb[channel] || a.key - b.key);
    let cut = 1, below = list[0].weight;
    while (cut < list.length - 1 && below + list[cut].weight / 2 < weight / 2) below += list[cut++].weight;
    boxes = boxes.filter(item => item !== next).concat([list.slice(0, cut), list.slice(cut)].map(box).filter(large));
  }
  // In a photo many colours are equally frequent; then the one nearest to the middle of its box stands for it.
  const picks = boxes.map(({ list, weight }) => {
    const middle = [0, 1, 2].map(i => list.reduce((sum, item) => sum + item.rgb[i] * item.weight, 0) / weight);
    const { key, rgb } = list.slice().sort((a, b) => b.weight - a.weight || apart(a.rgb, middle) - apart(b.rgb, middle) || a.key - b.key)[0];
    return { key, rgb, weight: 0 };
  });
  // A cut at the median can put half of a large colour with a small one, so the shares are counted by the nearest pick.
  for (const { list } of boxes) for (const item of list) picks.reduce((best, pick) => apart(pick.rgb, item.rgb) < apart(best.rgb, item.rgb) ? pick : best).weight += item.weight;
  return picks.filter(large).sort(order).map(({ key, weight }) => ({ hex: '#' + key.toString(16).padStart(6, '0').toUpperCase(), share: round(weight / total, 100) }));
}
// The artist's wheel as [angle, HSV hue]: red faces green and purple faces yellow, as designers learn it. On the wheel of light red faces cyan.
const WHEEL = [[0, 0], [15, 8], [30, 17], [45, 26], [60, 34], [75, 41], [90, 48], [105, 54], [120, 60], [135, 81], [150, 103], [165, 123], [180, 138], [195, 155], [210, 171], [225, 187], [240, 204], [255, 219], [270, 234], [285, 251], [300, 267], [315, 282], [330, 298], [345, 329], [360, 360]];
function onWheel(value, from, to) {
  const end = WHEEL.findIndex((point, i) => i && value <= point[from]), a = WHEEL[end - 1], b = WHEEL[end];
  return a[to] + (value - a[from]) / (b[from] - a[from]) * (b[to] - a[to]);
}
const toWheel = hue => onWheel(hue, 1, 0), toHue = angle => onWheel((angle % 360 + 360) % 360, 0, 1);
const chroma = rgb => Math.max(...rgb) - Math.min(...rgb);
/** Strong enough to build a harmony on: no black, white, grey or faint tint. A near-black navy has little chroma, but is saturated. */
const hasColor = rgb => chroma(rgb) >= 32 || chroma(rgb) >= 16 && toHsv(rgb)[1] >= 0.5;
const isPale = rgb => { const [, s, v] = toHsv(rgb); return s < 0.25 && v > 0.8; }; // In a picture likely a tinted field behind the logo.
const toRgb = value => { const { r, g, b } = color(value); return [r, g, b].map(part => Math.round(part * 255)); };
/** [hue in degrees, saturation, value] of a colour as [r, g, b] of 0–255. */
function toHsv(rgb) {
  const [r, g, b] = rgb, max = Math.max(...rgb), span = chroma(rgb);
  const hue = span && (max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4);
  return [(hue * 60 + 360) % 360, max && span / max, max / 255];
}
function hsvHex([h, s, v]) {
  const [r, g, b] = [5, 3, 1].map(n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); });
  return hex({ r, g, b });
}
/**
 * Six colours for each of the rules. `base` and the `others` of its logo, largest first, are [r, g, b] that have a colour, and are never changed.
 * New colours take their strength from the liveliest of them, so a pastel logo gets a pastel palette, but are not as dark as a dark one: that is muddy.
 */
function harmonies(base, others, rules) {
  const own = toHsv(base), start = toWheel(own[0]), result = { base: hsvHex(own) };
  const [, strength, light] = toHsv(others.reduce((best, rgb) => chroma(rgb) > chroma(best) ? rgb : best, base));
  for (const rule of rules) {
    const places = HARMONIES[rule].map(offset => ({ angle: start + offset, hsv: offset ? undefined : own }));
    for (const other of others.map(toHsv)) {
      const angle = toWheel(other[0]), away = place => Math.abs((place.angle - angle + 540) % 360 - 180);
      const place = places.slice().sort((a, b) => away(a) - away(b))[0]; // Also of those taken: two shades of one hue would give two equal pale colours.
      if (!place.hsv && away(place) <= 30) Object.assign(place, { angle, hsv: other });
    }
    result[rule] = six(places.map(({ angle, hsv }) => hsv || [toHue(angle), strength, Math.max(light, 0.6)])).map(hsvHex);
  }
  return result;
}
/** The strong colours of a rule with their pale and deep forms, all as HSV. */
function six(strong) {
  const tint = ([h, s, v], t) => [h, s + (0.1 - s) * t, v + (0.98 - v) * t], shade = ([h, s, v], t) => [h, s, v * (1 - t)], pale = item => tint(item, 1);
  const second = item => item[2] >= 0.45 ? [item[0], Math.min(1, 1.1 * item[1]), 0.5 * item[2]] : tint(item, 0.5); // Half of a dark colour is black.
  const [base] = strong, tints = steps => steps.map(t => tint(base, t)), shades = steps => steps.map(t => shade(base, t));
  if (strong.length === 4) return strong.concat([pale(base), second(base)]);
  if (strong.length === 3) return [].concat(...strong.map(item => [item, pale(item)]));
  if (strong.length === 2) return [].concat(...strong.map(item => [item, second(item), pale(item)]));
  if (base[2] >= 0.7) return [...tints([1, 0.55]), base, ...shades([0.22, 0.45, 0.68])];
  if (base[2] >= 0.45) return [...tints([1, 0.66, 0.33]), base, ...shades([0.3, 0.6])];
  return [...tints([1, 0.75, 0.5, 0.25]), base, ...shades([0.4])];
}
let decoding = null, decodings = 0; // The one picture that the panel is decoding: { id, finish }.
/** { width, height, rgba, points } of an image as base64: a copy of at most 64 px for rgba, and the exact pixel at each point. The sandbox cannot decode an image, the panel can. */
function decode(data, points) {
  return new Promise((resolve, reject) => {
    const request = 'pixels-' + ++decodings;
    const finish = message => {
      clearTimeout(timer); decoding = null;
      if (message.error) reject(new Error('The image could not be read: ' + message.error)); else resolve(message);
    };
    const timer = setTimeout(() => finish({ error: 'the plugin panel did not answer within 20 seconds. Try a smaller image, or run the plugin again' }), 20000);
    decoding = { id: request, finish };
    figma.ui.postMessage({ type: 'pixels', id: request, data, points });
  });
}
/** One string per state, whatever order Figma gives the keys in. */
const digest = value => JSON.stringify(value, (_key, v) => {
  if (!isObject(v)) return typeof v === 'symbol' ? 'MIXED' : v;
  const sorted = {};
  for (const key of Object.keys(v).sort()) sorted[key] = v[key];
  return sorted;
});
const place = value => value.parent ? value.parent.children.findIndex(item => item.id === value.id) : -1;
/** The instances around a layer. Detaching it detaches them too. */
function hostsOf(value) {
  const hosts = [];
  for (let up = value.parent; up; up = up.parent) if (up.type === 'INSTANCE') hosts.push(up);
  return hosts;
}
// The kinds of objects a batch can change: how one is found again by ID, and what it holds itself.
const OBJECTS = {
  node: {
    find: async nodeId => { const found = await figma.getNodeByIdAsync(nodeId); return found && !found.removed ? found : null; },
    own: value => Object.assign(ownProperties(value, true), { place: place(value) })
  },
  page: { find: value => OBJECTS.node.find(value), own: page => ({ name: page.name }) }, // Not what is on it.
  style: { find: value => figma.getStyleByIdAsync(value), own: style => Object.assign(styleInfo(style), 'boundVariables' in style && { boundVariables: style.boundVariables }) },
  variable: { find: value => figma.variables.getVariableByIdAsync(value), own: variableInfo },
  collection: { find: value => figma.variables.getVariableCollectionByIdAsync(value), own: c => ({ name: c.name, modes: c.modes, defaultModeId: c.defaultModeId }) } // Not its variables: those the batch makes are checked themselves.
};
/**
 * The objects that were there and that the batch can change, with their state now: ID → { kind, deep, state, partial }.
 * All before the first operation, because one operation can change what a later one starts from.
 */
async function record(commands) {
  const before = new Map(), budget = { remaining: RECORD_LIMIT };
  const add = (value, kind, deep) => {
    if (kind !== 'node' || !['PAGE', 'DOCUMENT'].includes(value.type)) before.set(value.id, { kind, deep: deep || !!(before.get(value.id) || {}).deep });
  };
  const known = value => typeof value === 'string' && value[0] !== '$', load = value => known(value) ? loadedNode(value, { refs: {} }) : null;
  for (const command of commands.filter(c => !READ_OPS.has(c.op))) {
    const { op, parentId } = command, [kind, field] = BY_ID[op] || [];
    try {
      if (kind) {
        const target = known(command[field]) ? await OBJECTS[kind].find(command[field]) : null;
        if (target) add(target, kind);
        if (op === 'collection.delete' && target) for (const variable of await figma.variables.getLocalVariablesAsync()) if (variable.variableCollectionId === target.id) add(variable, 'variable');
        continue;
      }
      const parent = await load(parentId); // A child can change how its parent is sized, also by a later operation that names only its $ref.
      if (parent) add(parent, 'node');
      const deep = op !== 'node.update' || !!parentId || Object.keys(Object(command.props)).some(key => !NOT_BELOW.has(key));
      for (const nodeId of LEAVES_NODES.has(op) ? [] : [].concat(command.nodeIds || command.componentIds || command.nodeId || [])) {
        const target = await load(nodeId);
        if (!target) continue;
        add(target, 'node', deep);
        for (let up = target.parent, held = true; up && held; up = up.parent) { add(up, 'node'); held = HELD_BY_CHILDREN.includes(up.type); }
        if (op === 'instance.detach') for (const host of hostsOf(target)) add(host, 'node', true);
      }
    } catch (_) { /* The operation will fail on it too, or change() finds an object that nothing is known about. */ }
  }
  const byName = commands.filter(c => c.id === undefined);
  const upserts = async (op, kind, list) => {
    const names = byName.filter(c => c.op === op).map(c => c.name);
    try { if (names.length) for (const value of await list()) if (names.includes(value.name)) add(value, kind); } catch (_) { /* As above. */ }
  };
  for (const kind of new Set(byName.filter(c => c.op === 'style.upsert').map(c => c.kind))) await upserts('style.upsert', 'style', () => stylesOf(kind));
  await upserts('collection.upsert', 'collection', () => figma.variables.getLocalVariableCollectionsAsync());
  await upserts('variable.upsert', 'variable', () => figma.variables.getLocalVariablesAsync());
  for (const [objectId, entry] of before) Object.assign(entry, await observe(objectId, entry, budget));
  return before;
}
/** { state, partial, parents }: no state when it could not be read, null when the object does not exist, partial when some of it is missing. */
async function observe(objectId, { kind, deep, made, node }, budget) {
  try {
    // A node that the batch made is at hand. Seen in live Figma: asking for one that an undo took away costs a third of a second, each time.
    const value = node ? !node.removed && node : await OBJECTS[kind].find(objectId);
    if (!value) return { state: null };
    if (made) {
      const parents = [];
      if (kind === 'node') for (let up = value.parent; up; up = up.parent) parents.push(up.id);
      return { state: '', parents };
    }
    if (!deep) { const own = OBJECTS[kind].own(value); return { state: digest(own), partial: !!own.warnings }; }
    const seen = { remaining: budget.remaining, whole: true }, tree = await snapshot(value, Infinity, seen);
    budget.remaining = seen.remaining - 1;
    return { state: digest([place(value), tree]), partial: !!seen.partial };
  } catch (_) { return {}; }
}
/** Notes an object that the batch made. */
function made(value, kind, context) {
  if (!context.before.has(value.id)) context.before.set(value.id, Object.assign({ kind, made: true }, kind === 'node' && { node: value }));
  if (context.mark) renewMark(context.mark); // Making it was the write.
  return value;
}
/**
 * Runs one write; every write of an operation goes through here or through made(). An object that it changes and nothing is known
 * about is noted, so that an atomic batch counts it as unchecked, and the mark is renewed without a wait before the write.
 */
async function change(targets, context, write) {
  for (const target of [].concat(targets)) if (!context.before.has(target.id)) context.before.set(target.id, {});
  const { mark } = context;
  if (mark) renewMark(mark);
  const result = write();
  if (!mark || !result || typeof result.then !== 'function') return result;
  try { return await result; } finally { renewMark(mark); } // Somewhere in that wait Figma wrote, perhaps after a step of the person.
}
/** What is not as it was before the batch, as { id, kind }. A made node inside another made one is left out. */
async function differences({ before }) {
  const result = [], budget = { remaining: RECORD_LIMIT };
  for (const [objectId, entry] of before) {
    const now = await observe(objectId, entry, budget);
    let kind;
    if (now.state === undefined || !entry.made && typeof entry.state !== 'string') kind = 'unchecked';
    else if (entry.made) kind = now.state === null || now.parents.some(up => (before.get(up) || {}).made) ? undefined : 'created';
    else if (now.state !== entry.state) kind = now.state === null ? 'deleted' : 'changed';
    else if (entry.partial) kind = 'unchecked';
    if (kind) result.push({ id: objectId, kind });
  }
  return result;
}
// Undo takes the newest step, whoever made it, and what a person does while a batch runs ends the step the batch is in.
// So an atomic batch leaves marks in the undo history, as plugin data that neither the person nor a read sees. The key holds `start`, new with
// each write, and `end` from right before the undo, which makes the newest step the plugin's. What it holds after the undo tells what
// went: still `end`, nothing; a `start`, only what followed a step of the person; `found`, the value from before the batch, all of it.
const MARK = 'atomic';
let marks = 0;
const newMark = () => Date.now() + '.' + ++marks; // The time, because a batch that never finished leaves its mark in the document.
const readMark = () => figma.root.getPluginData(MARK);
const writeMark = value => figma.root.setPluginData(MARK, value);
function startMark() {
  const mark = { found: readMark(), id: newMark(), start: undefined, end: undefined, broken: false };
  writeMark(mark.start = mark.id + ':0');
  return mark;
}
/**
 * A new `start`, in the same run as each write: an Undo of the person takes everything since the last step, so one that takes a write takes a mark
 * with it, and the next look finds that. It misses only an edit and an Undo of the person that both fall into one wait for a write of Figma.
 */
function renewMark(mark) {
  try {
    if (readMark() !== mark.start) mark.broken = true;
    const next = mark.id + ':' + ++marks;
    writeMark(next); mark.start = next;
  } catch (_) { /* One look less: the next one, or the end, still finds what an Undo took. */ }
}
/** What the key holds, undefined when it cannot be read. A value of this batch is replaced by the one from before it. */
function takeMark({ found, id }) {
  let now;
  try {
    now = readMark();
    if (typeof now === 'string' && now.startsWith(id + ':')) writeMark(found);
  } catch (_) { /* Whoever compares the value tells. */ }
  return now;
}
/**
 * Takes a failed batch back with Figma's undo: { leftovers, split, refs }, and context.undone when the document is as before.
 * split: a step, Undo or Redo of the person divided the batch, so not all of it was taken back. Never throws, so that the error of the batch is what gets reported.
 */
async function rollback(context) {
  const { mark } = context, { found, start } = mark;
  let before, after;
  try { before = readMark(); } catch (_) { /* Then nothing is known about it. */ }
  try {
    writeMark(mark.end = mark.id + ':end');
    // No await between these. Seen in live Figma: undo with changes still uncommitted also takes back the step before them.
    try { figma.commitUndo(); figma.triggerUndo(); } finally { after = takeMark(mark); }
  } catch (_) { /* The marks and the comparison tell. */ }
  // A start mark that is gone before the undo was not taken by it, but by an Undo of the person.
  const whole = !mark.broken && before === start && after === found, leftovers = await differences(context);
  let undone = whole && !leftovers.length;
  // New nodes land on the open page, so a batch that is sent again has to start from the same one, unless the person has moved on.
  if (undone && context.opened) {
    const { from, to } = context.opened;
    try { if (figma.currentPage.id === to || !await OBJECTS.node.find(to)) await figma.setCurrentPageAsync(await OBJECTS.node.find(from)); }
    catch (_) { leftovers.push({ id: from, kind: 'unchecked' }); undone = false; }
  }
  const refs = await livingRefs(context);
  // Last, with no await after it: Redo by the person during the waits above brings the batch back, and its mark with it.
  const last = takeMark(mark);
  context.undone = undone && last === found;
  return { leftovers, refs, split: mark.broken || before !== undefined && before !== start || after !== mark.end && typeof after === 'string' && after.startsWith(mark.id + ':') || whole && last !== undefined && last !== found };
}
/** The refs of a failed batch without those of objects that a cleanup, a delete or an undo took away. */
async function livingRefs({ refs, before }) {
  const living = {};
  for (const ref of Object.keys(refs)) {
    const value = refs[ref], kind = { S: 'style', VariableID: 'variable', VariableCollectionId: 'collection' }[value.split(':')[0]] || 'node';
    const { node } = before.get(value) || {}; // As in observe(): no question to Figma about a node that the batch made.
    try { if (node ? !node.removed : await OBJECTS[kind].find(value)) living[ref] = value; } catch (_) { /* Not known to be there. */ }
  }
  return living;
}
async function openPage(page, context) {
  context.opened = { from: context.opened ? context.opened.from : context.page.id, to: page.id };
  await figma.setCurrentPageAsync(page);
  context.page = page;
}
/** Where a new node goes: into its parentId, or else onto the page of the batch, whatever page the person has opened since. */
const landing = ({ parentId }, context) => parentId ? parentNode(parentId, context) : context.page;
// A font stays loaded for the run of the plugin, so Figma is asked once for each.
// Seen in live Figma: while its window is covered by another, each loadFontAsync takes from a second to a minute.
const loadedFonts = new Set();
async function loadFont(font) {
  const key = Object(font).family + '\n' + Object(font).style;
  if (loadedFonts.has(key)) return;
  await figma.loadFontAsync(font);
  loadedFonts.add(key);
}
async function loadFonts(target, fontName) {
  if (fontName) { await loadFont(fontName); return; }
  if (target.fontName === figma.mixed && target.type === 'TEXT') {
    const fonts = target.getRangeAllFontNames(0, target.characters.length);
    for (const font of fonts) await loadFont(font);
  } else if (target.fontName) await loadFont(target.fontName);
}
const isBinding = value => isObject(value) && 'var' in value;
/** [side, value] of each padding, from a number, [vertical, horizontal] or [top, right, bottom, left]. */
function paddingSides(value) {
  const [top, right = top, bottom = top, left = right] = [].concat(value);
  return [top, right, bottom, left].map((side, i) => [PADDINGS[i], side]);
}
const styleId = (value, context) => value === '' ? '' : id(value, context); // '' removes the style
/** The text style to apply, with its font loaded, which Figma requires; null when there is none. */
async function loadTextStyle(value, context) {
  const style = value ? await figma.getStyleByIdAsync(id(value, context)) : null;
  if (!style || style.type !== 'TEXT') return null; // Figma says what is wrong with the ID.
  await loadFont(style.fontName);
  return style;
}
/** Whether `source` already holds a value, as far as a compact read tells. */
const holds = (source, key, value) => same(compactValue(key, source[key]), compactValue(key, value));
async function properties(target, input, context) {
  const props = {}, bound = {};
  const put = (key, value) => { const binds = isBinding(value); (binds ? bound : props)[key] = value; delete (binds ? props : bound)[key]; };
  const write = action => change(target, context, action), set = (key, value) => write(() => { target[key] = value; });
  input = input || {};
  if (input.padding !== undefined) for (const [side, value] of paddingSides(input.padding)) put(side, value); // First, so that a named side wins.
  for (const key of Object.keys(input)) if (key !== 'padding' && !(input[key] === 'MIXED' && partsOf(key).length)) put(key, input[key]);
  const missing = lacking(input, key => key in target);
  assert(!missing, target.type + ' does not support ' + missing);
  const textStyle = await loadTextStyle(props.textStyleId, context);
  if (props.textStyleId !== undefined) await write(() => target.setTextStyleIdAsync(styleId(props.textStyleId, context)));
  // Writing a value ends its style link or variable binding, rewriting a text drops its mixed styling, and the rows need a wrapping frame.
  // So what is there already stays as it is, and a read can be written back.
  const links = target.boundVariables || {};
  for (const key of Object.keys(props)) {
    if (textStyle && FONT_PROPS.includes(key) ? holds(textStyle, key, props[key])
      : key === 'componentPropertyReferences' ? same(target[key] || {}, props[key] || {}) // A layer of an instance reads {}, which Figma takes only inside a component.
      : (['characters', 'counterAxisSpacing', 'counterAxisAlignContent'].includes(key) || !PAINT_PROPS.includes(key) && [key, ...partsOf(key)].some(name => links[name])) && holds(target, key, props[key])) delete props[key];
  }
  if ('fontName' in target) {
    await loadFonts(target, props.fontName);
    if (props.fontName) await set('fontName', props.fontName);
  }
  if (props.vectorPaths !== undefined) await set('vectorPaths', props.vectorPaths); // Before the size, which Figma takes from the paths.
  if (props.width !== undefined || props.height !== undefined) {
    const width = props.width === undefined ? target.width : props.width;
    const height = props.height === undefined ? target.height : props.height;
    assert(Number.isFinite(width) && width >= 0.01 && (height >= 0.01 && Number.isFinite(height) || target.type === 'LINE' && height === 0), 'Dimensions must be finite and positive');
    await write(() => target.type === 'SECTION' ? target.resizeWithoutConstraints(width, height) : target.resize(width, height));
  }
  // Apply layout and text in a stable order; JSON property order must not determine the result.
  const first = ['layoutMode', 'layoutWrap', 'characters'];
  for (const key of first) if (props[key] !== undefined) await set(key, props[key]);
  const last = ['textAutoResize', 'primaryAxisSizingMode', 'counterAxisSizingMode', 'layoutSizingHorizontal', 'layoutSizingVertical'];
  for (const key of Object.keys(props)) {
    if (['width', 'height', 'fontName', 'textStyleId', 'vectorPaths'].concat(first, last).includes(key)) continue;
    if (['fillStyleId', 'strokeStyleId', 'effectStyleId', 'gridStyleId'].includes(key)) {
      await write(() => target['set' + key[0].toUpperCase() + key.slice(1) + 'Async'](styleId(props[key], context)));
    } else await set(key, PAINT_PROPS.includes(key) ? await nativePaints(props[key], context) : props[key]);
  }
  for (const key of last) if (props[key] !== undefined) await set(key, props[key]);
  for (const key of Object.keys(bound)) {
    const variable = await variableOf(bound[key].var, context);
    try { await write(() => target.setBoundVariable(key, variable)); }
    catch (error) { throw new Error(key + ': ' + error.message); }
  }
}
/** The IDs of a node and of all below it. An instance counts as one: nobody can put a layer into it. */
function idsIn(value, ids = new Set()) {
  ids.add(value.id);
  if (value.type !== 'INSTANCE' && 'children' in value) for (const child of value.children) idsIn(child, ids);
  return ids;
}
/** Removes a node that could not be finished, unless something is in it that is not in `own`: that is the person's, put there while Figma worked. Never throws, so that the first error is reported. */
async function discard(target, own, context) {
  try {
    if (target.removed) return;
    if (target.type === 'PAGE') await target.loadAsync();
    if ([...idsIn(target)].every(item => own.has(item))) { await change(target, context, () => target.remove()); return; }
  } catch (_) { /* Then it stays too. */ }
  context.stayed = target.id; // The outermost is the last to come here.
}
async function create(spec, context, parent, own = new Set()) {
  parent = parent || await landing(spec, context);
  const created = made(figma[FACTORIES[spec.kind]](), 'node', context);
  own.add(created.id);
  try {
    parent.appendChild(created);
    remember(spec.ref, created, context);
    await properties(created, spec.props, context);
    if (spec.children !== undefined) {
      assert('appendChild' in created, 'This node cannot contain children');
      for (const child of spec.children) await create(child, context, created, own);
    }
    return created;
  } catch (error) { await discard(created, own, context); throw error; }
}
const stylesOf = kind => figma['getLocal' + STYLE_LABELS[kind] + 'StylesAsync']();
function styleInfo(style) {
  const result = { id: style.id, type: style.type };
  for (const prop of STYLE_PROPS[style.type]) result[prop] = style[prop];
  return result;
}
/** Every local style with its native values. */
async function localStyles() {
  const data = [];
  for (const kind of Object.keys(STYLE_PROPS)) data.push(...(await stylesOf(kind)).map(styleInfo));
  return data;
}
async function localVariables() { return { collections: (await figma.variables.getLocalVariableCollectionsAsync()).map(collectionInfo), variables: (await figma.variables.getLocalVariablesAsync()).map(variableInfo) }; }
function compactStyle(style) {
  const result = {};
  for (const key of Object.keys(style)) if (!same(style[key], DEFAULTS[key])) result[key] = key === 'paints' ? style.paints.map(compactPaint) : compactValue(key, style[key]);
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
function variableInfo(v) { return Object.assign({ id: v.id, name: v.name, resolvedType: v.resolvedType, variableCollectionId: v.variableCollectionId, valuesByMode: v.valuesByMode, scopes: v.scopes }, v.description && { description: v.description }, Object.keys(v.codeSyntax).length && { codeSyntax: v.codeSyntax }); }
async function handoff(root, context, maxNodes) {
  const pending = new Map(), visited = new Set(), components = [], warnings = [];
  let count = 0;
  async function capture(value, depth) {
    assert(depth <= 64 && ++count <= maxNodes, 'Handoff exceeds node/depth limit; export a smaller frame');
    visited.add(value.id);
    const data = trimmed(await snapshot(value, 0, { remaining: 0 }));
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
async function combine(command, context, factory) {
  const nodes = [];
  for (const nodeId of command.nodeIds) {
    const target = await loadedNode(nodeId, context);
    assert(!['DOCUMENT', 'PAGE'].includes(target.type) && target.parent, 'Only scene nodes can be combined'); nodes.push(target);
  }
  assert(new Set(nodes.map(n => n.id)).size === nodes.length, 'Duplicate nodes');
  const parent = command.parentId ? await parentNode(command.parentId, context) : nodes[0].parent;
  if (command.index !== undefined) checkIndex(command.index, parent);
  // Figma has already moved the sources; a later failure is covered by the command's Undo boundary.
  const result = made(await change(nodes, context, () => figma[factory](nodes, parent, command.index)), 'node', context);
  await properties(result, command.props, context);
  return answer(remember(command.ref, result, context), command, context);
}
/** Deletes a style, a variable or a collection, and names it. `more`: what goes with it. */
async function erase(target, context, more) {
  const { id: targetId, name } = target;
  await change([target].concat(more || []), context, () => target.remove());
  return { id: targetId, name };
}
async function operation(command, context) {
  const brief = value => answer(value, command, context);
  switch (command.op) {
    case 'handoff': {
      const { maxNodes = 500 } = command, root = await loadedNode(command.nodeId, context);
      assert(!['DOCUMENT', 'PAGE'].includes(root.type), 'Choose a frame or component for handoff');
      return handoff(root, context, maxNodes);
    }
    case 'context': return { document: figma.root.name, page: { id: figma.currentPage.id, name: figma.currentPage.name }, selection: figma.currentPage.selection.map(n => ({ id: n.id, type: n.type, name: n.name })) };
    case 'document': {
      const page = figma.currentPage, short = p => ({ id: p.id, name: p.name });
      const item = n => ({ id: n.id, type: n.type, name: n.name, x: round(n.x, 100), y: round(n.y, 100), width: round(n.width, 100), height: round(n.height, 100) });
      return { name: figma.root.name, page: short(page), pages: figma.root.children.map(short), selection: page.selection.map(item), nodes: page.children.slice(0, 200).map(item), truncated: page.children.length > 200 };
    }
    case 'selection': {
      const nodes = [];
      for (const raw of await Promise.all(figma.currentPage.selection.map(n => snapshot(n, 2, { remaining: 200 })))) nodes.push(await styled(raw, context));
      return nodes;
    }
    case 'get': {
      const { depth = 2, fields } = command;
      const raw = await snapshot(await loadedNode(command.nodeId, context), depth, { remaining: 500, whole: !!fields && fields.includes('vectorPaths') });
      if (command.raw === true) return fields ? picked(raw, fields) : trimmed(raw);
      return fields ? compact(raw, fields) : styled(raw, context);
    }
    case 'tree': {
      const { depth = 3, maxNodes = 300 } = command;
      return outline(command.nodeId === undefined ? context.page : await loadedNode(command.nodeId, context), depth, maxNodes);
    }
    case 'find': return find(command, context);
    case 'colors': {
      const { maxNodes = 5000 } = command;
      return colorsOf(await loadedNode(command.nodeId, context), maxNodes, command.hex && hex(color(command.hex))); // Written the way the answer writes it.
    }
    case 'palette': {
      const { count = 6, points, base, harmony = base !== undefined } = command, result = {};
      let { data } = command;
      if (data !== undefined) imageBytes(data); // Refuses what is too large or not base64.
      else if (command.nodeId !== undefined) {
        const target = await loadedNode(command.nodeId, context);
        assert('width' in target, 'palette needs a node with a size and a page has none; choose a frame');
        data = figma.base64Encode(await target.exportAsync({ format: 'PNG', constraint: fitting(target, 256) }));
      }
      let seen = [];
      if (data !== undefined) {
        const picture = await decode(data, points);
        if (harmony) seen = quantize(picture.rgba, Math.max(count, 6)).map(item => toRgb(item.hex)).filter(hasColor); // A small `count` can leave out the colour of the logo.
        Object.assign(result, { colors: quantize(picture.rgba, count) }, points && { points: picture.points.map(([r, g, b, a]) => hex({ r: r / 255, g: g / 255, b: b / 255, a: a / 255 })) });
      }
      if (!harmony) return result;
      const vivid = seen.filter(rgb => !isPale(rgb)), pool = vivid.length ? vivid : seen, from = base === undefined ? pool[0] : toRgb(base);
      if (!from) return Object.assign(result, { warnings: ['harmony: found no colour strong enough to build on in this picture; give one as "base"'] });
      return Object.assign(result, { harmony: harmonies(from, pool.filter(rgb => !same(rgb, from)), harmony === true ? Object.keys(HARMONIES) : [harmony]) });
    }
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
      const props = Object.assign({}, command.props || {}, { fills: [{ type: 'IMAGE', data: command.data, scaleMode: command.scaleMode || 'FILL' }] });
      return brief(await create({ kind: 'RECTANGLE', parentId: command.parentId, ref: command.ref, props }, context));
    }
    case 'component.fromNode': {
      const target = await node(command.nodeId, context);
      assert(!['DOCUMENT', 'PAGE', 'COMPONENT', 'COMPONENT_SET'].includes(target.type), 'Choose a scene node that is not already a component');
      return brief(remember(command.ref, made(await change(target, context, () => figma.createComponentFromNode(target)), 'node', context), context));
    }
    case 'node.update': {
      const target = await node(command.nodeId, context);
      assert(target.type !== 'DOCUMENT' && target.type !== 'PAGE', 'Use page commands for pages');
      if (command.parentId) {
        const parent = await parentNode(command.parentId, context);
        if (command.index !== undefined) checkIndex(command.index, parent);
        await change(target, context, () => command.index === undefined ? parent.appendChild(target) : parent.insertChild(command.index, target));
      }
      // Seen in live Figma: new characters give the whole text the style of its first character, and nothing says so.
      const { characters } = Object(command.props), parts = target.type === 'TEXT' && characters !== undefined && characters !== target.characters && [...RANGE_PROPS].some(key => target[key] === figma.mixed);
      await properties(target, command.props, context);
      return parts ? Object.assign(await brief(target), { warnings: ['characters: the parts of this text had styles of their own, and now all of it has the style of its first character; text.range sets them again.'] }) : brief(target);
    }
    case 'node.delete': {
      assert(command.confirm === true, 'node.delete requires confirm: true');
      const target = await node(command.nodeId, context);
      assert(!['DOCUMENT', 'PAGE'].includes(target.type), 'Cannot delete a document or page');
      const result = await brief(target); await change(target, context, () => target.remove()); return result;
    }
    case 'node.clone': {
      const original = await node(command.nodeId, context);
      assert('clone' in original && !['DOCUMENT', 'PAGE'].includes(original.type), 'Cannot clone this node');
      const parent = await landing(command, context), clone = made(original.clone(), 'node', context), own = idsIn(clone);
      try {
        parent.appendChild(clone);
        await properties(clone, command.props, context);
        return await brief(remember(command.ref, clone, context));
      } catch (error) { await discard(clone, own, context); throw error; }
    }
    case 'component.instance': {
      const component = await componentOf(command, context), parent = await landing(command, context);
      const instance = made(component.createInstance(), 'node', context), own = idsIn(instance);
      try {
        parent.appendChild(instance);
        await properties(instance, command.props, context);
        if (command.componentProperties) await change(instance, context, () => instance.setProperties(command.componentProperties));
        return await brief(remember(command.ref, instance, context));
      } catch (error) { await discard(instance, own, context); throw error; }
    }
    case 'component.variants': {
      const components = [];
      for (const componentId of command.componentIds) {
        const component = await loadedNode(componentId, context);
        assert(component.type === 'COMPONENT', 'Expected a COMPONENT'); components.push(component);
      }
      assert(new Set(components.map(c => c.id)).size === components.length, 'Duplicate components');
      // Without parentId the set stays where its components are, when they are all in one place. For a variant that is where its present set is.
      const homes = new Map(components.map(c => (variantSet(c) || c).parent).map(home => [home && home.id, home]));
      const parent = !command.parentId && homes.size === 1 && [...homes.values()][0] || await landing(command, context);
      const set = made(await change(components, context, () => figma.combineAsVariants(components, parent)), 'node', context);
      await properties(set, command.props, context);
      return brief(remember(command.ref, set, context));
    }
    case 'component.property': {
      const component = await node(command.nodeId, context);
      assert(['COMPONENT', 'COMPONENT_SET'].includes(component.type), 'Expected component or component set');
      const propertyName = await change(component, context, () => component.addComponentProperty(required(command.name, 'name'), command.type, command.defaultValue));
      return Object.assign(await brief(component), { propertyName });
    }
    case 'component.property.update': {
      const { component, key, type } = await componentProperty(command, context), { name, defaultValue } = command;
      assert(defaultValue === undefined || !['VARIANT', 'SLOT'].includes(type), 'Figma cannot set the defaultValue of a ' + type + ' property');
      const edit = Object.assign({}, name !== undefined && { name }, defaultValue !== undefined && { defaultValue });
      const propertyName = await change(component, context, () => component.editComponentProperty(key, edit));
      return Object.assign(await brief(component), { propertyName });
    }
    case 'component.property.delete': {
      const { component, key, type } = await componentProperty(command, context);
      assert(type !== 'VARIANT', 'Figma cannot delete a VARIANT property; it is in the names of the variants, so rename those');
      await change(component, context, () => component.deleteComponentProperty(key));
      return Object.assign(await brief(component), { propertyName: key });
    }
    case 'instance.properties': {
      const instance = await node(command.nodeId, context);
      assert(instance.type === 'INSTANCE', 'Expected instance');
      await change(instance, context, () => instance.setProperties(command.properties)); return brief(instance);
    }
    case 'instance.swap': {
      const instance = await loadedNode(command.nodeId, context);
      assert(instance.type === 'INSTANCE', 'Expected instance');
      const component = await componentOf(command, context);
      await change(instance, context, () => instance.swapComponent(component)); return brief(instance);
    }
    case 'instance.detach': {
      const instance = await loadedNode(command.nodeId, context);
      assert(instance.type === 'INSTANCE', 'Expected instance');
      return brief(remember(command.ref, made(await change([instance].concat(hostsOf(instance)), context, () => instance.detachInstance()), 'node', context), context));
    }
    case 'style.upsert': {
      const found = command.id === undefined ? null : await styleOf(command.id, context), kind = found ? found.type : command.kind;
      assert(command.kind === undefined || command.kind === kind, command.id + ' is a ' + kind + ' style');
      const name = required(command.name !== undefined ? command.name : Object(command.props).name || found.name, 'name');
      const existing = upserted(found, name, (await stylesOf(kind)).filter(s => s.name === name), 'Ambiguous style name: ' + name);
      const style = existing || made(figma['create' + STYLE_LABELS[kind] + 'Style'](), 'style', context);
      try {
        await properties(style, Object.assign({}, command.props || {}, { name }), context);
        remember(command.ref, style, context); return { id: style.id };
      } catch (error) { if (!existing) await change(style, context, () => style.remove()); throw error; }
    }
    case 'style.delete': return erase(await styleOf(command.styleId, context), context);
    case 'collection.upsert': {
      const found = command.id === undefined ? null : await collectionOf(command.id, context);
      const name = required(command.name === undefined ? found.name : command.name, 'name');
      // Starter-compatible default: use the collection's single existing mode.
      const existing = upserted(found, name, (await figma.variables.getLocalVariableCollectionsAsync()).filter(c => c.name === name), 'Ambiguous collection name');
      const collection = existing || made(figma.variables.createVariableCollection(name), 'collection', context);
      try {
        if (collection.name !== name) await change(collection, context, () => { collection.name = name; });
        if (command.modeName) await change(collection, context, () => collection.renameMode(collection.defaultModeId, required(command.modeName, 'modeName')));
        remember(command.ref, collection, context); return { id: collection.id };
      } catch (error) { if (!existing) await change(collection, context, () => collection.remove()); throw error; }
    }
    case 'collection.mode': {
      const collection = await collectionOf(command.collectionId, context), { name } = command;
      let modeId = command.modeId === undefined ? undefined : modeOf(collection, command.modeId);
      refuseTaken(name, collection.modes.filter(mode => mode.name === name && mode.modeId !== modeId).map(mode => 'mode ' + mode.modeId)[0]);
      if (modeId) await change(collection, context, () => collection.renameMode(modeId, name));
      else modeId = await change(collection, context, () => collection.addMode(name)); // Past the plan's limit Figma refuses, in its own words.
      return { id: collection.id, modeId };
    }
    case 'collection.delete': {
      const collection = await collectionOf(command.collectionId, context), variables = (await figma.variables.getLocalVariablesAsync()).filter(v => v.variableCollectionId === collection.id);
      return Object.assign(await erase(collection, context, variables), { variables: variables.length });
    }
    case 'variable.upsert': {
      const found = command.id === undefined ? null : await variableOf(command.id, context);
      const collection = await collectionOf(found ? found.variableCollectionId : command.collectionId, context);
      assert(!found || command.collectionId === undefined || id(command.collectionId, context) === collection.id, 'A variable cannot move to another collection');
      const name = required(command.name === undefined ? found.name : command.name, 'name'), type = command.type === undefined ? found.resolvedType : command.type;
      const existing = upserted(found, name, (await figma.variables.getLocalVariablesAsync()).filter(v => v.variableCollectionId === collection.id && v.name === name), 'Ambiguous variable name');
      assert(!existing || existing.resolvedType === type, 'Existing variable has another type');
      const variable = existing || made(figma.variables.createVariable(name, collection, type), 'variable', context);
      try {
        const values = []; // All read before the first write.
        for (const key of Object.keys(command.values || {})) values.push([modeOf(collection, key), await variableValue(command.values[key], type, context)]);
        if (command.value !== undefined) {
          values.push([command.modeId || collection.defaultModeId, await variableValue(command.value, type, context)]);
          assert(collection.modes.some(m => m.modeId === values[0][0]), 'Mode not found');
        }
        const write = action => change(variable, context, action);
        if (variable.name !== name) await write(() => { variable.name = name; });
        for (const [modeId, value] of values) await write(() => variable.setValueForMode(modeId, value));
        if (command.scopes) await write(() => { variable.scopes = command.scopes; });
        if (command.description !== undefined) await write(() => { variable.description = command.description; });
        for (const platform of Object.keys(command.codeSyntax || {})) {
          const code = command.codeSyntax[platform];
          if (code !== null) await write(() => variable.setVariableCodeSyntax(platform, code));
          else if (platform in variable.codeSyntax) await write(() => variable.removeVariableCodeSyntax(platform)); // Figma refuses one that is not there.
        }
        remember(command.ref, variable, context); return { id: variable.id };
      } catch (error) { if (!existing) await change(variable, context, () => variable.remove()); throw error; }
    }
    case 'variable.delete': return erase(await variableOf(command.variableId, context), context);
    case 'variable.bind': {
      const target = await node(command.nodeId, context);
      const variable = command.variableId === null ? null : await variableOf(command.variableId, context);
      if (['fills', 'strokes'].includes(command.field)) {
        const values = target[command.field];
        const index = command.index === undefined ? 0 : command.index;
        assert(Array.isArray(values) && Number.isInteger(index) && values[index] && values[index].type === 'SOLID', 'Binding requires a solid paint');
        await change(target, context, () => { target[command.field] = values.map((p, i) => i === index ? figma.variables.setBoundVariableForPaint(p, 'color', variable) : p); });
      } else {
        if (target.type === 'TEXT') await loadFonts(target);
        await change(target, context, () => target.setBoundVariable(required(command.field, 'field'), variable));
      }
      return brief(target);
    }
    case 'page.create': {
      const page = made(figma.createPage(), 'node', context);
      try { page.name = required(command.name, 'name'); await openPage(page, context); return await brief(remember(command.ref, page, context)); }
      catch (error) { await discard(page, new Set([page.id]), context); throw error; }
    }
    case 'page.update': {
      const page = await node(command.nodeId, context); assert(page.type === 'PAGE', 'Expected page');
      await change(page, context, () => { page.name = command.name; }); return brief(page);
    }
    case 'page.set': {
      const page = await node(command.nodeId, context); assert(page.type === 'PAGE', 'Expected page');
      await openPage(page, context); return brief(page);
    }
    case 'selection.set': {
      const nodes = [];
      for (const nodeId of command.nodeIds) nodes.push(await node(nodeId, context));
      await change([], context, () => { context.page.selection = nodes; });
      if (nodes.length && command.zoom !== false && figma.currentPage.id === context.page.id) figma.viewport.scrollAndZoomIntoView(nodes);
      return command.return === 'node' ? answers(nodes, command, context) : { ids: nodes.map(n => n.id) };
    }
    case 'node.group': case 'node.flatten': return combine(command, context, COMBINE[command.op]);
    case 'node.boolean': return combine(command, context, COMBINE[command.operation]);
    case 'node.ungroup': {
      const target = await loadedNode(command.nodeId, context);
      assert('children' in target && !['DOCUMENT', 'PAGE', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE'].includes(target.type), 'Ungroup a GROUP, FRAME or BOOLEAN_OPERATION');
      const { id: groupId } = target, children = await change(target, context, () => figma.ungroup(target));
      if (context.before.get(groupId).made) for (const child of children) made(child, 'node', context); // Until now they went with it.
      return command.return === 'node' ? answers(children, command, context) : { id: groupId, childIds: children.map(n => n.id) };
    }
    case 'text.range': {
      const target = await node(command.nodeId, context);
      assert(target.type === 'TEXT', 'Expected a TEXT node');
      await loadFonts(target);
      for (const range of command.ranges) {
        const { start, end } = range;
        assert(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= target.characters.length, 'Range must satisfy 0 <= start < end <= text length');
        // A read names the text of each part; it is a check here, not a replacement.
        assert(range.characters === undefined || range.characters === target.characters.slice(start, end), 'characters of the range at ' + start + ' is not the text there; replace text with node.update');
        const keys = Object.keys(range).filter(k => RANGE_PROPS.has(k)).sort((a, b) => (b === 'fontName') - (a === 'fontName'));
        const style = await loadTextStyle(range.textStyleId, context);
        for (const key of keys) {
          const setter = 'setRange' + key[0].toUpperCase() + key.slice(1);
          if (key.endsWith('StyleId')) await change(target, context, () => target[setter + 'Async'](start, end, styleId(range[key], context)));
          else if (!style || !FONT_PROPS.includes(key) || !holds(style, key, range[key])) { // As in properties(): the style stays linked.
            if (key === 'fontName') await loadFont(range[key]);
            const value = key === 'fills' ? await nativePaints(range[key], context) : range[key];
            await change(target, context, () => target[setter](start, end, value));
          }
        }
      }
      return brief(target);
    }
    case 'svg.create': {
      required(command.svg, 'svg', 1000000);
      const parent = await landing(command, context), svg = made(figma.createNodeFromSvg(command.svg), 'node', context), own = idsIn(svg);
      try {
        parent.appendChild(svg);
        await properties(svg, command.props, context);
        return await brief(remember(command.ref, svg, context));
      } catch (error) { await discard(svg, own, context); throw error; }
    }
    case 'export': {
      const target = await loadedNode(command.nodeId, context);
      const { format = 'PNG', scale = 1, max } = command, options = { format };
      if (format === 'PNG' || format === 'JPG') options.constraint = { type: 'SCALE', value: scale };
      if (max !== undefined) {
        assert('width' in target, 'max needs the size of a node and a page has none; export a frame');
        options.constraint = fitting(target, max);
      }
      return { format, data: encoded(await target.exportAsync(options), context) };
    }
    case 'image.get': {
      const target = await loadedNode(command.nodeId, context), fills = Array.isArray(target.fills) ? target.fills : [];
      const index = command.index === undefined ? fills.findIndex(paint => paint.type === 'IMAGE') : command.index, paint = fills[index];
      assert(paint || command.index !== undefined, target.id + ' has no image fill');
      assert(paint && paint.type === 'IMAGE', 'fills[' + index + '] of ' + target.id + ' is not an image');
      const image = paint.imageHash && figma.getImageByHash(paint.imageHash);
      assert(image, 'The image in fills[' + index + '] of ' + target.id + ' is not available in this document');
      return { hash: paint.imageHash, data: encoded(await image.getBytesAsync(), context) };
    }
    default: throw new Error('Unknown operation: ' + command.op);
  }
}
/** Up to three of the names, the most similar first; none when nothing is close. */
function nearest(wrong, names) {
  const word = clip(String(wrong), 40).toLowerCase(), ranked = [];
  for (const name of names) {
    const other = name.toLowerCase();
    let row = Array.from({ length: other.length + 1 }, (_, i) => i); // edit distance
    for (let i = 1; i <= word.length; i++) {
      const next = [i];
      for (let j = 1; j <= other.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (word[i - 1] === other[j - 1] ? 0 : 1)));
      row = next;
    }
    const distance = word.length > 2 && other.includes(word) ? 1 : row[other.length];
    if (distance <= Math.max(word.length, other.length) / 2) ranked.push([distance, name]);
  }
  return ranked.sort((a, b) => a[0] - b[0]).slice(0, 3).map(item => item[1]);
}
const close = (name, names, prefix) => { const list = nearest(name, names); return list.length ? '; nearest: ' + list.map(item => prefix + item).join(', ') : ''; };
/** What is wrong with the first field that is not in `names`, as { field, message }. Ignoring it would answer ok to a command that did something else. */
function stray(value, names) {
  const key = Object.keys(value).find(name => value[name] !== undefined && !names.includes(name));
  if (key !== undefined) return { field: clip(key, 40), message: 'unknown field' + (key === 'atomic' ? '; it stands beside "commands", for the whole batch' : close(key, names, '') || '; allowed: ' + names.filter(name => name !== 'op').join(', ')) };
}
function refusal(commands, index, field, message) {
  const { op } = Object(Object(commands)[index]);
  return Object.assign(new Error('Operation ' + index + (typeof op === 'string' && field !== 'op' ? ' (' + op + ')' : '') + ', ' + field + ': ' + message), { failedIndex: index, field });
}
/** The first of these properties that `has` does not know. A shorthand stands for what it sets, and "MIXED" of a whole for nothing. */
const lacking = (input, has) => Object.keys(input || {}).find(key => !(input[key] === 'MIXED' && partsOf(key).length) && !has(key === 'padding' ? PADDINGS[0] : FONT_BINDINGS.includes(key) ? 'fontName' : key));
/**
 * Refuses a batch that cannot succeed, before anything runs. Checks what this file fixes: operations, fields, property names, refs,
 * the node limit and its own short forms, and what a new node of a kind is known to lack. Which value a property takes is for Figma to say.
 * Returns the IDs that the batch names, for checkIds().
 */
function validate(commands) {
  let index = 0, created = 0;
  const later = new Map(), defined = new Map(), ids = []; // ref → operation that makes it
  const refuse = (field, message) => { throw refusal(commands, index, field, message); };
  const found = value => value === undefined ? 'missing' : 'found ' + clip(JSON.stringify(value), 24);
  const check = (passes, field, value, needed) => { if (!passes) refuse(field, found(value) + '; needs ' + needed); };
  const reference = (value, field, kind, needed) => {
    check(typeof value === 'string' && value, field, value, needed || 'an ID or the $ref of an earlier operation');
    if (value[0] !== '$') { if (kind) ids.push({ index, field, kind, value }); return; }
    if (defined.has(value.slice(1))) return;
    const name = clip(value, 40), at = later.get(value.slice(1));
    refuse(field, at === undefined ? name + ' is never defined' + close(value.slice(1), defined.keys(), '$') : name + ' is defined later' + (at === index ? ' in this operation' : ', by operation ' + at) + '; it has to come first');
  };
  const define = (ref, field) => {
    if (ref === undefined) return;
    check(typeof ref === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(ref), field, ref, 'a letter, then up to 63 letters, digits, - or _');
    if (defined.has(ref)) refuse(field, quoted(ref, 40) + ' is already the ref of operation ' + defined.get(ref));
    defined.set(ref, index);
  };
  const hexOrVariable = (value, field) => {
    if (typeof value.color === 'string') check(HEX.test(value.color), field, value.color, '"#RRGGBB" or "#RRGGBBAA"');
    if (value.var !== undefined) reference(value.var, field, 'variable', 'a variable ID or $ref in "var"');
  };
  const image = (value, field) => check(typeof value === 'string' && value, field, value, 'an image as base64; in a file for design-bridge run, give its path in "file" instead');
  const paint = (value, field) => {
    const needed = '"#RRGGBB", "#RRGGBBAA", a variable ID, a $ref, or an object with color, var or type';
    if (typeof value === 'string' && /^(\$|VariableID:)/.test(value)) return reference(value, field, 'variable');
    if (typeof value === 'string') return check(HEX.test(value), field, value, needed);
    check(isObject(value) && (value.color !== undefined || value.var !== undefined || value.type !== undefined), field, value, needed);
    if (value.type === undefined || value.type === 'SOLID') hexOrVariable(value, field);
    else if (value.type === 'IMAGE' && value.data !== undefined) image(value.data, field + '.data');
    else if (Array.isArray(value.gradientStops)) value.gradientStops.forEach((stop, i) => { if (isObject(stop)) hexOrVariable(stop, field + '.gradientStops[' + i + ']'); });
  };
  const paints = (value, field) => {
    check(Array.isArray(value), field, value, 'an array of paints');
    value.forEach((item, i) => paint(item, field + '[' + i + ']'));
  };
  /** Fields whose names are fixed: node and style props, and the ranges of a text. */
  const named = (values, names, at) => {
    for (const key of Object.keys(values)) {
      const value = values[key], field = at + '.' + clip(key, 40), binds = isBinding(value) && names !== RANGE_INPUT;
      if (!names.has(key) && !(binds && names.has('fontName') && FONT_BINDINGS.includes(key))) {
        const hint = { boundVariables: '; bind with {"<property>":{"var":"<variable ID>"}}', textSegments: '; give it to text.range as ranges' }[key] || close(key, names, '');
        refuse(field, 'unknown property' + (hint || (names === NODE_INPUT ? '; get shows the names in use' : '; allowed: ' + [...names === RANGE_INPUT ? RANGE_PROPS : names].join(', '))));
      }
      if (value === 'MIXED' && !['name', 'characters', 'description'].includes(key)) {
        const parts = partsOf(key);
        if (!parts.length) refuse(field, '"MIXED" only marks a read; style the parts with text.range, which takes textSegments as ranges');
        if (!parts.every(part => part in values)) refuse(field, '"MIXED" only marks a read; write ' + parts.join(', '));
      } else if (PAINT_PROPS.includes(key)) paints(value, field);
      else if (key === 'padding') {
        const sides = [].concat(value);
        check((!Array.isArray(value) || [2, 4].includes(sides.length)) && sides.every(side => Number.isFinite(side) || isBinding(side)), field, value, 'a number, [vertical, horizontal] or [top, right, bottom, left]');
        for (const side of sides) if (isBinding(side)) reference(side.var, field, 'variable');
      } else if (binds) reference(value.var, field, 'variable', 'a variable ID or $ref in "var"');
      else if (key.endsWith('StyleId') && value !== '') reference(value, field, 'style', 'a style ID, a $ref, or "" for none');
      else if (names === NODE_INPUT && (key === 'width' || key === 'height')) check(value >= 0.01 && Number.isFinite(value) || key === 'height' && value === 0, field, value, 'a number above 0'); // The height of a line is 0.
    }
  };
  const props = (value, names, at) => { if (value) { check(isObject(value), at, value, 'an object'); named(value, names, at); } };
  const count = field => { if (++created > 500) refuse(field, 'node 501 of this batch; at most 500 fit, send the rest in another batch'); };
  const known = (value, names, at) => { const other = stray(value, names); if (other) refuse(at + other.field, other.message); };
  /** Properties that a new node of this kind does not have. */
  const fitting = (kind, values, at) => {
    const key = lacking(values, name => !lacks(kind, name));
    if (key) refuse(at + '.' + key, kind + ' does not support ' + key);
    if (kind !== 'LINE' && Object(values).height === 0) refuse(at + '.height', 'found 0; needs a number above 0');
  };
  const nodeSpec = (spec, at) => {
    check(isObject(spec), at.slice(0, -1), spec, 'an object with a kind');
    if (at) known(spec, Object.keys(SPEC), at); // The fields of the operation itself have been checked.
    count(at.slice(0, -1) || 'op');
    check(Object.prototype.hasOwnProperty.call(FACTORIES, spec.kind), at + 'kind', spec.kind, Object.keys(FACTORIES).join(', '));
    props(spec.props, NODE_INPUT, at + 'props');
    fitting(spec.kind, spec.props, at + 'props');
    define(spec.ref, at + 'ref');
    if (spec.children === undefined) return;
    if (!HOLDERS.includes(spec.kind)) refuse(at + 'children', spec.kind + ' cannot contain children');
    check(Array.isArray(spec.children), at + 'children', spec.children, 'an array of nodes');
    spec.children.forEach((child, i) => nodeSpec(child, at + 'children[' + i + '].'));
  };
  const ranges = (value, field) => {
    check(Array.isArray(value) && value.length > 0 && value.length <= 200, field, value, 'an array of 1–200 ranges');
    value.forEach((range, i) => {
      const at = field + '[' + i + ']';
      check(isObject(range), at, range, 'an object with start and end');
      for (const key of ['start', 'end']) check(Number.isInteger(range[key]) && range[key] >= 0, at + '.' + key, range[key], 'a character offset');
      check(range.start < range.end, at + '.end', range.end, 'an offset after start');
      named(range, RANGE_INPUT, at);
    });
  };
  const forms = {
    '-': () => {},
    id: (value, field, { op }) => reference(value, field, field === 'id' ? BY_ID[op][0] : ID_OF[field] || 'node'),
    'id?': (value, field, command) => { if (value !== undefined) forms.id(value, field, command); },
    'id|null': (value, field) => { if (value !== null) reference(value, field, 'variable', 'a variable ID, a $ref, or null to unbind'); },
    main: (value, field) => { if (value !== undefined) reference(value, field); }, // Of a library too, which the document does not have.
    place: (value, field, { parentId }) => {
      if (value === undefined) return;
      check(Number.isInteger(value) && value >= 0, field, value, 'a place among the children, from 0');
      if (parentId === undefined) refuse(field, 'needs parentId beside it, also to reorder in the same parent');
    },
    filter: (value, field, command) => {
      if (['name', 'type', 'text', 'component'].every(key => command[key] === undefined)) refuse(field, 'missing; find needs name, type, text or component');
      forms['text?'](value, field);
    },
    fields: (value, field) => {
      if (value === undefined) return;
      check(Array.isArray(value) && value.length > 0, field, value, 'an array of property names');
      value.forEach((item, i) => { if (!FIELDS.has(item)) refuse(field + '[' + i + ']', 'unknown property, ' + found(item) + close(item, FIELDS, '')); });
    },
    hex: (value, field) => check(value === undefined || typeof value === 'string' && HEX.test(value), field, value, '"#RRGGBB" or "#RRGGBBAA"'),
    base: (value, field) => {
      forms.hex(value, field);
      check(value === undefined || hasColor(toRgb(value)), field, value, 'a colour to build on; this one is too pale, too dark or too grey');
    },
    points: (value, field) => {
      const percent = item => Number.isFinite(item) && item >= 0 && item <= 100;
      check(value === undefined || Array.isArray(value) && value.length > 0 && value.length <= 50 && value.every(point => Array.isArray(point) && point.length === 2 && point.every(percent)), field, value, '1–50 pairs [x, y], each in percent of the picture, 0–100');
    },
    scale: (value, field, command) => { check(value === undefined || Number.isFinite(value) && value >= 0.1 && value <= 4, field, value, 'a number, 0.1–4'); forms.pixels(value, field, command); },
    max: (value, field, command) => {
      check(value === undefined || Number.isFinite(value) && value >= 1, field, value, 'a number of pixels, at least 1'); forms.pixels(value, field, command);
      check(value === undefined || command.scale === undefined, field, value, 'to be left out when scale is given');
    },
    pixels: (value, field, { format }) => check(value === undefined || ['PNG', 'JPG', undefined].includes(format), field, value, 'to be left out for ' + format),
    text: (value, field) => check(typeof value === 'string' && value, field, value, 'a nonempty string'),
    object: (value, field) => check(isObject(value), field, value, 'an object'),
    image,
    'image|nodeId': (value, field, { nodeId, base, count, points }) => {
      if (nodeId !== undefined) check(value === undefined, field, value, 'to be left out when nodeId is given');
      else if (value === undefined && base !== undefined) {
        check(count === undefined, 'count', count, 'to be left out without a picture'); check(points === undefined, 'points', points, 'to be left out without a picture');
      }
      else if (value === undefined) refuse('nodeId', 'missing; needs a node ID, an image in "file", or for a harmony a colour in "base"');
      else image(value, field);
    },
    props: (value, field, { op, kind }) => {
      if (op === 'image.create') fitting('RECTANGLE', value, field);
      props(op === 'image.create' && value ? Object.assign({}, value, { fills: [] }) : value, op === 'style.upsert' ? new Set(kind === undefined ? [].concat(...Object.values(STYLE_PROPS)) : STYLE_PROPS[kind]) : NODE_INPUT, field); // The image replaces fills.
    },
    ref: define,
    node: (_value, _field, command) => nodeSpec(command, ''),
    ranges,
    'text?': (value, field) => { if (value !== undefined) forms.text(value, field); },
    'string?': (value, field) => check(value === undefined || typeof value === 'string', field, value, 'a string'),
    'name|defaultValue': (value, field, { defaultValue }) => {
      if (value !== undefined || defaultValue === undefined) check(typeof value === 'string' && value, field, value, 'a new name, or give a defaultValue');
      check(defaultValue === undefined || ['string', 'boolean'].includes(typeof defaultValue), 'defaultValue', defaultValue, 'a string or a boolean');
    },
    variant: (value, field) => {
      if (value === undefined) return;
      check(isObject(value) && Object.keys(value).length > 0, field, value, 'an object like {"Size":"Large"}');
      for (const key of Object.keys(value)) check(typeof value[key] === 'string', field + '.' + clip(key, 40), value[key], 'a string');
    },
    codeSyntax: (value, field) => {
      if (value === undefined) return;
      check(isObject(value), field, value, 'an object like {"WEB":"var(--ink)"}');
      for (const key of Object.keys(value)) {
        if (!PLATFORMS.includes(key)) refuse(field + '.' + clip(key, 40), 'unknown platform; allowed: ' + PLATFORMS.join(', '));
        check(value[key] === null || typeof value[key] === 'string' && value[key], field + '.' + key, value[key], 'a nonempty string, or null to remove it');
      }
    },
    values: (value, field, command) => {
      if (value === undefined) return;
      check(isObject(value) && Object.keys(value).length > 0, field, value, 'an object with a value per mode name or mode ID');
      for (const key of Object.keys(value)) forms.variable(value[key], field + '.' + clip(key, 40), { type: command.type });
    },
    variable: (value, field, { type, values }) => {
      if (values !== undefined) return check(value === undefined, field, value, 'to be left out when values is given');
      check(value !== undefined, field, value, 'a value');
      if (value && value.alias) reference(value.alias, field + '.alias', 'variable');
      else if (type === 'COLOR' && typeof value === 'string') check(HEX.test(value), field, value, '"#RRGGBB", "#RRGGBBAA", an RGBA object or {"alias": id}');
    }
  };
  if (!Array.isArray(commands) || !commands.length || commands.length > 200) refuse('commands', 'a batch needs an array of 1–200 commands');
  commands.forEach((command, i) => {
    const makes = Object(OPERATIONS[Object(command).op]).ref, specs = makes ? [command] : [];
    for (const spec of specs) if (isObject(spec)) {
      if (!later.has(spec.ref)) later.set(spec.ref, i);
      if (makes === 'node' && Array.isArray(spec.children)) for (const child of spec.children) specs.push(child);
    }
  });
  for (; index < commands.length; index++) {
    const command = commands[index];
    check(isObject(command), 'op', command, 'an object with an op');
    if (command.op === 'batch') refuse('op', 'nested batches are unsupported');
    if (!Object.prototype.hasOwnProperty.call(OPERATIONS, command.op)) refuse('op', found(command.op) + ', which is not an operation' + close(command.op, Object.keys(OPERATIONS), ''));
    if (command.return !== undefined && command.return !== 'node') refuse('return', found(command.return) + '; return can only be "node"');
    if (command.op === 'image.create') count('op');
    const fields = OPERATIONS[command.op];
    known(command, ['op'].concat(Object.keys(fields), READ_OPS.has(command.op) ? [] : 'return'), '');
    for (const field of Object.keys(fields)) {
      const form = fields[field], value = command[field];
      if (value === undefined && 'id' in fields && command.id !== undefined) continue; // An existing object needs only what changes.
      if (Array.isArray(form)) check(form.includes(value), field, value, form.filter(item => item !== undefined).join(', '));
      else if (isObject(form)) check(value === undefined || Number.isInteger(value) && value >= form.min && !(value > form.max), field, value, 'a whole number, ' + form.min + (form.max === undefined ? ' or more' : '–' + form.max));
      else if (typeof form === 'number') {
        check(Array.isArray(value) && value.length >= form, field, value, 'an array of at least ' + form + ' IDs');
        value.forEach((item, i) => {
          reference(item, field + '[' + i + ']', 'node');
          if (form && value.indexOf(item) < i) refuse(field + '[' + i + ']', quoted(item, 40) + ' is there twice'); // A selection takes it.
        });
      } else forms[form](value, field, command);
    }
  }
  return ids;
}
/** Refuses what the document shows cannot work: an ID that leads nowhere and, in node.update, a property that the node does not have. */
async function checkIds(ids, commands) {
  const objects = new Map(), turned = new Set();
  for (const { index, field, kind, value } of ids) {
    const { op, props } = commands[index], key = kind + ' ' + value;
    if (!objects.has(key)) {
      try { objects.set(key, await OBJECTS[kind].find(value)); } catch (_) { objects.set(key, undefined); /* Then nothing is known about it. */ }
    }
    const target = objects.get(key);
    // Not a layer of an instance: a swap or a new layer in its component can bring it before its operation runs.
    if (target === null && !value.includes(';')) throw refusal(commands, index, field, kind[0].toUpperCase() + kind.slice(1) + ' not found: ' + clip(value, 80));
    if (field !== 'nodeId') continue;
    if (['component.fromNode', 'instance.detach'].includes(op)) turned.add(value); // From here on it may be of another type.
    if (op !== 'node.update' || !target || turned.has(value)) continue;
    const other = lacking(props, name => name in target);
    if (other) throw refusal(commands, index, 'props.' + other, target.type + ' does not support ' + other);
    if (Object(props).height === 0 && target.type !== 'LINE') throw refusal(commands, index, 'props.height', 'found 0; needs a number above 0');
  }
}
async function execute(command) {
  const context = { refs: Object.create(null), bytes: 0, size: 0, textStyles: new Map(), before: new Map(), page: figma.currentPage }; // before: what the batch makes and changes, see record(). page: the one that was open at the start, until the batch opens another.
  const results = [], batch = isObject(command) && command.op === 'batch';
  let commands = batch ? command.commands : [command], mutating;
  if (!batch && isObject(command) && 'atomic' in command) { commands = [Object.assign({}, command)]; delete commands[0].atomic; }
  try {
    const other = batch && stray(command, ['op', 'commands', 'atomic']);
    if (other) throw Object.assign(new Error(other.field + ': ' + other.message), { field: other.field });
    const ids = validate(commands);
    if (![undefined, true, false].includes(command.atomic)) throw Object.assign(new Error('atomic: needs true or false'), { field: 'atomic' });
    mutating = commands.some(c => !READ_OPS.has(c.op));
    if (mutating) await checkIds(ids, commands); // Reads alone leave nothing half done, and what the first ones found is worth having.
  }
  catch (error) { return { ok: false, error: error.message, failedIndex: error.failedIndex, field: error.field, mayHaveChanges: false }; }
  const atomic = mutating && (command.atomic === undefined ? ATOMIC_DEFAULT : command.atomic);
  let index = 0;
  if (atomic) context.before = await record(commands);
  try {
    if (mutating) figma.commitUndo();
    if (atomic) context.mark = startMark();
    for (; index < commands.length; index++) results.push(counted(await operation(commands[index], context), context));
    return Object.assign({ ok: true, data: batch ? results : results[0], refs: context.refs }, atomic && (takeMark(context.mark) !== context.mark.start || context.mark.broken) && { warnings: ['The document was changed by Undo while the batch ran. Inspect it before using these ids.'] });
  } catch (error) {
    const failure = { ok: false, error: error && error.message ? error.message : String(error), failedIndex: index };
    if (context.mark) {
      const { leftovers, split, refs } = await rollback(context);
      // After a rollback the IDs of what the batch made lead nowhere, so none are given.
      if (context.undone) return Object.assign(failure, { completed: [], refs: {}, rolledBack: true, mayHaveChanges: false });
      return Object.assign(failure, { completed: results, refs, rolledBack: false, leftovers, mayHaveChanges: true }, split && { recovery: 'The document was edited while the batch ran, so only part of it was taken back. Inspect before retrying.' });
    }
    return Object.assign(failure, { completed: results, refs: await livingRefs(context), mayHaveChanges: mutating }, context.stayed && { leftovers: [{ id: context.stayed, kind: 'created' }] }, { recovery: mutating ? 'Batch stopped. Inspect the document before retrying. Figma Undo can revert the command.' : undefined });
  } finally { if (mutating && !context.undone) figma.commitUndo(); }
}

// The plugin's window is a title bar only, next to Figma's toolbar: with no window at all Figma shows a "Running" bar with a spinner.
// It grows into the panel when something needs the user. Places are in pixels from the top left of the canvas area,
// which panning and zooming do not change; Figma takes positions in canvas units and does not keep a moved window on the screen.
const SMALL = { width: 200, height: 0 }, PANEL = { width: 360, height: 460 };
function canvasArea() {
  const bounds = figma.viewport.bounds, zoom = figma.viewport.zoom;
  return { x: bounds.x, y: bounds.y, zoom, width: bounds.width * zoom, height: bounds.height * zoom };
}
// Left of Figma's toolbar, which is centred in Figma's window and not in the canvas area; a plugin cannot ask how wide that window is.
// shortcut: takes the right panel as 240 px, its narrowest, and as absent when nothing stands left of the canvas; a wider one only leaves a larger gap.
function startPlace() {
  const area = canvasArea(), at = figma.ui.getPosition();
  const left = at.windowSpace.x - (at.canvasSpace.x - area.x) * area.zoom; // Width of what stands left of the canvas area.
  const x = Math.round((left + area.width + (left > 1 ? 240 : 0)) / 2 - left) - 520; // 520: half the toolbar, a gap and this window.
  return x >= 12 ? { x, y: area.height - 57 } : { x: 12, y: area.height - 109 }; // Too narrow for both: above the toolbar.
}
// The nearest place where a window of this size is whole inside the canvas area. 40: the title bar that Figma draws.
function inside(place, size) {
  const area = canvasArea();
  return { x: Math.max(8, Math.min(place.x, area.width - size.width - 8)), y: Math.max(8, Math.min(place.y, area.height - size.height - 40 - 8)) };
}
function placeNow() {
  const area = canvasArea(), at = figma.ui.getPosition().canvasSpace;
  return { x: (at.x - area.x) * area.zoom, y: (at.y - area.y) * area.zoom };
}
function moveTo(place) {
  const area = canvasArea();
  figma.ui.reposition(area.x + place.x / area.zoom, area.y + place.y / area.zoom);
}
let opened = false, home = null; // home: where the small window stood when it grew into the panel.
function setPanel(open) {
  if (open === opened) return;
  opened = open;
  figma.ui.resize(open ? PANEL.width : SMALL.width, open ? PANEL.height : SMALL.height);
  try { // The size is what the user needs; the place is a convenience.
    if (open) { home = null; home = placeNow(); moveTo(inside({ x: home.x, y: home.y - PANEL.height }, PANEL)); } // It grows upwards.
    else if (home) moveTo(inside(home, SMALL)); // Figma's window may have become smaller meanwhile.
  } catch (error) { /* Figma could not say or set the place: the window stays where it is. */ }
}
figma.showUI(__uiFiles__.main, { width: SMALL.width, height: SMALL.height, themeColors: true });
try { moveTo(startPlace()); } // Every time: Figma did not bring the window back to where it had been dragged.
catch (error) { /* The plugin runs wherever Figma put the window. */ }
// 0.2.0 kept the connection key here.
figma.clientStorage.deleteAsync('design-bridge-token').catch(() => { /* Nothing to delete, or storage is unavailable. */ });
// The bridge writes the key to the file that manifest.json lists as ui.key. Anything else in it is never sent on.
function connectionKey() {
  const key = String(__uiFiles__.key || '').trim(); // trim also removes a BOM
  return /^[a-f0-9]{64}$/.test(key) ? key : '';
}
let busy = false;
const completed = new Map();
let large; // ID of the one result over 1 MB that is kept.
function sendContext() {
  figma.ui.postMessage({ type: 'context', document: figma.root.name, page: figma.currentPage.name, selection: figma.currentPage.selection.length });
}
figma.ui.onmessage = async message => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'ready') {
    sendContext();
    figma.ui.postMessage({ type: 'settings', token: connectionKey() });
  } else if (message.type === 'panel') {
    if (message.open === true || message.open === false) setPanel(message.open);
  } else if (message.type === 'pixels') {
    if (decoding && message.id === decoding.id) decoding.finish(message); // Another ID is an answer that came too late.
  } else if (message.type === 'command') {
    if (typeof message.id !== 'string' || message.id.length > 100) return;
    if (completed.has(message.id)) { figma.ui.postMessage({ type: 'result', id: message.id, result: completed.get(message.id) }); return; }
    if (busy) { figma.ui.postMessage({ type: 'result', id: message.id, result: { ok: false, error: 'Plugin is busy' } }); return; }
    busy = true;
    try {
      // Undo steps are committed outside the operations, and a command without an answer would stay pending for ever.
      const result = await execute(message.command).catch(error => ({ ok: false, error: error && error.message ? error.message : String(error), mayHaveChanges: true, recovery: 'The plugin stopped outside an operation. Inspect the document before repeating it.' }));
      if (JSON.stringify(result).length > 1000000) {
        // The ID stays, so that its command cannot run a second time.
        if (completed.has(large)) completed.set(large, { ok: false, error: 'This answer was over 1 MB and is no longer kept. The command ran; inspect the document before repeating it.' });
        large = message.id;
      }
      completed.set(message.id, result);
      if (completed.size > 20) completed.delete(completed.keys().next().value);
      figma.ui.postMessage({ type: 'result', id: message.id, result });
      sendContext();
    } finally { busy = false; }
  }
};
figma.on('selectionchange', sendContext);
figma.on('currentpagechange', sendContext);
