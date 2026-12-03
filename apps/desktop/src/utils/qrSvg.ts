/**
 * Pure, zero-dependency ISO/IEC 18004 QR Code generator (Byte mode, EC Level M,
 * Versions 1–8) and Zalo group invite link extractor.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  /** Number of data codewords total across all blocks (EC Level M). */
  dataCodewords: number;
  /** Error correction codewords per block (EC Level M). */
  ecPerBlock: number;
  /** Block layout: [blockCount, dataCodewordsInBlock] tuples. */
  blocks: ReadonlyArray<readonly [count: number, dataLen: number]>;
  /** Alignment pattern center coordinates (empty for Version 1). */
  alignmentCenters: readonly number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level M) & Annex E alignment coordinates.
const QR_VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: [[1, 16]], alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: [[1, 28]], alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: [[1, 44]], alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: [[2, 32]], alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: [[2, 43]], alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: [[4, 27]], alignmentCenters: [6, 34] },
  { version: 7, size: 45, dataCodewords: 124, ecPerBlock: 18, blocks: [[4, 31]], alignmentCenters: [6, 22, 38] },
  {
    version: 8,
    size: 49,
    dataCodewords: 154,
    ecPerBlock: 22,
    blocks: [
      [2, 38],
      [2, 39],
    ],
    alignmentCenters: [6, 24, 42],
  },
];

// GF(256) exp/log lookup tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = rem[j + 1];
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function encodeUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text);
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

function selectVersion(byteLen: number): QrVersionSpec {
  // Byte mode header for Versions 1–9 is 4 mode bits + 8 count bits = 12 bits.
  const requiredDataBits = 12 + byteLen * 8;
  for (const spec of QR_VERSION_SPECS) {
    if (requiredDataBits <= spec.dataCodewords * 8) {
      return spec;
    }
  }
  throw new Error(`QR payload too large (${byteLen} bytes; max 152 bytes)`);
}

function buildCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const capacityBits = spec.dataCodewords * 8;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator: 8 bits for Versions 1–9
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataBytes = new Uint8Array(spec.dataCodewords);
  const encodedByteCount = bits.length / 8;
  for (let i = 0; i < encodedByteCount; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j];
    }
    dataBytes[i] = b;
  }

  // Pad codewords alternating 0xEC and 0x11
  let padToggle = false;
  for (let i = encodedByteCount; i < spec.dataCodewords; i += 1) {
    dataBytes[i] = padToggle ? 0x11 : 0xec;
    padToggle = !padToggle;
  }

  // Split into RS blocks and compute EC codewords
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  let maxDataLen = 0;
  for (const [count, dataLen] of spec.blocks) {
    if (dataLen > maxDataLen) maxDataLen = dataLen;
    for (let i = 0; i < count; i += 1) {
      const slice = dataBytes.subarray(offset, offset + dataLen);
      offset += dataLen;
      dataBlocks.push(slice);
      ecBlocks.push(computeRsRemainder(slice, spec.ecPerBlock));
    }
  }

  // Interleave data codewords, then EC codewords
  const totalLen = spec.dataCodewords + dataBlocks.length * spec.ecPerBlock;
  const interleaved = new Uint8Array(totalLen);
  let outIdx = 0;
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) {
        interleaved[outIdx++] = dataBlocks[b][i];
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      interleaved[outIdx++] = ecBlocks[b][i];
    }
  }
  return interleaved;
}

function computeFormatBits(maskPattern: number): number {
  // EC Level M indicator = 0b00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 12);
    }
  }
  return (version << 12) | rem;
}

