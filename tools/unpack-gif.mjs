// tools/unpack-gif.mjs — Zero-dependency GIF87a/GIF89a decoder & 2D-grid PNG SpriteSheet packer.
//
// Features:
//   * Full variable-width LZW decompression (up to 12-bit 4096 codes, deferred clear support, interlaced passes).
//   * Proper GIF89a Graphic Control Extension handling for transparent-background chibis:
//       - transparent color index (skips transparent pixels instead of painting black/bg over prior canvas),
//       - disposal method 0/1 (keep composite), 2 (clear frame rect to transparent 0,0,0,0 — prevents ghosting!),
//         and 3 (restore composite buffer to state prior to this frame).
//   * Packs frames into a 2D grid SpriteSheet capped at `maxWidth` (default 2048 px, never a single ultra-wide strip
//     that exceeds WebGL MAX_TEXTURE_SIZE).
//   * Pure Node.js RGBA PNG encoder (node:zlib + CRC32) — zero native/npm image dependencies required.
//
// Programmatic API:
//   const { pngBuffer, meta } = unpackGifBuffer(gifBuf, { maxWidth: 2048 });
//   // meta: { frameW, frameH, cols, rows, sheetW, sheetH, frameCount, delays }
//   await unpackGifFile(inputGifPath, outputPngPath, { maxWidth: 2048, sheetUrl: '/custom-assets/.../idle_sheet.png' });
//
// CLI usage:
//   node tools/unpack-gif.mjs <input.gif> <output_sheet.png> [--max-width=2048]

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const DEFAULT_MAX_SHEET_WIDTH = 2048;

// ---------------------------------------------------------------------------------------------------
// Pure-JS 32-bit RGBA PNG Encoder
// ---------------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

/**
 * Encode raw RGBA pixels (`width * height * 4` bytes) into a standard 32-bit RGBA PNG Buffer.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {Buffer}
 */
