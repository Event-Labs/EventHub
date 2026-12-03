const { detectFileMagic, validateUploadedFile } = require('./fileValidator');

describe('fileValidator', () => {
  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const validWebp = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBP', 'ascii'),
    Buffer.from('VP8 ', 'ascii'),
  ]);
  const fakeWavRiff = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WAVE', 'ascii'),
  ]);
  const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'ascii');
  const fakeDocxZip = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('random_archive_entry.txt', 'ascii'),
  ]);
  const validDocxZip = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('[Content_Types].xmlPK\x03\x04word/document.xml', 'latin1'),
  ]);

  test('detects genuine PNG, JPEG, WEBP, PDF, and OOXML DOCX buffers', () => {
    expect(detectFileMagic(validPng, 'poster.png')).toEqual({
      valid: true,
      kind: 'png',
      mimeType: 'image/png',
    });
    expect(detectFileMagic(validJpg, 'photo.jpg').kind).toBe('jpg');
    expect(detectFileMagic(validWebp, 'banner.webp').kind).toBe('webp');
    expect(detectFileMagic(validPdf, 'permit.pdf').kind).toBe('pdf');
    expect(detectFileMagic(validDocxZip, 'plan.docx').kind).toBe('docx');
  });

  test('rejects WAVE RIFF masquerading as WEBP', () => {
    const res = detectFileMagic(fakeWavRiff, 'spoof.webp');
    expect(res.valid).toBe(false);
  });

  test('blocks SVG, HTML, and Windows PE (.exe) payloads even when renamed to .png or .pdf', () => {
    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    const htmlPayload = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>');
    const exePayload = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);

    expect(detectFileMagic(svgPayload, 'avatar.png').valid).toBe(false);
    expect(detectFileMagic(svgPayload, 'logo.svg').valid).toBe(false);
    expect(detectFileMagic(htmlPayload, 'policy.pdf').valid).toBe(false);
    expect(detectFileMagic(exePayload, 'invoice.pdf').valid).toBe(false);
  });

  test('blocks generic ZIP renamed to .docx and ZIP archives containing executables', () => {
    expect(detectFileMagic(fakeDocxZip, 'fake.docx').valid).toBe(false);

    const maliciousZip = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('dropper/payload.exePK', 'latin1'),
    ]);
    expect(detectFileMagic(maliciousZip, 'bundle.zip').valid).toBe(false);
  });

  test('prevents extension masquerading and enforces per-policy size limits', () => {
    // Valid PNG bytes but named .pdf -> rejected
    expect(() =>
      validateUploadedFile(
        { buffer: validPng, originalname: 'fake.pdf', mimetype: 'application/pdf' },
        'organizer_document',
      ),
    ).toThrow(/không khớp/i);

    // Oversized avatar (> 5MB) -> rejected with 413
    const hugeJpg = Buffer.concat([validJpg, Buffer.alloc(5 * 1024 * 1024 + 100)]);
    expect(() =>
      validateUploadedFile(
        { buffer: hugeJpg, originalname: 'avatar.jpg', mimetype: 'image/jpeg' },
        'avatar',
      ),
    ).toThrow(/vượt quá giới hạn/i);

    // Valid organizer document PDF -> accepted
    const ok = validateUploadedFile(
      { buffer: validPdf, originalname: 'giay phep #1.pdf', mimetype: 'application/pdf' },
      'organizer_document',
    );
    expect(ok.kind).toBe('pdf');
    expect(ok.mimeType).toBe('application/pdf');
    expect(ok.safeFilename).toBe('giay_phep_1.pdf');
  });
});

