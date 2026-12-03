import test from "node:test";
import assert from "node:assert/strict";
import {
  extractZaloGroupInviteLink,
  generateQrMatrix,
  generateQrSvg,
  normalizeZaloGroupInviteInput,
  validateZaloGroupInviteUrl,
} from "../src/utils/qrSvg.ts";

function assertFinderPatternAt(matrix: boolean[][], top: number, left: number) {
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const expected = isBorder || isCenter;
      assert.equal(
        matrix[top + dr][left + dc],
        expected,
        `Finder mismatch at (${top + dr}, ${left + dc})`,
      );
    }
  }
}

function maskMatches(mask: number, r: number, c: number): boolean {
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

/**
 * Minimal QR Byte-mode decoder for single-block Versions 1–3 (EC Level M)
 * to independently verify format bits, unmasking, zig-zag data placement,
 * UTF-8 payload integrity, and Reed-Solomon syndromes in GF(256).
 */
function decodeSingleBlockQr(matrix: boolean[][]): {
  ecLevelBits: number;
  mask: number;
  text: string;
  codewords: Uint8Array;
} {
  const size = matrix.length;
  const version = (size - 17) / 4;
  assert.ok(version >= 1 && version <= 3, `Expected V1..V3, got ${version}`);

  // Read format info from Copy 1 (bits 14..0)
  const formatCoords: Array<[number, number]> = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ];
  let formatVal = 0;
  for (const [r, c] of formatCoords) {
    formatVal = (formatVal << 1) | (matrix[r][c] ? 1 : 0);
  }
  const unmaskedFmt = formatVal ^ 0b101010000010010;
  const data5 = unmaskedFmt >> 10;
  const ecLevelBits = (data5 >> 3) & 0b11;
  const mask = data5 & 0b111;

  // Mark function modules for V1..V3
  const isFunc = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const markRect = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r += 1) {
      for (let c = c0; c < c0 + w; c += 1) {
        if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r][c] = true;
      }
    }
  };
  markRect(0, 0, 9, 9);
  markRect(0, size - 8, 9, 8);
  markRect(size - 8, 0, 8, 9);
  for (let i = 0; i < size; i += 1) {
    isFunc[6][i] = true;
    isFunc[i][6] = true;
  }
  if (version === 2) markRect(16, 16, 5, 5);
  if (version === 3) markRect(20, 20, 5, 5);

  // Read unmasked zig-zag bits
  const bits: number[] = [];
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const col = rightCol - colOffset;
        if (isFunc[row][col]) continue;
        const bit = matrix[row][col] !== maskMatches(mask, row, col) ? 1 : 0;
        bits.push(bit);
      }
    }
    upward = !upward;
  }

  const cwCount = Math.floor(bits.length / 8);
  const codewords = new Uint8Array(cwCount);
  for (let i = 0; i < cwCount; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i * 8 + j];
    codewords[i] = b;
  }

  const mode = (codewords[0] >> 4) & 0xf;
  assert.equal(mode, 0b0100, "Expected Byte mode indicator 0100");
  const byteLen = ((codewords[0] & 0xf) << 4) | ((codewords[1] >> 4) & 0xf);
  const payload = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    payload[i] = ((codewords[1 + i] & 0xf) << 4) | ((codewords[2 + i] >> 4) & 0xf);
  }
  const text = new TextDecoder().decode(payload);
  return { ecLevelBits, mask, text, codewords };
}

function gf256EvalPoly(coeffs: Uint8Array, x: number): number {
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let v = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = v;
    log[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) exp[i] = exp[i - 255];
  const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : exp[log[a] + log[b]]);

  let acc = 0;
  for (let i = 0; i < coeffs.length; i += 1) {
    acc = mul(acc, x) ^ coeffs[i];
  }
  return acc;
}

test("generateQrMatrix produces expected version sizes for Version 1 through Version 6", () => {
  // V1 (<= 14 bytes) -> 21x21
  const m1 = generateQrMatrix("https://z.me/a");
  assert.equal(m1.length, 21);
  assert.equal(m1[0].length, 21);

  // V2 (15..26 bytes) -> 25x25
  const m2 = generateQrMatrix("https://zalo.me/g/ab12cd");
  assert.equal(m2.length, 25);

  // V3 (27..42 bytes) -> 29x29
  const m3 = generateQrMatrix("https://zalo.me/g/tezaGroupInvite2026");
  assert.equal(m3.length, 29);

  // V4 (43..62 bytes) -> 33x33
  const m4 = generateQrMatrix("https://zalo.me/g/tezaGroupInviteLinkWithLongCode123456");
  assert.equal(m4.length, 33);

  // V5 (63..84 bytes) -> 37x37
  const m5 = generateQrMatrix(`https://zalo.me/g/${"a".repeat(55)}`);
  assert.equal(m5.length, 37);

  // V6 (85..106 bytes) -> 41x41
  const m6 = generateQrMatrix(`https://zalo.me/g/${"b".repeat(88)}`);
  assert.equal(m6.length, 41);
});

