import test from 'node:test';
import assert from 'node:assert/strict';
import { qrSvg } from '../lib/qr.ts';

test('renders a standalone SVG for an invitation link', async () => {
  const svg = await qrSvg(`https://demo.example/unirse#t=${'a'.repeat(43)}`);
  assert.match(svg, /^<svg[^>]+xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg, /<path[^>]+fill="#ffffff"/);
  assert.doesNotMatch(svg, /<script|on\w+=/i);
});
