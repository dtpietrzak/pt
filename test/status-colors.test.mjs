import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");

function block(src, startRe, endRe) {
  const start = src.search(startRe);
  assert.ok(start >= 0, `missing ${startRe}`);
  const from = src.slice(start);
  const end = endRe ? from.search(endRe) : from.length;
  assert.ok(end > 0, `missing end for ${startRe}`);
  return from.slice(0, end);
}

function token(chunk, name) {
  const m = chunk.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(m, `missing --${name} in block`);
  return m[1].toLowerCase();
}

function hue(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = Math.round(h * 60);
  return h < 0 ? h + 360 : h;
}

const inRange = (h, lo, hi) => (lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi);

const light = block(css, /:root\s*\{/, /@media/);
const dark = block(css, /prefers-color-scheme:\s*dark[\s\S]*?:root\s*\{/, /\}\s*\}\s*\n\s*\/\*/);

for (const [label, chunk] of [["light", light], ["dark", dark]]) {
  test(`status tokens are traffic-light colors in ${label} mode`, () => {
    const y = token(chunk, "yellow"), o = token(chunk, "orange"), r = token(chunk, "red"), g = token(chunk, "green");
    assert.ok(inRange(hue(y), 30, 60), `${label} yellow ${y} hue ${hue(y)} should be gold`);
    assert.ok(inRange(hue(o), 10, 40), `${label} orange ${o} hue ${hue(o)} should be orange`);
    assert.ok(inRange(hue(r), 0, 20) || inRange(hue(r), 350, 360), `${label} red ${r} hue ${hue(r)} should be red`);
    assert.ok(inRange(hue(g), 60, 130), `${label} green ${g} hue ${hue(g)} should be green`);
    for (const [name, hex] of [["yellow", y], ["orange", o], ["red", r]]) {
      assert.ok(!inRange(hue(hex), 180, 270), `${label} --${name} ${hex} is still blue (hue ${hue(hex)})`);
    }
  });
}

test("status pills and dots use the traffic-light tokens, not theme blue", () => {
  assert.match(css, /\.pill\.yellow\s*\{[^}]*var\(--yellow-soft\)/);
  assert.match(css, /\.pill\.yellow\s*\{[^}]*color:\s*var\(--yellow\)/);
  assert.match(css, /\.pill\.orange\s*\{[^}]*var\(--orange-soft\)/);
  assert.match(css, /\.pill\.red\s*\{[^}]*var\(--red-soft\)/);
  assert.match(css, /\.dot\.yellow\s*\{[^}]*var\(--yellow\)/);
  assert.match(css, /\.status-yellow\s*\{[^}]*var\(--yellow-soft\)/);
  assert.doesNotMatch(css, /#9ab2ee|#b9c9ff|#5c7cd8|#8ea6ff|#6a82f5/);
});