export function encodePngRgba(width, height, rgba) {
  if (!(width > 0 && height > 0) || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new RangeError(`encodePngRgba: invalid dimensions ${width}x${height}`);
  }
  const stride = width * 4;
  if (!rgba || rgba.length < stride * height) {
    throw new RangeError(`encodePngRgba: expected ${stride * height} bytes, got ${rgba ? rgba.length : 0}`);
  }
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 0; // filter type 0 (None)
    const rowIn = y * stride;
    raw.set(rgba.subarray(rowIn, rowIn + stride), rowOut + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth 8
  ihdr[9] = 6;  // color type 6 = RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace: none

  const idat = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------------------------------
// GIF87a / GIF89a LZW Decompressor & Frame Compositor
// ---------------------------------------------------------------------------------------------------

function readSubBlocks(bytes, pos) {
  const chunks = [];
  let total = 0;
  let p = pos;
  while (p < bytes.length) {
    const len = bytes[p++];
    if (len === 0) break;
    if (p + len > bytes.length) throw new Error('Truncated GIF sub-block');
    chunks.push(bytes.subarray(p, p + len));
    total += len;
    p += len;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return { data: out, nextPos: p };
}

function skipSubBlocks(bytes, pos) {
  let p = pos;
  while (p < bytes.length) {
    const len = bytes[p++];
    if (len === 0) break;
    p += len;
  }
  return Math.min(p, bytes.length);
}

/**
 * Decompress GIF variable-length LZW stream into `pixelCount` palette indices.
 */
function lzwDecode(minCodeSize, data, pixelCount) {
  if (minCodeSize < 2 || minCodeSize > 11) throw new Error(`Invalid GIF LZW minCodeSize: ${minCodeSize}`);
  const MAX_DICT = 4096;
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  const prefix = new Int32Array(MAX_DICT);
  const suffix = new Uint8Array(MAX_DICT);
  const stack = new Uint8Array(MAX_DICT + 1);
  const out = new Uint8Array(pixelCount);

  let codeSize = minCodeSize + 1;
  let codeMask = (1 << codeSize) - 1;
  let avail = clearCode + 2;
  let oldCode = -1;
  let firstChar = 0;

  for (let i = 0; i < clearCode; i++) {
    prefix[i] = -1;
    suffix[i] = i;
  }

  let datum = 0;
  let bits = 0;
  let byteIdx = 0;
  let outIdx = 0;

  while (outIdx < pixelCount) {
    while (bits < codeSize && byteIdx < data.length) {
      datum |= data[byteIdx++] << bits;
      bits += 8;
    }
    if (bits < codeSize) break;
    const code = datum & codeMask;
    datum >>>= codeSize;
    bits -= codeSize;

    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      codeMask = (1 << codeSize) - 1;
      avail = clearCode + 2;
      oldCode = -1;
      continue;
    }
    if (code === eoiCode) break;

    if (oldCode === -1) {
      if (code >= clearCode) continue;
      out[outIdx++] = suffix[code];
      oldCode = code;
      firstChar = suffix[code];
      continue;
    }

    let inCode = code;
    let sp = 0;
    if (code >= avail) {
      if (code > avail) break; // corrupt code
      stack[sp++] = firstChar;
      inCode = oldCode;
    }
    while (inCode >= clearCode) {
      stack[sp++] = suffix[inCode];
      inCode = prefix[inCode];
      if (sp >= MAX_DICT) throw new Error('Corrupt GIF LZW dictionary cycle');
    }
    firstChar = suffix[inCode];
    stack[sp++] = firstChar;

    while (sp > 0 && outIdx < pixelCount) {
      out[outIdx++] = stack[--sp];
    }

    if (avail < MAX_DICT) {
      prefix[avail] = oldCode;
      suffix[avail] = firstChar;
      avail++;
      if ((avail & codeMask) === 0 && avail < MAX_DICT) {
        codeSize++;
        codeMask = (1 << codeSize) - 1;
      }
    }
    oldCode = code;
  }
  return out;
}

const INTERLACE_START = [0, 4, 2, 1];
const INTERLACE_STEP = [8, 8, 4, 2];

/**
 * Decode a GIF87a/GIF89a binary buffer into composed full-canvas RGBA frames with per-frame ms delays.
 * @param {Buffer | Uint8Array} buf
 * @returns {{ width: number, height: number, frames: Array<{ rgba: Uint8Array, delay: number }> }}
 */
export function decodeGifFrames(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.length < 13) throw new Error('Invalid GIF: file too short');
  const header = Buffer.from(bytes.subarray(0, 6)).toString('ascii');
  if (header !== 'GIF87a' && header !== 'GIF89a') throw new Error(`Invalid GIF header: ${header}`);

  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  if (!(width > 0 && height > 0)) throw new Error(`Invalid GIF dimensions: ${width}x${height}`);

  const lsdPacked = bytes[10];
  const hasGct = (lsdPacked & 0x80) !== 0;
  const gctSize = 1 << ((lsdPacked & 0x07) + 1);
  let pos = 13;

  let gct = null;
  if (hasGct) {
    const gctBytes = gctSize * 3;
    if (pos + gctBytes > bytes.length) throw new Error('Truncated GIF Global Color Table');
    gct = bytes.subarray(pos, pos + gctBytes);
    pos += gctBytes;
  }

  const canvas = new Uint8Array(width * height * 4); // starts fully transparent (0,0,0,0)
  const frames = [];

  // Graphic Control Extension state for the next image descriptor
  let disposal = 0;
  let transparentFlag = false;
  let transparentIndex = 0;
  let delayMs = 100;

  while (pos < bytes.length) {
    const intro = bytes[pos++];
    if (intro === 0x3b) break; // Trailer

    if (intro === 0x21) {
      // Extension block
      if (pos >= bytes.length) break;
      const label = bytes[pos++];
      if (label === 0xf9) {
        // Graphic Control Extension
        const blockSize = bytes[pos++];
        if (blockSize >= 4 && pos + blockSize <= bytes.length) {
          const packed = bytes[pos];
          disposal = (packed >> 2) & 0x07;
          transparentFlag = (packed & 0x01) !== 0;
          const delayCs = bytes[pos + 1] | (bytes[pos + 2] << 8);
          // Browsers normalize 0 or 10ms GIF delays to 100ms
          delayMs = delayCs <= 1 ? 100 : delayCs * 10;
          transparentIndex = bytes[pos + 3];
        }
        pos += blockSize;
        if (pos < bytes.length && bytes[pos] === 0) pos++;
      } else {
        pos = skipSubBlocks(bytes, pos);
      }
      continue;
    }

    if (intro === 0x2c) {
      // Image Descriptor
      if (pos + 9 > bytes.length) throw new Error('Truncated GIF Image Descriptor');
      const left = bytes[pos] | (bytes[pos + 1] << 8);
      const top = bytes[pos + 2] | (bytes[pos + 3] << 8);
      const fw = bytes[pos + 4] | (bytes[pos + 5] << 8);
      const fh = bytes[pos + 6] | (bytes[pos + 7] << 8);
      const imgPacked = bytes[pos + 8];
      pos += 9;

      const hasLct = (imgPacked & 0x80) !== 0;
      const interlaced = (imgPacked & 0x40) !== 0;
      const lctSize = 1 << ((imgPacked & 0x07) + 1);
      let palette = gct;
      if (hasLct) {
        const lctBytes = lctSize * 3;
        if (pos + lctBytes > bytes.length) throw new Error('Truncated GIF Local Color Table');
        palette = bytes.subarray(pos, pos + lctBytes);
        pos += lctBytes;
      }
      if (!palette) throw new Error('GIF frame has neither Local nor Global Color Table');

      if (pos >= bytes.length) throw new Error('Truncated GIF LZW code size');
      const minCodeSize = bytes[pos++];
      const { data: lzwBytes, nextPos } = readSubBlocks(bytes, pos);
      pos = nextPos;

      const indices = lzwDecode(minCodeSize, lzwBytes, fw * fh);

      // Save previous canvas if disposal === 3 (Restore to previous)
      const prevCanvas = disposal === 3 ? new Uint8Array(canvas) : null;

      // Map source rows (accounting for optional 4-pass interlacing)
      const rowMap = new Int32Array(fh);
      if (interlaced) {
        let srcRow = 0;
        for (let pass = 0; pass < 4; pass++) {
          for (let y = INTERLACE_START[pass]; y < fh; y += INTERLACE_STEP[pass]) {
            rowMap[y] = srcRow++;
          }
        }
      } else {
        for (let y = 0; y < fh; y++) rowMap[y] = y;
      }

      const palCount = Math.floor(palette.length / 3);
      for (let y = 0; y < fh; y++) {
        const dy = top + y;
        if (dy < 0 || dy >= height) continue;
        const srcRowOffset = rowMap[y] * fw;
        for (let x = 0; x < fw; x++) {
          const dx = left + x;
          if (dx < 0 || dx >= width) continue;
          const idx = indices[srcRowOffset + x];
          if (transparentFlag && idx === transparentIndex) continue;
          const dst = (dy * width + dx) * 4;
          if (idx < palCount) {
            const pOff = idx * 3;
            canvas[dst] = palette[pOff];
            canvas[dst + 1] = palette[pOff + 1];
            canvas[dst + 2] = palette[pOff + 2];
            canvas[dst + 3] = 255;
          }
        }
      }

      // Snapshot the composed frame
      frames.push({ rgba: new Uint8Array(canvas), delay: delayMs });

      // Apply post-frame disposal
      if (disposal === 2) {
        // Restore to background (transparent 0,0,0,0 — prevents ghosting on transparent-bg chibis)
        const x0 = Math.max(0, left);
        const y0 = Math.max(0, top);
        const x1 = Math.min(width, left + fw);
        const y1 = Math.min(height, top + fh);
        for (let y = y0; y < y1; y++) {
          const rowStart = (y * width + x0) * 4;
          const rowEnd = (y * width + x1) * 4;
          canvas.fill(0, rowStart, rowEnd);
        }
      } else if (disposal === 3 && prevCanvas) {
        canvas.set(prevCanvas);
      }

      // Reset GCE state for next frame per GIF89a spec
      disposal = 0;
      transparentFlag = false;
      transparentIndex = 0;
      delayMs = 100;
      continue;
    }

    // Unknown byte: stop rather than spinning on corrupt tail data
    break;
  }

  if (frames.length === 0) throw new Error('GIF contains 0 decodable frames');
  return { width, height, frames };
}

/**
 * Pack RGBA frames of uniform `frameW × frameH` into a 2D grid SpriteSheet capped at `maxWidth`.
 * @param {Array<{ rgba: Uint8Array, delay: number }>} frames
 * @param {number} frameW
 * @param {number} frameH
 * @param {{ maxWidth?: number }} [opts]
 */
export function packFramesToGrid(frames, frameW, frameH, opts = {}) {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error('packFramesToGrid: empty frames');
  const maxWidth = Math.max(frameW, Number(opts.maxWidth) || DEFAULT_MAX_SHEET_WIDTH);
  const frameCount = frames.length;
  const cols = Math.max(1, Math.min(frameCount, Math.floor(maxWidth / frameW)));
  const rows = Math.ceil(frameCount / cols);
  const sheetW = cols * frameW;
  const sheetH = rows * frameH;
  const sheetRgba = new Uint8Array(sheetW * sheetH * 4);

  const rowBytes = frameW * 4;
  for (let i = 0; i < frameCount; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = col * frameW;
    const oy = row * frameH;
    const src = frames[i].rgba;
    for (let y = 0; y < frameH; y++) {
      const srcOff = y * rowBytes;
      const dstOff = ((oy + y) * sheetW + ox) * 4;
      sheetRgba.set(src.subarray(srcOff, srcOff + rowBytes), dstOff);
    }
  }

  const pngBuffer = encodePngRgba(sheetW, sheetH, sheetRgba);
  const delays = frames.map((f) => Math.max(20, Math.round(Number(f.delay) || 100)));
  return {
    pngBuffer,
    sheetRgba,
    meta: { frameW, frameH, cols, rows, sheetW, sheetH, frameCount, delays },
  };
}

/**
 * Unpack a GIF Buffer into a 2D-grid PNG SpriteSheet Buffer + frame timing metadata.
 * @param {Buffer | Uint8Array} gifBuf
 * @param {{ maxWidth?: number }} [opts]
 */
export function unpackGifBuffer(gifBuf, opts = {}) {
  const { width, height, frames } = decodeGifFrames(gifBuf);
  return packFramesToGrid(frames, width, height, opts);
}

/**
 * Unpack a `.gif` file on disk and write the 2D-grid PNG SpriteSheet to `outputPngPath`.
 * @param {string} inputGifPath
 * @param {string} outputPngPath
 * @param {{ maxWidth?: number, sheetUrl?: string }} [opts]
 */
export async function unpackGifFile(inputGifPath, outputPngPath, opts = {}) {
  const gifBuf = await fsp.readFile(inputGifPath);
  const { pngBuffer, meta } = unpackGifBuffer(gifBuf, opts);
  await fsp.mkdir(path.dirname(outputPngPath), { recursive: true });
  await fsp.writeFile(outputPngPath, pngBuffer);
  const out = opts.sheetUrl ? { sheet: opts.sheetUrl, ...meta } : { ...meta };
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Minimal GIF89a Encoder (for unit tests & generating genuine transparent multi-frame GIF fixtures)
// ---------------------------------------------------------------------------------------------------

function lzwEncode(minCodeSize, indices) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const outBytes = [];
  let bitBuf = 0;
  let bitCnt = 0;

  const emit = (code, width) => {
    bitBuf |= code << bitCnt;
    bitCnt += width;
    while (bitCnt >= 8) {
      outBytes.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCnt -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let nextCode = clearCode + 2;
  let table = new Map();
  emit(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const hit = table.get(key);
      if (hit !== undefined) {
        prefix = hit;
      } else {
        emit(prefix, codeSize);
        if (nextCode < 4096) {
          table.set(key, nextCode++);
          if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
        } else {
          emit(clearCode, codeSize);
          table = new Map();
          codeSize = minCodeSize + 1;
          nextCode = clearCode + 2;
        }
        prefix = k;
      }
    }
    emit(prefix, codeSize);
  }
  emit(eoiCode, codeSize);
  if (bitCnt > 0) outBytes.push(bitBuf & 0xff);
  return Uint8Array.from(outBytes);
}

/**
 * Encode indexed palette frames into a genuine GIF89a Buffer (for tests / sample assets).
 * `palette` = Array of `[r, g, b]` up to 256 entries; `frames` = `[{ indices, left?, top?, w?, h?, delayCs?, disposal?, transparentIndex? }]`.
 */
export function encodeIndexedGif89a(width, height, palette, frames) {
  const pow2 = Math.max(2, Math.ceil(Math.log2(Math.max(2, palette.length))));
  const gctSize = 1 << pow2;
  const minCodeSize = Math.max(2, pow2);
  const chunks = [];

  // Header + Logical Screen Descriptor
  const head = Buffer.alloc(13);
  head.write('GIF89a', 0, 'ascii');
  head.writeUInt16LE(width, 6);
  head.writeUInt16LE(height, 8);
  head[10] = 0x80 | ((pow2 - 1) << 4) | (pow2 - 1);
  head[11] = 0;
  head[12] = 0;
  chunks.push(head);

  // Global Color Table
  const gct = Buffer.alloc(gctSize * 3);
  for (let i = 0; i < palette.length && i < gctSize; i++) {
    gct[i * 3] = palette[i][0];
    gct[i * 3 + 1] = palette[i][1];
    gct[i * 3 + 2] = palette[i][2];
  }
  chunks.push(gct);

  // NETSCAPE2.0 infinite loop extension
  chunks.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'ascii'), 0x03, 0x01, 0x00, 0x00, 0x00]));

  for (const f of frames) {
    const left = f.left ?? 0;
    const top = f.top ?? 0;
    const fw = f.w ?? width;
    const fh = f.h ?? height;
    const delayCs = f.delayCs ?? 10;
    const disposal = f.disposal ?? 2;
    const hasTrans = f.transparentIndex != null;
    const transIdx = hasTrans ? f.transparentIndex : 0;

    // Graphic Control Extension
    const gce = Buffer.alloc(8);
    gce[0] = 0x21;
    gce[1] = 0xf9;
    gce[2] = 0x04;
    gce[3] = ((disposal & 0x07) << 2) | (hasTrans ? 0x01 : 0x00);
    gce.writeUInt16LE(delayCs, 4);
    gce[6] = transIdx;
    gce[7] = 0x00;
    chunks.push(gce);

    // Image Descriptor
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(left, 1);
    desc.writeUInt16LE(top, 3);
    desc.writeUInt16LE(fw, 5);
    desc.writeUInt16LE(fh, 7);
    desc[9] = 0x00;
    chunks.push(desc);

    // LZW Image Data
    chunks.push(Buffer.from([minCodeSize]));
    const lzw = lzwEncode(minCodeSize, f.indices);
    for (let off = 0; off < lzw.length; off += 255) {
      const slice = lzw.subarray(off, Math.min(off + 255, lzw.length));
      chunks.push(Buffer.from([slice.length]), Buffer.from(slice));
    }
    chunks.push(Buffer.from([0x00]));
  }

  chunks.push(Buffer.from([0x3b])); // Trailer
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------------------------------
// CLI Entry Point
// ---------------------------------------------------------------------------------------------------

const isCli = (() => {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();

if (isCli) {
  const args = process.argv.slice(2);
  const positional = args.filter((a) => !a.startsWith('--'));
  const maxWidthArg = args.find((a) => a.startsWith('--max-width='));
  const maxWidth = maxWidthArg ? Number(maxWidthArg.split('=')[1]) : DEFAULT_MAX_SHEET_WIDTH;
  if (positional.length < 2) {
    console.error('Usage: node tools/unpack-gif.mjs <input.gif> <output_sheet.png> [--max-width=2048]');
    process.exit(1);
  }
  const [inGif, outPng] = positional;
  const meta = await unpackGifFile(path.resolve(inGif), path.resolve(outPng), { maxWidth });
  console.log(JSON.stringify(meta, null, 2));
}