test("generateQrMatrix places finder, separator, timing, dark, and alignment patterns correctly", () => {
  const url = "https://zalo.me/g/teza987654";
  const matrix = generateQrMatrix(url);
  const size = matrix.length;
  assert.equal(size, 29); // 28 bytes -> Version 3 (29x29)

  // Three 7x7 finder patterns
  assertFinderPatternAt(matrix, 0, 0);
  assertFinderPatternAt(matrix, 0, size - 7);
  assertFinderPatternAt(matrix, size - 7, 0);

  // Separators (white border around finders)
  for (let i = 0; i < 8; i += 1) {
    assert.equal(matrix[7][i], false, `Top-left horizontal separator at (7, ${i})`);
    assert.equal(matrix[i][7], false, `Top-left vertical separator at (${i}, 7)`);
    assert.equal(matrix[7][size - 1 - i], false, `Top-right horizontal separator`);
    assert.equal(matrix[i][size - 8], false, `Top-right vertical separator`);
    assert.equal(matrix[size - 8][i], false, `Bottom-left horizontal separator`);
    assert.equal(matrix[size - 1 - i][7], false, `Bottom-left vertical separator`);
  }

  // Timing patterns along row 6 and col 6
  for (let i = 8; i < size - 8; i += 1) {
    const expected = i % 2 === 0;
    assert.equal(matrix[6][i], expected, `Horizontal timing at (6, ${i})`);
    assert.equal(matrix[i][6], expected, `Vertical timing at (${i}, 6)`);
  }

  // Always-dark module at (size - 8, 8)
  assert.equal(matrix[size - 8][8], true);

  // Version 3 alignment pattern centered at (22, 22)
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      assert.equal(matrix[22 + dr][22 + dc], dist === 2 || dist === 0);
    }
  }

  // Format information copies must agree on all 15 bits
  const copy1: boolean[] = [
    matrix[8][0],
    matrix[8][1],
    matrix[8][2],
    matrix[8][3],
    matrix[8][4],
    matrix[8][5],
    matrix[8][7],
    matrix[8][8],
    matrix[7][8],
    matrix[5][8],
    matrix[4][8],
    matrix[3][8],
    matrix[2][8],
    matrix[1][8],
    matrix[0][8],
  ];
  const copy2: boolean[] = [
    matrix[size - 1][8],
    matrix[size - 2][8],
    matrix[size - 3][8],
    matrix[size - 4][8],
    matrix[size - 5][8],
    matrix[size - 6][8],
    matrix[size - 7][8],
    matrix[8][size - 8],
    matrix[8][size - 7],
    matrix[8][size - 6],
    matrix[8][size - 5],
    matrix[8][size - 4],
    matrix[8][size - 3],
    matrix[8][size - 2],
    matrix[8][size - 1],
  ];
  assert.deepEqual(copy1, copy2);
});

test("generateQrMatrix round-trips exact Byte-mode payload and satisfies all GF(256) RS syndromes", () => {
  const cases = [
    { text: "https://z.me/1", expectedEcCount: 10 }, // Version 1 (14 bytes)
    { text: "https://zalo.me/g/teza123", expectedEcCount: 16 }, // Version 2 (25 bytes)
    { text: "https://zalo.me/g/teza_group_2026_invite", expectedEcCount: 26 }, // Version 3 (40 bytes)
  ];

  // Build α^k values in GF(256)
  const exp = new Uint8Array(256);
  let v = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = v;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }

  for (const tc of cases) {
    const matrix = generateQrMatrix(tc.text);
    const decoded = decodeSingleBlockQr(matrix);
    assert.equal(decoded.ecLevelBits, 0b00, "EC Level M bits must be 00");
    assert.equal(decoded.text, tc.text);

    // Every Reed-Solomon syndrome C(α^k) for k = 0..ecCount-1 must be zero
    for (let k = 0; k < tc.expectedEcCount; k += 1) {
      assert.equal(
        gf256EvalPoly(decoded.codewords, exp[k]),
        0,
        `RS syndrome k=${k} failed for "${tc.text}"`,
      );
    }
  }
});

