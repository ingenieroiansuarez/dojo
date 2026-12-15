/**
 * JSON Canonicalization Scheme (RFC 8785).
 *
 * Keys are sorted by UTF-16 code units, numbers use the ECMAScript shortest round-trip form, and
 * strings use JSON escaping. Values JSON cannot represent (undefined, functions, NaN, Infinity,
 * bigint) and strings with lone surrogates are rejected instead of being silently dropped, because a
 * signer and a verifier that disagree on them would disagree on the signed bytes.
 */
export class CanonicalizationError extends Error {}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function str(value: string): string {
  if (LONE_SURROGATE.test(value)) throw new CanonicalizationError('lone surrogate in string');
  return JSON.stringify(value);
}

function serialize(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalizationError('non-finite number');
      return JSON.stringify(value);
    case 'string':
      return str(value);
    case 'object':
      break;
    default:
      throw new CanonicalizationError(`unsupported value of type ${typeof value}`);
  }
  const obj = value as object;
  if (seen.has(obj)) throw new CanonicalizationError('cyclic structure');
  seen.add(obj);
  let out: string;
  if (Array.isArray(obj)) {
    out = `[${obj.map((item) => serialize(item, seen)).join(',')}]`;
  } else {
    // Plain objects from any realm (vm contexts, structuredClone): the prototype is null or some
    // realm's Object.prototype. Dates, Maps and class instances are rejected.
    const proto = Object.getPrototypeOf(obj);
    const plain =
      Object.prototype.toString.call(obj) === '[object Object]' &&
      (proto === null || Object.getPrototypeOf(proto) === null);
    if (!plain) {
      throw new CanonicalizationError('only plain objects can be canonicalized');
    }
    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    out = `{${keys.map((k) => `${str(k)}:${serialize(record[k], seen)}`).join(',')}}`;
  }
  seen.delete(obj);
  return out;
}

export function canonicalize(value: unknown): string {
  return serialize(value, new Set());
}

export function canonicalBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalize(value));
}
