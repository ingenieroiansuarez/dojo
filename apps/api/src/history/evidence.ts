/**
 * Documents attached to a prior-history claim (D02-05 "documentos"): a photo of a certificate or
 * a PDF. Same rules as diary photos (real signature, metadata stripped) plus PDF, whose bytes must
 * start with the PDF header and may not carry active content the platform could serve back
 * (scripts, launch actions, embedded files, rich media, XFA forms). PDF metadata (author, tools)
 * is kept: rewriting a PDF safely needs a parser this budget does not have; the file is only ever
 * visible to its subject and to the academies it is shared with.
 */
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

export function checkPdf(raw: Buffer): Buffer {
  if (raw.byteLength === 0) throw new MediaRejected('empty');
  if (raw.byteLength > EVIDENCE_MAX_BYTES) throw new MediaRejected('too_large');
  if (raw.toString('latin1', 0, 5) !== '%PDF-') throw new MediaRejected('mismatch');
  if (ACTIVE_PDF.test(decodePdfNames(raw.toString('latin1')))) throw new MediaRejected('malformed');
  return raw;
}

/** Validates an evidence upload and returns the bytes to store. */
export function checkEvidence(type: EvidenceType, raw: Buffer): Buffer {
  if (type === 'application/pdf') return checkPdf(raw);
  // Photos: 5 MB, the same limit as diary photos, and the same metadata stripping.
  return checkMedia(type, raw).bytes;
}
