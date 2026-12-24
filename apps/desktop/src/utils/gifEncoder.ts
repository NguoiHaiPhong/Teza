export interface GifFrameInput {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  delayCs: number;
}

class ByteWriter {
  private chunks: number[] = [];

  writeByte(b: number): void {
    this.chunks.push(b & 0xff);
  }

  writeU16LE(v: number): void {
    this.chunks.push(v & 0xff, (v >> 8) & 0xff);
  }

  writeAscii(str: string): void {
    for (let i = 0; i < str.length; i += 1) {
      this.chunks.push(str.charCodeAt(i) & 0xff);
    }
  }

  writeBytes(bytes: ArrayLike<number>): void {
    for (let i = 0; i < bytes.length; i += 1) {
      this.chunks.push(bytes[i] & 0xff);
    }
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

interface ColorBox {
  colors: number[];
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
}

function makeColorBox(colors: number[]): ColorBox {
  let rMin = 255;
  let rMax = 0;
  let gMin = 255;
  let gMax = 0;
  let bMin = 255;
  let bMax = 0;
  for (let i = 0; i < colors.length; i += 1) {
    const c = colors[i];
    const r = (c >> 16) & 0xff;
    const g = (c >> 8) & 0xff;
    const b = c & 0xff;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
  }
  return { colors, rMin, rMax, gMin, gMax, bMin, bMax };
}

function buildMedianCutPalette(frames: GifFrameInput[], maxColors = 256): Uint8Array {
  const counts = new Map<number, number>();
  const sampleFrames = frames.length <= 4 ? frames : [frames[0], frames[Math.floor(frames.length / 3)], frames[Math.floor((frames.length * 2) / 3)], frames[frames.length - 1]];
  for (const frame of sampleFrames) {
    const data = frame.rgba;
    const totalPixels = frame.width * frame.height;
    const stride = totalPixels > 80_000 ? 6 : totalPixels > 30_000 ? 4 : 1;
    for (let p = 0; p < totalPixels; p += stride) {
      const idx = p * 4;
      const r = data[idx] & 0xf8;
      const g = data[idx + 1] & 0xf8;
      const b = data[idx + 2] & 0xf8;
      const key = (r << 16) | (g << 8) | b;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const uniqueColors = Array.from(counts.keys());
  const palette = new Uint8Array(maxColors * 3);
  if (uniqueColors.length === 0) {
    return palette;
  }
  if (uniqueColors.length <= maxColors) {
    for (let i = 0; i < uniqueColors.length; i += 1) {
      const c = uniqueColors[i];
      palette[i * 3] = (c >> 16) & 0xff;
      palette[i * 3 + 1] = (c >> 8) & 0xff;
      palette[i * 3 + 2] = c & 0xff;
    }
    return palette;
  }

  const boxes: ColorBox[] = [makeColorBox(uniqueColors)];
  while (boxes.length < maxColors) {
    let splitIdx = -1;
    let bestRange = -1;
    for (let i = 0; i < boxes.length; i += 1) {
      const bx = boxes[i];
      if (bx.colors.length < 2) continue;
      const rr = bx.rMax - bx.rMin;
      const gr = bx.gMax - bx.gMin;
      const br = bx.bMax - bx.bMin;
      const range = Math.max(rr, gr, br);
      if (range > bestRange) {
        bestRange = range;
        splitIdx = i;
      }
    }
    if (splitIdx < 0 || bestRange <= 0) break;
    const target = boxes[splitIdx];
    const rr = target.rMax - target.rMin;
    const gr = target.gMax - target.gMin;
    const br = target.bMax - target.bMin;
    const shift = rr >= gr && rr >= br ? 16 : gr >= br ? 8 : 0;
    target.colors.sort((a, b) => ((a >> shift) & 0xff) - ((b >> shift) & 0xff));
    const mid = Math.max(1, target.colors.length >> 1);
    const left = makeColorBox(target.colors.slice(0, mid));
    const right = makeColorBox(target.colors.slice(mid));
    boxes.splice(splitIdx, 1, left, right);
  }

  for (let i = 0; i < Math.min(boxes.length, maxColors); i += 1) {
    const bx = boxes[i];
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let wSum = 0;
    for (let j = 0; j < bx.colors.length; j += 1) {
      const c = bx.colors[j];
      const w = counts.get(c) ?? 1;
      rSum += ((c >> 16) & 0xff) * w;
      gSum += ((c >> 8) & 0xff) * w;
      bSum += (c & 0xff) * w;
      wSum += w;
    }
    palette[i * 3] = Math.min(255, Math.round(rSum / wSum));
    palette[i * 3 + 1] = Math.min(255, Math.round(gSum / wSum));
    palette[i * 3 + 2] = Math.min(255, Math.round(bSum / wSum));
  }
  return palette;
}

function quantizeFrame(
  frame: GifFrameInput,
  palette: Uint8Array,
  cache: Map<number, number>,
): Uint8Array {
  const total = frame.width * frame.height;
  const indices = new Uint8Array(total);
  const rgba = frame.rgba;
  const palLen = Math.floor(palette.length / 3);
  for (let p = 0; p < total; p += 1) {
    const off = p * 4;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const key = ((r & 0xf8) << 16) | ((g & 0xf8) << 8) | (b & 0xf8);
    const hit = cache.get(key);
    if (hit !== undefined) {
      indices[p] = hit;
      continue;
    }
    let bestIdx = 0;
    let bestDist = 0x7fffffff;
    for (let i = 0; i < palLen; i += 1) {
      const dr = r - palette[i * 3];
      const dg = g - palette[i * 3 + 1];
      const db = b - palette[i * 3 + 2];
      const dist = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
        if (dist === 0) break;
      }
    }
    cache.set(key, bestIdx);
    indices[p] = bestIdx;
  }
  return indices;
}

function lzwEncode(indices: Uint8Array, minCodeSize: number): number[] {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const maxTableSize = 4096;

  let dict = new Map<number, number>();
  let bitBuf = 0;
  let bitCount = 0;
  const output: number[] = [];

  const emitCode = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      output.push(bitBuf & 0xff);
      bitBuf >>= 8;
      bitCount -= 8;
    }
  };

  emitCode(clearCode);
  if (indices.length === 0) {
    emitCode(eoiCode);
    if (bitCount > 0) output.push(bitBuf & 0xff);
    return output;
  }

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
    } else {
      emitCode(prefix);
      if (nextCode < maxTableSize) {
        dict.set(key, nextCode);
        nextCode += 1;
        if (nextCode > 1 << codeSize && codeSize < 12) {
          codeSize += 1;
        }
      } else {
        emitCode(clearCode);
        dict = new Map<number, number>();
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
      }
      prefix = k;
    }
  }
  emitCode(prefix);
  emitCode(eoiCode);
  if (bitCount > 0) {
    output.push(bitBuf & 0xff);
  }
  return output;
}

