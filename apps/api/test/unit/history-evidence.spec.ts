import { deflateSync } from 'node:zlib';
import { MediaRejected } from '../../src/journal/media';
import {
  checkEvidence,
  checkPdf,
  EVIDENCE_MAX_BYTES,
  evidenceType,
} from '../../src/history/evidence';

const pdf = (body: string) => Buffer.from(`%PDF-1.4\n${body}\n%%EOF\n`, 'latin1');
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as MediaRejected).reason;
  }
  return 'accepted';
};

describe('prior-history evidence documents', () => {
  it('accepts a plain PDF as is', () => {
    const b = pdf('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');
    expect(checkPdf(b)).toBe(b);
  });

  it('refuses what is not a PDF, empty or too large', () => {
    expect(reason(() => checkPdf(Buffer.from('<html>%PDF-')))).toBe('mismatch');
    expect(reason(() => checkPdf(Buffer.alloc(0)))).toBe('empty');
    expect(reason(() => checkPdf(Buffer.alloc(EVIDENCE_MAX_BYTES + 1, 0x25)))).toBe('too_large');
  });

  it('refuses active content, also when the name is #-escaped', () => {
    for (const body of [
      '<< /S /JavaScript /JS (x) >>',
      '<< /OpenAction << /S /Launch /F (cmd.exe) >> >>',
      '<< /Type /EmbeddedFile >>',
      '<< /RichMedia 3 0 R >>',
      '<< /AcroForm << /XFA 5 0 R >> >>',
      '<< /S /J#61vaScript >>',
      '<< /#4A#53 (x) >>',
    ])
      expect(reason(() => checkPdf(pdf(body)))).toBe('malformed');
    // Names that only start like an active one are fine.
    expect(reason(() => checkPdf(pdf('<< /JSONData 1 /Launcher 2 >>')))).toBe('accepted');
  });

  it('looks inside compressed object streams and refuses what it cannot inspect', () => {
    const objStm = (content: string, filter = '/Filter /FlateDecode') => {
      const data = filter.includes('Flate')
        ? deflateSync(Buffer.from(content, 'latin1'))
        : Buffer.from(content, 'latin1');
      return Buffer.concat([
        Buffer.from(
          `%PDF-1.5\n5 0 obj\n<< /Type /ObjStm /N 1 /First 4 ${filter} /Length ${data.length} >>\nstream\n`,
          'latin1',
        ),
        data,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
      ]);
    };
    expect(reason(() => checkPdf(objStm('6 0 << /S /JavaScript /JS (app.alert(1)) >>')))).toBe(
      'malformed',
    );
    expect(reason(() => checkPdf(objStm('6 0 << /S /Launch /F (x) >>', '')))).toBe('malformed');
    expect(reason(() => checkPdf(objStm('6 0 << /Type /Page >>')))).toBe('accepted');
    expect(reason(() => checkPdf(objStm('6 0 << /Type /Page >>', '/Filter /LZWDecode')))).toBe(
      'malformed',
    );
    // A corrupt Flate stream and encrypted documents cannot be inspected.
    const corrupt = Buffer.from(
      '%PDF-1.5\n<< /Type /ObjStm /Filter /FlateDecode >>\nstream\nnot-zlib\nendstream\n%%EOF',
      'latin1',
    );
    expect(reason(() => checkPdf(corrupt))).toBe('malformed');
    expect(reason(() => checkPdf(pdf('trailer << /Encrypt 9 0 R >>')))).toBe('malformed');
    // Ordinary compressed page content (not an object stream) is not decoded and is fine.
    const page = Buffer.concat([
      Buffer.from('%PDF-1.5\n<< /Filter /FlateDecode /Length 9 >>\nstream\n', 'latin1'),
      deflateSync(Buffer.from('BT ET')),
      Buffer.from('\nendstream\n%%EOF', 'latin1'),
    ]);
    expect(reason(() => checkPdf(page))).toBe('accepted');
  });

  it('only the closed list of types, and photos go through the diary photo checks', () => {
    expect(evidenceType('application/pdf')).toBe('application/pdf');
    expect(evidenceType('image/svg+xml')).toBeUndefined();
    expect(evidenceType('constructor')).toBeUndefined();
    expect(reason(() => checkEvidence('image/png', pdf('x')))).toBe('mismatch');
  });
});