function maskBitMatches(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function drawFormatBits(matrix: boolean[][], size: number, formatBits: number): void {
  const bit = (i: number) => ((formatBits >> i) & 1) === 1;

  // Copy 1: around top-left finder
  for (let i = 0; i <= 5; i += 1) {
    matrix[8][i] = bit(14 - i);
  }
  matrix[8][7] = bit(8);
  matrix[8][8] = bit(7);
  matrix[7][8] = bit(6);
  for (let i = 0; i <= 5; i += 1) {
    matrix[5 - i][8] = bit(5 - i);
  }

  // Copy 2: bottom-left (col 8) and top-right (row 8)
  for (let i = 0; i < 7; i += 1) {
    matrix[size - 1 - i][8] = bit(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    matrix[8][size - 8 + i] = bit(7 - i);
  }
}

function computePenalty(matrix: boolean[][]): number {
  const size = matrix.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive modules of same color in row/column
  for (let r = 0; r < size; r += 1) {
    let runColor = matrix[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (matrix[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = matrix[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (matrix[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: 10111010000 or 00001011101 patterns
  const matchFinderLike = (line: boolean[]): number => {
    let hits = 0;
    for (let i = 0; i <= line.length - 11; i += 1) {
      const p1 =
        line[i] &&
        !line[i + 1] &&
        line[i + 2] &&
        line[i + 3] &&
        line[i + 4] &&
        !line[i + 5] &&
        line[i + 6] &&
        !line[i + 7] &&
        !line[i + 8] &&
        !line[i + 9] &&
        !line[i + 10];
      const p2 =
        !line[i] &&
        !line[i + 1] &&
        !line[i + 2] &&
        !line[i + 3] &&
        line[i + 4] &&
        !line[i + 5] &&
        line[i + 6] &&
        line[i + 7] &&
        line[i + 8] &&
        !line[i + 9] &&
        line[i + 10];
      if (p1 || p2) hits += 40;
    }
    return hits;
  };
  for (let r = 0; r < size; r += 1) {
    penalty += matchFinderLike(matrix[r]);
  }
  const colBuf = new Array<boolean>(size);
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r < size; r += 1) colBuf[r] = matrix[r][c];
    penalty += matchFinderLike(colBuf);
  }

  // Rule 4: balance of dark modules
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (matrix[r][c]) darkCount += 1;
    }
  }
  const total = size * size;
  const pct = (darkCount * 100) / total;
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Generates an ISO/IEC 18004 QR Code boolean matrix (`true` = dark module)
 * using Byte mode and Error Correction Level M (Versions 1–8).
 */
export function generateQrMatrix(text: string): boolean[][] {
  const bytes = encodeUtf8(text);
  const spec = selectVersion(bytes.length);
  const size = spec.size;

  const base: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r][c] = dark;
    isFunc[r][c] = true;
  };

  // 1. Finder patterns (7x7) + 1-module white separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (isBorder || isCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 2. Timing patterns (row 6 and col 6)
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunc(6, i, dark);
    setFunc(i, 6, dark);
  }

  // 3. Alignment patterns (5x5)
  for (const cr of spec.alignmentCenters) {
    for (const cc of spec.alignmentCenters) {
      const overlapsFinder =
        (cr <= 8 && cc <= 8) ||
        (cr <= 8 && cc >= size - 8) ||
        (cr >= size - 8 && cc <= 8);
      if (overlapsFinder) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // 4. Reserve Format Information modules + Dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
    setFunc(size - 1 - i, 8, false);
  }
  // Always-dark module at (4 * version + 9, 8) === (size - 8, 8)
  setFunc(size - 8, 8, true);

  // 5. Version Information (for Version >= 7)
  if (spec.version >= 7) {
    const verBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((verBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // 6. Place interleaved data + EC bits in standard zig-zag order
  const codewords = buildCodewords(bytes, spec);
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const col = rightCol - colOffset;
        if (isFunc[row][col]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byteVal = codewords[bitIdx >> 3];
          dark = ((byteVal >> (7 - (bitIdx & 7))) & 1) === 1;
        }
        bitIdx += 1;
        base[row][col] = dark;
      }
    }
    upward = !upward;
  }

  // 7. Evaluate all 8 mask patterns and select the minimum-penalty matrix
  let bestMatrix: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (isFunc[r][c] ? val : maskBitMatches(mask, r, c) ? !val : val)),
    );
    drawFormatBits(candidate, size, computeFormatBits(mask));
    const penalty = computePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMatrix = candidate;
    }
  }

  return bestMatrix!;
}

