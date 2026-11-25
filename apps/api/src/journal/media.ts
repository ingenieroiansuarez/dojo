/**
 * Journal media (D03-07): what a diary entry may carry and how an upload is checked before it is
 * stored. The declared Content-Type must match the file's real signature (threat model "MIME
 * real"), each kind has its own size limit, and photos lose their metadata (EXIF/XMP/comments,
 * which can hold GPS and device data) before they are written. Audio and video keep their
 * container metadata: rewriting MP4/WebM safely needs a remuxer this budget does not have yet.
 */
export const MEDIA_KINDS = ['photo', 'voice', 'video'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

const MB = 1024 * 1024;
/** Decided by Ian on 2026-11-25: photos 5 MB, voice 10 MB, short video 25 MB. */
export const MEDIA_LIMITS: Record<MediaKind, number> = {
  photo: 5 * MB,
  voice: 10 * MB,
  video: 25 * MB,
};
export const MAX_MEDIA_PER_ENTRY = 6;

type Family = 'jpeg' | 'png' | 'webp' | 'mp4' | 'quicktime' | 'webm' | 'ogg' | 'mpeg';

/** Accepted Content-Types, each with its kind and the signature its bytes must carry. */
export const MEDIA_TYPES: Record<string, { kind: MediaKind; family: Family }> = {
  'image/jpeg': { kind: 'photo', family: 'jpeg' },
  'image/png': { kind: 'photo', family: 'png' },
  'image/webp': { kind: 'photo', family: 'webp' },
  'audio/mp4': { kind: 'voice', family: 'mp4' },
  'audio/webm': { kind: 'voice', family: 'webm' },
  'audio/ogg': { kind: 'voice', family: 'ogg' },
  'audio/mpeg': { kind: 'voice', family: 'mpeg' },
  'video/mp4': { kind: 'video', family: 'mp4' },
  'video/webm': { kind: 'video', family: 'webm' },
  'video/quicktime': { kind: 'video', family: 'quicktime' },
};

/** The allowlist entry of a Content-Type; never an inherited property such as `constructor`. */
export function mediaSpec(type: string): { kind: MediaKind; family: Family } | undefined {
  return Object.hasOwn(MEDIA_TYPES, type) ? MEDIA_TYPES[type] : undefined;
}

export class MediaRejected extends Error {
  constructor(readonly reason: 'type' | 'mismatch' | 'too_large' | 'malformed' | 'empty') {
    super(`media ${reason}`);
  }
}

const startsWith = (b: Buffer, sig: number[], at = 0) =>
  b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b: Buffer, at: number, s: string) =>
  b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;

/** The container family the bytes really are, or null. */
export function sniff(b: Buffer): Family | null {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'webp';
  if (ascii(b, 4, 'ftyp')) return ascii(b, 8, 'qt  ') ? 'quicktime' : 'mp4';
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return 'webm';
  if (ascii(b, 0, 'OggS')) return 'ogg';
  if (ascii(b, 0, 'ID3') || (b.length > 1 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0))
    return 'mpeg';
  return null;
}

export interface CheckedMedia {
  kind: MediaKind;
  contentType: string;
  bytes: Buffer;
}

/** Validates an upload and returns the bytes to store (photos without metadata). */
export function checkMedia(contentType: string | undefined, raw: Buffer): CheckedMedia {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  const spec = mediaSpec(type);
  if (!spec) throw new MediaRejected('type');
  if (raw.byteLength === 0) throw new MediaRejected('empty');
  if (raw.byteLength > MEDIA_LIMITS[spec.kind]) throw new MediaRejected('too_large');
  const real = sniff(raw);
  // A QuickTime-branded file uploaded as video/mp4 (or the reverse) is the same ISO container.
  const sameIso = (a: Family | null, b: Family) =>
    a !== null && ['mp4', 'quicktime'].includes(a) && ['mp4', 'quicktime'].includes(b);
  if (real !== spec.family && !sameIso(real, spec.family)) throw new MediaRejected('mismatch');
  const bytes =
    spec.family === 'jpeg'
      ? stripJpeg(raw)
      : spec.family === 'png'
        ? stripPng(raw)
        : spec.family === 'webp'
          ? stripWebp(raw)
          : raw;
  return { kind: spec.kind, contentType: type, bytes };
}

/**
 * Drops APP1..APP15 (EXIF, XMP, IPTC…) except APP14 (Adobe colour) and COM segments, wherever
 * they are: before the first scan, between scans (progressive JPEGs) or after the image. Scan data
 * is copied as is (its 0xFF00 stuffing and RST markers included), and anything after EOI is cut.
 */
export function stripJpeg(b: Buffer): Buffer {
  const out: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new MediaRejected('malformed');
    let m = b[i + 1];
    while (m === 0xff) m = b[++i + 1]; // fill bytes
    if (m === undefined) throw new MediaRejected('malformed');
    if (m === 0xd9) return Buffer.concat([...out, b.subarray(i, i + 2)]); // EOI: drop the tail
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      out.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > b.length) throw new MediaRejected('malformed');
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) throw new MediaRejected('malformed');
    const end = i + 2 + len;
    const drop = (m >= 0xe1 && m <= 0xef && m !== 0xee) || m === 0xfe;
    if (!drop) out.push(b.subarray(i, end));
    i = end;
    if (m === 0xda) {
      // Entropy-coded data runs until a marker that is neither stuffing (FF00) nor RSTn.
      let j = end;
      while (j < b.length) {
        if (b[j] !== 0xff) {
          j++;
          continue;
        }
        const n = b[j + 1];
        if (n === undefined) throw new MediaRejected('malformed');
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) {
          j += 2;
          continue;
        }
        if (n === 0xff) {
          j++;
          continue;
        }
        break;
      }
      out.push(b.subarray(end, j));
      i = j;
    }
  }
  throw new MediaRejected('malformed');
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

/** Drops PNG text, time and EXIF chunks; everything else is kept as is. */
export function stripPng(b: Buffer): Buffer {
  const out: Buffer[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.toString('latin1', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > b.length) throw new MediaRejected('malformed');
    if (!PNG_DROP.has(type)) out.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(out);
  }
  throw new MediaRejected('malformed');
}

/** Drops WebP EXIF and XMP chunks and clears their flags in VP8X. */
export function stripWebp(b: Buffer): Buffer {
  if (b.length < 12) throw new MediaRejected('malformed');
  const chunks: Buffer[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = b.toString('latin1', i, i + 4);
    const len = b.readUInt32LE(i + 4);
    const end = i + 8 + len + (len % 2);
    if (i + 8 + len > b.length) throw new MediaRejected('malformed');
    const chunk = Buffer.from(b.subarray(i, Math.min(end, b.length)));
    if (type === 'VP8X' && len >= 1) chunk[8] = chunk[8]! & ~(0x08 | 0x04);
    if (type !== 'EXIF' && type !== 'XMP ') chunks.push(chunk);
    i = end;
  }
  if (i < b.length) throw new MediaRejected('malformed');
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}
