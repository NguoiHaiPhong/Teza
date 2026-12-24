import assert from "node:assert/strict";
import test from "node:test";
import {
  isZaloE2eeCiphertext,
  sanitizeE2eePreviewText,
} from "../src/utils/e2eeDetect.ts";

const SAMPLE_OUTGOING =
  "AzMII1oSIQXUbqwc/OBKoIA6DXuKol393JAQ3isaB+lQSpm+kIFubxohBYIpxZzrRLTfni4t1kcohOXxux8A2OgAJN+hWOyZPH9NIkMzCiEFLQf8sw+RG664posoaiqdbzhZ/UQDCL0ZSwOyzjBfIW0Q0DwYACIQM5mDb3/GacFMjVaJCphj3ChOW/4HxVxHKNJGMIRa";
const SAMPLE_VIDEO =
  "AzMSIQVKRxhGODfwbUaxvHiNegm9S8dzhYhB1//8x21QeOIDGhohBf9/L+TAm6AO6qPec84g46m8CsfDlumef2ZLnw/z04ZcIpIBMwohBXDRe3e5kV16+3pqHPQdmg0tAnLWNXcAPwBR1+T3ihQDEAUYACJgiXEtXtl/z+XEyZD9Fc4GdfQBveg2U+dUoDbLpozg+m6oJSPzRUUTIZKskvp7SUS79gC9gVuTJKVWvyTtkBrKTojsWIOncbI2V7aDDNpsyQhrzX1KBYHbrStbadfWkAzehpI8imPRpL4o934whFo=";

test("isZaloE2eeCiphertext detects Signal v3 payloads and rejects ordinary messages", () => {
  assert.equal(isZaloE2eeCiphertext(SAMPLE_OUTGOING), true);
  assert.equal(isZaloE2eeCiphertext(SAMPLE_VIDEO), true);
  assert.equal(isZaloE2eeCiphertext(""), false);
  assert.equal(isZaloE2eeCiphertext("Xin chào bạn"), false);
  assert.equal(
    isZaloE2eeCiphertext("https://example.com/a/very/long/url/that/exceeds/forty/eight"),
    false,
  );
  assert.equal(
    isZaloE2eeCiphertext("teza-p2p://v1/eyJ2IjoxLCJ0b2tlbiI6ImFiY2RlZjAxMjM0NTY3ODkwMTIzNDU2Nzg5MCJ9"),
    false,
  );
  assert.equal(
    isZaloE2eeCiphertext("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
    false,
  );
});

test("sanitizeE2eePreviewText replaces raw and prefixed E2EE previews cleanly", () => {
  const placeholder = "🔒 E2EE";
  assert.equal(sanitizeE2eePreviewText(SAMPLE_OUTGOING, placeholder), placeholder);
  assert.equal(
    sanitizeE2eePreviewText(`Bạn: ${SAMPLE_OUTGOING}`, placeholder),
    `Bạn: ${placeholder}`,
  );
  assert.equal(
    sanitizeE2eePreviewText("Minh: Hẹn 10h nhé", placeholder),
    "Minh: Hẹn 10h nhé",
  );
});
