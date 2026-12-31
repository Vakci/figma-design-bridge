// The real script of plugin/ui.html as the decoder behind the plugin, on a canvas that only these tests have.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SCRIPT = readFileSync(new URL('../plugin/ui.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];

/** A real PNG from pixels as [r, g, b] or [r, g, b, a], row by row. */
export function png(width, pixels) {
  const height = pixels.length / width, header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...pixels.slice(y * width, (y + 1) * width).flatMap(([r, g, b, a = 255]) => [r, g, b, a])])));
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), ends = Buffer.alloc(8); ends.writeUInt32BE(data.length, 0); ends.writeUInt32BE(crc32(body), 4); return [ends.subarray(0, 4), body, ends.subarray(4)]; };
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), ...chunk('IHDR', header), ...chunk('IDAT', deflateSync(rows)), ...chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Lets that script answer the `pixels` messages of the plugin on `fake`; returns the sizes it read, [width, height] each.
 * createImageBitmap and the canvas are stand-ins: they read only what png() writes and take the pixel at the centre of each target pixel. That Figma's
 * panel has both, decodes JPEG and GIF, keeps colours exact and passes a Uint8Array on is for live Figma to confirm.
 */
export function openPanel(fake) {
  const reads = [];
  async function createImageBitmap(blob) {
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.subarray(1, 4).toString() !== 'PNG' || bytes.subarray(37, 41).toString() !== 'IDAT') throw new Error('The source image could not be decoded.');
    const width = bytes.readUInt32BE(16), rows = inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33)));
    return { width, height: bytes.readUInt32BE(20), close() {}, pixel: (x, y) => rows.subarray(y * (width * 4 + 1) + 1 + x * 4).subarray(0, 4) };
  }
  function createElement() {
    const canvas = { getContext: () => context };
    let data;
    const context = {
      imageSmoothingEnabled: true,
      drawImage(image, left, top, wide, high, _x, _y, width, height) {
        if (context.imageSmoothingEnabled) throw new Error('This canvas would blend colours');
        reads.push([width, height]);
        data = Uint8ClampedArray.from(Array.from({ length: width * height }, (_, i) => [...image.pixel(left + Math.floor((i % width + 0.5) * wide / width), top + Math.floor((Math.floor(i / width) + 0.5) * high / height))]).flat());
      },
      getImageData: () => ({ data })
    };
    return canvas;
  }
  const element = { classList: { toggle() {} } }, answered = new Map();
  const context = vm.createContext({
    window: {}, document: { getElementById: () => element, createElement }, crypto: globalThis.crypto, atob, Blob, createImageBitmap, setTimeout, clearTimeout, AbortController, AbortSignal,
    parent: { postMessage: ({ pluginMessage: message }) => { if (message.type === 'pixels') answered.get(message.id)(message); } }
  });
  vm.runInContext(SCRIPT, context);
  fake.ui.answer('pixels', message => new Promise(resolve => { answered.set(message.id, resolve); context.window.onmessage({ data: { pluginMessage: message } }); }));
  return reads;
}
