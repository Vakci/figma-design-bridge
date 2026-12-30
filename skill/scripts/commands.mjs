// Node specs for node.create and for the children inside it; the caller adds the operation and sends it.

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
