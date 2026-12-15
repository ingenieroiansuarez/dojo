/**
 * Documents attached to a prior-history claim (D02-05 "documentos"): a photo of a certificate or
 * a PDF. Same rules as diary photos (real signature, metadata stripped) plus PDF, whose bytes must
 * start with the PDF header and may not carry active content the platform could serve back
 * (scripts, launch actions, embedded files, rich media, XFA forms), whether those names sit in
 * plain objects or inside compressed object streams (/ObjStm, which are inflated and scanned too).
 * Encrypted PDFs, and object streams with any filter other than FlateDecode, cannot be inspected
 * and are refused. PDF metadata (author, tools)
 * is kept: rewriting a PDF safely needs a parser this budget does not have; the file is only ever
 * visible to its subject and to the academies it is shared with.
 */
import { inflateSync } from 'node:zlib';
import { checkMedia, MediaRejected } from '../journal/media';

export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const EVIDENCE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

export function evidenceType(type: string): EvidenceType | undefined {
  return (EVIDENCE_TYPES as readonly string[]).includes(type) ? (type as EvidenceType) : undefined;
}

/**
 * PDF name objects that make a document do something when opened. Names may be written with
 * #xx escapes (/J#61vaScript), so they are decoded before matching.
 */
const ACTIVE_PDF = /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA)(?![A-Za-z0-9])/;

function decodePdfNames(latin1: string): string {
  return latin1.replace(/\/[^\s/<>[\]()]*/g, (name) =>
    name.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
  );
}

const OBJECT_STREAM = /\/Type\s*\/ObjStm(?![A-Za-z0-9])/;
/** Each stream: its dictionary (the text before `stream`) and where its data starts. */
const STREAM = /<<((?:(?!<<|stream)[\s\S]|<<(?:(?!stream)[\s\S])*?>>)*?)>>\s*stream\r?\n/g;
/** Decoded object streams are capped so a small file cannot inflate into a huge buffer. */
const MAX_DECODED = 4 * EVIDENCE_MAX_BYTES;

/** The decoded text of every object stream; throws if one cannot be decoded. */
function objectStreams(raw: Buffer, latin1: string): string[] {
  const out: string[] = [];
  let total = 0;
  for (const m of latin1.matchAll(STREAM)) {
    const dict = decodePdfNames(m[1]!);
    if (!OBJECT_STREAM.test(dict)) continue;
    const filters = [...dict.matchAll(/\/(\w+Decode)\b/g)].map((f) => f[1]);
    if (filters.some((f) => f !== 'FlateDecode') || filters.length > 1)
      throw new MediaRejected('malformed');
    const start = m.index! + m[0].length;
    const end = latin1.indexOf('endstream', start);
    if (end < 0) throw new MediaRejected('malformed');
    const data = raw.subarray(start, end);
    let decoded: Buffer;
    try {
      decoded =
        filters.length === 0
          ? data
          : inflateSync(data, { maxOutputLength: MAX_DECODED - total, finishFlush: 2 });
    } catch {
      throw new MediaRejected('malformed');
    }
    total += decoded.length;
    out.push(decoded.toString('latin1'));
  }
  return out;
}

export function checkPdf(raw: Buffer): Buffer {
  if (raw.byteLength === 0) throw new MediaRejected('empty');
  if (raw.byteLength > EVIDENCE_MAX_BYTES) throw new MediaRejected('too_large');
  if (raw.toString('latin1', 0, 5) !== '%PDF-') throw new MediaRejected('mismatch');
  const latin1 = raw.toString('latin1');
  const names = decodePdfNames(latin1);
  // Encrypted documents hide their object streams from this check.
  if (/\/Encrypt(?![A-Za-z0-9])/.test(names)) throw new MediaRejected('malformed');
  if (ACTIVE_PDF.test(names)) throw new MediaRejected('malformed');
  for (const text of objectStreams(raw, latin1))
    if (ACTIVE_PDF.test(decodePdfNames(text))) throw new MediaRejected('malformed');
  return raw;
}

/** Validates an evidence upload and returns the bytes to store. */
export function checkEvidence(type: EvidenceType, raw: Buffer): Buffer {
  if (type === 'application/pdf') return checkPdf(raw);
  // Photos: 5 MB, the same limit as diary photos, and the same metadata stripping.
  return checkMedia(type, raw).bytes;
}