test("generateQrSvg produces valid SVG markup with quiet zone and requested dimensions", () => {
  const svg = generateQrSvg("https://zalo.me/g/teza12345", 220);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(svg.includes('width="220"'));
  assert.ok(svg.includes('height="220"'));
  // 27 bytes -> Version 3 (29x29) + 4 quiet zone on each side -> viewBox 37x37
  assert.ok(svg.includes('viewBox="0 0 37 37"'));
  assert.ok(svg.includes('<rect width="37" height="37" fill="#ffffff"/>'));
  assert.ok(svg.includes('<path d="M4 4h7v1h-7z'));
});

test("generateQrMatrix is deterministic and supports UTF-8 text", () => {
  const text = "Nhóm Teza Việt Nam 🚀"; // 26 UTF-8 bytes -> Version 2 (25x25)
  const a = generateQrMatrix(text);
  const b = generateQrMatrix(text);
  assert.deepEqual(a, b);
  assert.equal(a.length, 25);
  assert.equal(decodeSingleBlockQr(a).text, text);
});

test("extractZaloGroupInviteLink extracts valid Zalo group invite links and rejects non-matching strings", () => {
  assert.equal(
    extractZaloGroupInviteLink("https://zalo.me/g/abcdef123"),
    "https://zalo.me/g/abcdef123",
  );
  assert.equal(
    extractZaloGroupInviteLink("Mời bạn vào nhóm: https://zaloapp.com/g/Teza_Team-01 nhé!"),
    "https://zaloapp.com/g/Teza_Team-01",
  );
  assert.equal(
    extractZaloGroupInviteLink("http://zalo.me/g/xyz789?from=share"),
    "http://zalo.me/g/xyz789",
  );
  assert.equal(extractZaloGroupInviteLink("https://zalo.me/0912345678"), null);
  assert.equal(extractZaloGroupInviteLink("https://example.com/g/abcdef123"), null);
  assert.equal(extractZaloGroupInviteLink("https://evilzalo.me/g/abcdef123"), null);
  assert.equal(
    extractZaloGroupInviteLink("https://evil.com/?next=https://zalo.me/g/abcdef123"),
    null,
  );
  assert.equal(extractZaloGroupInviteLink("https://user:pass@zalo.me/g/abcdef123"), null);
  assert.equal(extractZaloGroupInviteLink("https://zalo.me:8080/g/abcdef123"), null);
  assert.equal(extractZaloGroupInviteLink("   "), null);
});

test("validateZaloGroupInviteUrl and normalizeZaloGroupInviteInput reject non-Zalo bypass URLs", () => {
  // Valid strict URLs
  assert.equal(
    validateZaloGroupInviteUrl("https://zalo.me/g/abc123_XY-9"),
    "https://zalo.me/g/abc123_XY-9",
  );
  assert.equal(
    validateZaloGroupInviteUrl("https://zaloapp.com/g/team42?ref=1"),
    "https://zaloapp.com/g/team42?ref=1",
  );
  assert.equal(
    validateZaloGroupInviteUrl("http://ZALO.ME/g/upper01/"),
    "http://ZALO.ME/g/upper01/",
  );

  // Bare links allowed ONLY via normalizeZaloGroupInviteInput when anchored with no scheme
  assert.equal(validateZaloGroupInviteUrl("zalo.me/g/bare123"), null);
  assert.equal(
    normalizeZaloGroupInviteInput("zalo.me/g/bare123"),
    "https://zalo.me/g/bare123",
  );
  assert.equal(
    normalizeZaloGroupInviteInput("zaloapp.com/g/bare_456?a=1"),
    "https://zaloapp.com/g/bare_456?a=1",
  );

  // Security bypass cases MUST be rejected by both validators
  const bypasses = [
    "https://evilzalo.me/g/abc",
    "https://sub.zalo.me/g/abc",
    "https://evil.com/zalo.me/g/abc",
    "https://evil.com/?next=https://zalo.me/g/abc",
    "ftp://zalo.me/g/abc",
    "javascript:alert('zalo.me/g/abc')",
    "https://user:pass@zalo.me/g/abc",
    "https://user@zalo.me/g/abc",
    "https://zalo.me:8443/g/abc",
    "https://zalo.me:443/g/abc",
    "https://zalo.me/g/abc/extra",
    "https://zalo.me/g/",
    `https://zalo.me/g/${"a".repeat(129)}`,
    "Check out zalo.me/g/abc",
    "",
  ];
  for (const bad of bypasses) {
    assert.equal(validateZaloGroupInviteUrl(bad), null, `validate must reject: ${bad}`);
    assert.equal(normalizeZaloGroupInviteInput(bad), null, `normalize must reject: ${bad}`);
  }
});