export function encodeAnimatedGif(frames: GifFrameInput[], loopCount = 0): Uint8Array {
  if (frames.length === 0) {
    throw new Error("GIF requires at least one frame");
  }
  const width = Math.max(1, Math.min(65535, Math.floor(frames[0].width)));
  const height = Math.max(1, Math.min(65535, Math.floor(frames[0].height)));
  const palette = buildMedianCutPalette(frames, 256);
  const colorCache = new Map<number, number>();
  const writer = new ByteWriter();

  writer.writeAscii("GIF89a");
  writer.writeU16LE(width);
  writer.writeU16LE(height);
  writer.writeByte(0xf7);
  writer.writeByte(0x00);
  writer.writeByte(0x00);
  writer.writeBytes(palette);

  if (frames.length > 1) {
    writer.writeByte(0x21);
    writer.writeByte(0xff);
    writer.writeByte(0x0b);
    writer.writeAscii("NETSCAPE2.0");
    writer.writeByte(0x03);
    writer.writeByte(0x01);
    writer.writeU16LE(Math.max(0, Math.min(65535, Math.floor(loopCount))));
    writer.writeByte(0x00);
  }

  for (const frame of frames) {
    const delayCs = Math.max(2, Math.min(65535, Math.round(frame.delayCs)));
    writer.writeByte(0x21);
    writer.writeByte(0xf9);
    writer.writeByte(0x04);
    writer.writeByte(0x04);
    writer.writeU16LE(delayCs);
    writer.writeByte(0x00);
    writer.writeByte(0x00);

    writer.writeByte(0x2c);
    writer.writeU16LE(0);
    writer.writeU16LE(0);
    writer.writeU16LE(width);
    writer.writeU16LE(height);
    writer.writeByte(0x00);

    const minCodeSize = 8;
    writer.writeByte(minCodeSize);
    const indexed = quantizeFrame(frame, palette, colorCache);
    const lzw = lzwEncode(indexed, minCodeSize);
    for (let pos = 0; pos < lzw.length; pos += 255) {
      const end = Math.min(lzw.length, pos + 255);
      writer.writeByte(end - pos);
      for (let i = pos; i < end; i += 1) {
        writer.writeByte(lzw[i]);
      }
    }
    writer.writeByte(0x00);
  }

  writer.writeByte(0x3b);
  return writer.toUint8Array();
}
