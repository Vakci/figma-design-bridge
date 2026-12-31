// frame and text give node specs for node.create and for the children inside it; the caller adds the operation and sends it.
// paletteCommands gives whole commands for a batch.

/** Vertical Auto Layout with fixed width and hugged height, no fill, no clipping. Every given prop wins, sizing modes included. */
export function frame(ref, props = {}, children = []) {
  const row = props.layoutMode === 'HORIZONTAL';
  return {
    kind: 'FRAME', ref, children,
    props: {
      name: ref, height: 1, fills: [], clipsContent: false, layoutMode: 'VERTICAL',
      primaryAxisSizingMode: row ? 'FIXED' : 'AUTO', counterAxisSizingMode: row ? 'AUTO' : 'FIXED', ...props
    }
  };
}

/** Text that wraps at its width and grows in height. */
export function text(ref, characters, props) {
  return { kind: 'TEXT', ref, props: { name: ref, textAutoResize: 'HEIGHT', ...props, characters } };
}

/** #1A1A1A or white, whichever has the higher contrast on this color: they are equal at a relative luminance of 0.2. */
function ink(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.2 ? '#1A1A1A' : '#FFFFFF';
}

/**
 * Commands that turn a palette answer, or its `harmony`, into a component set with one variant per rule, ref `palette`, and an instance of it,
 * ref `paletteInstance`. The user switches Harmony on the instance. `set` and `instance` say where each goes: { parentId, x, y }.
 */
export function paletteCommands(answer, { name = 'Palette', rule, set = {}, instance = {} } = {}) {
  const { base, ...sets } = answer?.harmony || answer || {}, rules = Object.keys(sets), title = key => key[0].toUpperCase() + key.slice(1);
  const isSet = value => Array.isArray(value) && value.every(hex => /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex));
  if (rules.length < 2 || !rules.every(key => isSet(sets[key]))) throw new Error('paletteCommands needs the harmony of a palette answer with two rules or more; ask for all of them with "harmony": true');
  if (rule === undefined) rule = sets.triad ? 'triad' : rules[0];
  if (!rules.includes(rule)) throw new Error(`No rule ${rule} in this harmony; it has ${rules.join(', ')}`);
  const label = (name, characters, fontSize, fill) => text(undefined, characters, { name, fontSize, fills: [fill], textAutoResize: 'WIDTH_AND_HEIGHT' });
  const swatch = hex => frame(undefined, { name: hex, width: 156, height: 295, padding: 12, primaryAxisSizingMode: 'FIXED', primaryAxisAlignItems: 'MAX', fills: [hex] }, [label('Hex', hex, 12, ink(hex))]);
  const row = colors => frame(undefined, { name: 'Swatches', layoutMode: 'HORIZONTAL', primaryAxisSizingMode: 'AUTO', cornerRadius: 12, clipsContent: true }, colors.map(swatch));
  return [
    ...rules.map(key => ({
      op: 'node.create', parentId: set.parentId,
      ...frame('palette-' + key, { name: 'Harmony=' + title(key), counterAxisSizingMode: 'AUTO', itemSpacing: 8 }, [label('Rule', title(key), 13, '#8C8C8C'), row(sets[key])]), kind: 'COMPONENT'
    })),
    {
      op: 'component.variants', componentIds: rules.map(key => '$palette-' + key), ref: 'palette', parentId: set.parentId,
      props: { name, layoutMode: 'VERTICAL', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'AUTO', itemSpacing: 24, padding: 24, x: set.x || 0, y: set.y === undefined ? 480 : set.y }
    },
    { op: 'component.instance', componentId: '$palette', ref: 'paletteInstance', parentId: instance.parentId, variant: { Harmony: title(rule) }, props: { name, x: instance.x || 0, y: instance.y || 0 } }
  ];
}
