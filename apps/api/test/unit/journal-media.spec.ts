import {
  checkMedia,
  MEDIA_LIMITS,
  MediaRejected,
  sniff,
  stripJpeg,
  stripPng,
  stripWebp,
} from '../../src/journal/media';

const seg = (marker: number, payload: string | Buffer) => {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : payload;
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
const jpeg = () =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, 'JFIF\0\x01\x01'),
    seg(0xe1, 'Exif\0\0GPSLatitude 4.6097N'),
    seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'),
    seg(0xee, 'Adobe'),
    seg(0xfe, 'shot on Phone X'),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]),
  ]);

const crcless = (type: string, data: string) => {
  const d = Buffer.from(data, 'latin1');
  const b = Buffer.alloc(12 + d.length);
  b.writeUInt32BE(d.length, 0);
  b.write(type, 4, 'latin1');
  d.copy(b, 8);
  return b;
};
const png = () =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crcless('IHDR', '\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0'),
    crcless('tEXt', 'Author\0Someone'),
    crcless('eXIf', 'MM\0*GPS'),
    crcless('IDAT', 'pixels'),
    crcless('IEND', ''),
  ]);

const riffChunk = (type: string, data: Buffer) => {
  const h = Buffer.alloc(8);
  h.write(type, 0, 'latin1');
  h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
};
const webp = () => {
  const body = Buffer.concat([
    riffChunk('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
    riffChunk('VP8L', Buffer.from('image-data', 'latin1')),
    riffChunk('EXIF', Buffer.from('GPS here', 'latin1')),
    riffChunk('XMP ', Buffer.from('<xmp/>', 'latin1')),
  ]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
};
const mp4 = (brand = 'isom') =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from(`ftyp${brand}`, 'latin1'),
    Buffer.alloc(16),
  ]);

const reason = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof MediaRejected ? e.reason : 'other';
  }
  return 'ok';
};

describe('journal media checks (D03-07)', () => {
  it('JPEG loses EXIF, XMP and comments but keeps image data and colour info', () => {
    const out = stripJpeg(jpeg()).toString('latin1');
    expect(out).not.toMatch(/Exif|GPS|xmpmeta|Phone X/);
    expect(out).toContain('JFIF');
    expect(out).toContain('Adobe');
    expect(out.endsWith('\x12\x34\xff\x00\x56\xff\xd9')).toBe(true);
    expect(reason(() => stripJpeg(Buffer.from([0xff, 0xd8, 0x00, 0x01])))).toBe('malformed');
    expect(
      reason(() =>
        stripJpeg(Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, 'x')]).subarray(0, 5)),
      ),
    ).toBe('malformed');
  });

  it('JPEG metadata between scans or after the image goes too, and nothing survives EOI', () => {
    const progressive = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      seg(0xdb, Buffer.alloc(65, 1)),
      seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
      Buffer.from([0x11, 0xff, 0x00, 0x22, 0xff, 0xd0, 0x33]),
      seg(0xe1, 'Exif\0\0GPS between scans'),
      seg(0xfe, 'comment between scans'),
      seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
      Buffer.from([0x44, 0x55]),
      Buffer.from([0xff, 0xd9]),
      Buffer.from('trailing GPS data', 'latin1'),
    ]);
    const out = checkMedia('image/jpeg', progressive).bytes;
    const text = out.toString('latin1');
    expect(text).not.toMatch(/GPS|comment/);
    expect(out.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    // Scan data, stuffing and restart markers are kept byte for byte.
    expect(out.includes(Buffer.from([0x11, 0xff, 0x00, 0x22, 0xff, 0xd0, 0x33]))).toBe(true);
    expect(out.includes(Buffer.from([0x44, 0x55, 0xff, 0xd9]))).toBe(true);
    // A scan that never ends is malformed.
    expect(
      reason(() =>
        stripJpeg(
          Buffer.concat([
            Buffer.from([0xff, 0xd8]),
            seg(0xda, Buffer.from([1])),
            Buffer.from([1, 2]),
          ]),
        ),
      ),
    ).toBe('malformed');
  });

  it('PNG and WebP lose text and EXIF; WebP clears the VP8X flags and fixes its size', () => {
    const p = stripPng(png()).toString('latin1');
    expect(p).not.toMatch(/tEXt|eXIf|Someone|GPS/);
    expect(p).toMatch(/IHDR[\s\S]*IDAT[\s\S]*IEND/);
    const w = stripWebp(webp());
    expect(w.toString('latin1')).not.toMatch(/EXIF|XMP |GPS/);
    expect(w.readUInt32LE(4)).toBe(w.length - 8);
    expect(w[20]! & 0x0c).toBe(0);
    expect(sniff(w)).toBe('webp');
  });

  it('the declared type must match the real bytes, within the limit of its kind', () => {
    expect(checkMedia('image/jpeg', jpeg())).toMatchObject({
      kind: 'photo',
      contentType: 'image/jpeg',
    });
    expect(checkMedia('video/mp4', mp4())).toMatchObject({ kind: 'video' });
    expect(checkMedia('video/mp4', mp4('qt  '))).toMatchObject({ kind: 'video' });
    expect(checkMedia('audio/mp4; codecs=mp4a', mp4('M4A '))).toMatchObject({ kind: 'voice' });
    expect(checkMedia('audio/ogg', Buffer.from('OggS\0rest'))).toMatchObject({ kind: 'voice' });
    expect(checkMedia('video/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]))).toMatchObject({
      kind: 'video',
    });
    // An executable or HTML named as a photo, a PNG declared as JPEG, unknown types.
    expect(reason(() => checkMedia('image/jpeg', Buffer.from('MZ\x90\0PE')))).toBe('mismatch');
    expect(reason(() => checkMedia('image/jpeg', png()))).toBe('mismatch');
    expect(reason(() => checkMedia('image/png', Buffer.from('<html><script>')))).toBe('mismatch');
    expect(reason(() => checkMedia('text/html', Buffer.from('<html>')))).toBe('type');
    for (const t of ['constructor', '__proto__', 'hasOwnProperty'])
      expect(reason(() => checkMedia(t, jpeg()))).toBe('type');
    expect(reason(() => checkMedia('image/svg+xml', Buffer.from('<svg/>')))).toBe('type');
    expect(reason(() => checkMedia(undefined, jpeg()))).toBe('type');
    expect(reason(() => checkMedia('image/jpeg', Buffer.alloc(0)))).toBe('empty');
    const big = Buffer.concat([jpeg(), Buffer.alloc(MEDIA_LIMITS.photo)]);
    expect(reason(() => checkMedia('image/jpeg', big))).toBe('too_large');
    expect(
      reason(() =>
        checkMedia('video/mp4', Buffer.concat([mp4(), Buffer.alloc(MEDIA_LIMITS.video)])),
      ),
    ).toBe('too_large');
  });
});