/**
 * Renders a crisp, spec-compliant standalone SVG string for `text`
 * with a standard 4-module white quiet zone.
 */
export function generateQrSvg(text: string, sizePx = 192): string {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const safeSize =
    typeof sizePx === "number" && Number.isFinite(sizePx) && sizePx > 0 ? Math.round(sizePx) : 192;

  const segments: string[] = [];
  for (let r = 0; r < n; r += 1) {
    const row = matrix[r];
    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < n && row[c]) c += 1;
      const runWidth = c - start;
      segments.push(`M${start + quiet} ${r + quiet}h${runWidth}v1h-${runWidth}z`);
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${safeSize}" height="${safeSize}" shape-rendering="crispEdges" role="img" aria-label="QR Code">`,
    `<rect width="${total}" height="${total}" fill="#ffffff"/>`,
    `<path d="${segments.join("")}" fill="#000000"/>`,
    `</svg>`,
  ].join("");
}

const ZALO_GROUP_INVITE_PATH_RE = /^\/g\/[A-Za-z0-9_-]{1,128}\/?$/;
const BARE_ZALO_GROUP_INVITE_RE =
  /^(?:zaloapp\.com|zalo\.me)\/g\/[A-Za-z0-9_-]{1,128}\/?(?:[?#].*)?$/i;
const AUTHORITY_HAS_USERINFO_RE = /^https?:\/\/[^/?#]*@/i;
const AUTHORITY_HAS_PORT_RE = /^https?:\/\/[^/?#]*:\d+(?:[/?#]|$)/i;

/**
 * Strictly validates a complete URL as an official Zalo group invite link
 * (matching Rust `validate_group_invite_link`: `http:`/`https:`, no credentials
 * or explicit port, exact host `zalo.me` or `zaloapp.com`, path `/g/<code>`).
 */
export function validateZaloGroupInviteUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (AUTHORITY_HAS_USERINFO_RE.test(trimmed) || AUTHORITY_HAS_PORT_RE.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "zalo.me" && host !== "zaloapp.com") return null;
  if (!ZALO_GROUP_INVITE_PATH_RE.test(parsed.pathname)) return null;
  return trimmed;
}

/**
 * Normalizes user-pasted group invite input for `JoinGroupByLinkModal`.
 * Accepts a strict `http(s)://(zalo.me|zaloapp.com)/g/<code>` URL, or an
 * anchored bare `zalo.me/g/<code>` / `zaloapp.com/g/<code>` with no scheme.
 * Strictly rejects non-Zalo hosts, embedded/query-param links, credentials,
 * ports, and non-HTTP(S) schemes.
 */
export function normalizeZaloGroupInviteInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const direct = validateZaloGroupInviteUrl(trimmed);
  if (direct) return direct;
  if (BARE_ZALO_GROUP_INVITE_RE.test(trimmed)) {
    return validateZaloGroupInviteUrl(`https://${trimmed}`);
  }
  return null;
}

/**
 * Extracts a standalone official Zalo group invitation URL
 * (`https://zalo.me/g/...` or `https://zaloapp.com/g/...`) from free text,
 * rejecting embedded query-param URLs, spoofed hosts, credentials, and ports.
 */
export function extractZaloGroupInviteLink(raw: string): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const tokenRe = /(?:^|[\s(\[<{"'])(https?:\/\/[^\s<>"')\]}]+)/gi;
  for (const match of raw.matchAll(tokenRe)) {
    const candidate = match[1].replace(/[.,;:!?]+$/, "");
    const validated = validateZaloGroupInviteUrl(candidate);
    if (!validated) continue;
    const parsed = new URL(validated);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${cleanPath}`;
  }
  return null;
}
