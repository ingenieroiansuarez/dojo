const test = require('node:test');
const assert = require('node:assert/strict');
const { canonicalize, CanonicalizationError, base58Encode, base58Decode } = require('../dist');

test('JCS sorts keys by UTF-16 code units and uses ECMAScript numbers (RFC 8785)', () => {
  // RFC 8785 section 3.2.3 sorting example (subset).
  assert.equal(
    canonicalize({
      '€': 'Euro Sign',
      '\r': 'Carriage Return',
      '😀': 'Emoji',
      1: 'One',
      '\u0080': 'Control',
    }),
    '{"\\r":"Carriage Return","1":"One","\u0080":"Control","€":"Euro Sign","😀":"Emoji"}',
  );
  assert.equal(
    canonicalize({ b: [1e21, 1e-7, -0, 0.1, 333333333.3333333] }),
    '{"b":[1e+21,1e-7,0,0.1,333333333.3333333]}',
  );
  assert.equal(canonicalize({ a: 'é\n"', z: null, m: true }), '{"a":"é\\n\\"","m":true,"z":null}');
});

test('JCS rejects values JSON cannot carry instead of dropping them', () => {
  for (const bad of [
    { a: undefined },
    { a: NaN },
    { a: Infinity },
    { a: 1n },
    { a: '\ud800' },
    [() => 1],
    new Date(0),
  ]) {
    assert.throws(() => canonicalize(bad), CanonicalizationError);
  }
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalize(cyclic), CanonicalizationError);
});

test('base58btc round-trips, including leading zeros', () => {
  for (const bytes of [
    [],
    [0],
    [0, 0, 1, 2],
    [255, 254, 253],
    Array.from({ length: 64 }, (_, i) => i * 3),
  ]) {
    const u8 = Uint8Array.from(bytes);
    assert.deepEqual(base58Decode(base58Encode(u8)), u8);
  }
  assert.equal(base58Encode(new TextEncoder().encode('Hello World!')), '2NEpo7TZRRrLZSi2U');
  assert.throws(() => base58Decode('0OIl'));
});

test('JCS accepts plain objects from another realm and rejects class instances', () => {
  const vm = require('node:vm');
  const foreign = vm.runInNewContext('({ b: 1, a: [{ c: null }] })');
  assert.equal(canonicalize(foreign), '{"a":[{"c":null}],"b":1}');
  assert.equal(canonicalize(Object.assign(Object.create(null), { x: 1 })), '{"x":1}');
  class Point {
    constructor() {
      this.x = 1;
    }
  }
  assert.throws(() => canonicalize(new Point()), CanonicalizationError);
  assert.throws(() => canonicalize(new Map()), CanonicalizationError);
});
