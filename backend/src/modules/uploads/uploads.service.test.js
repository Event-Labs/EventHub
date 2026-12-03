process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'demo-eventhub';
process.env.CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || '1234567890';
process.env.CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || 'test-cloudinary-secret';
process.env.APP_URL = process.env.APP_URL || 'http://localhost:3000';

const uploadsService = require('./uploads.service');

describe('uploadsService private document protection & signatures', () => {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  const rawPrivateUrl = `https://res.cloudinary.com/${cloud}/raw/private/v1781000001/eventhub/organizers/documents/permit_doc.pdf`;
  const imgPrivateUrl = `https://res.cloudinary.com/${cloud}/image/private/v1781000002/eventhub/organizers/documents/selfie_card.jpg`;
  const legacyPublicUrl = `https://res.cloudinary.com/${cloud}/image/upload/v1781000003/eventhub/events/banners/public_banner.jpg`;

  test('identifies private/authenticated Cloudinary URLs and ignores public URLs', () => {
    expect(uploadsService.isPrivateCloudinaryUrl(rawPrivateUrl)).toBe(true);
    expect(uploadsService.isPrivateCloudinaryUrl(imgPrivateUrl)).toBe(true);
    expect(uploadsService.isPrivateCloudinaryUrl(legacyPublicUrl)).toBe(false);
  });

  test('signs private document URLs into short-lived gateway URLs preserving file extension and unwraps cleanly', () => {
    const signedPdf = uploadsService.signDocumentUrlForView(rawPrivateUrl, { expiresInSeconds: 600 });
    const signedImg = uploadsService.signDocumentUrlForView(imgPrivateUrl, { expiresInSeconds: 600 });

    expect(signedPdf).toContain('/api/uploads/private/permit_doc.pdf?token=');
    expect(signedImg).toContain('/api/uploads/private/selfie_card.jpg?token=');
    expect(/\.(jpg|jpeg|png|webp)(\?|#|$)/i.test(signedImg)).toBe(true);

    // Unwrapping recovers exact canonical private URL for clean DB storage
    expect(uploadsService.unwrapPrivateDocumentUrl(signedPdf)).toBe(rawPrivateUrl);
    expect(uploadsService.unwrapPrivateDocumentUrl(signedImg)).toBe(imgPrivateUrl);

    // Public URLs pass through untouched
    expect(uploadsService.signDocumentUrlForView(legacyPublicUrl)).toBe(legacyPublicUrl);
    expect(uploadsService.unwrapPrivateDocumentUrl(legacyPublicUrl)).toBe(legacyPublicUrl);
  });

  test('rejects expired or tampered private document tokens', () => {
    const validToken = uploadsService.createPrivateDocToken(rawPrivateUrl, 300);
    expect(uploadsService.verifyPrivateDocToken(validToken)?.u).toBe(rawPrivateUrl);

    // Tamper signature
    const tampered = `${validToken.slice(0, -4)}XXXX`;
    expect(uploadsService.verifyPrivateDocToken(tampered)).toBeNull();

    // Forge expired token manually via Date.now mock
    const realNow = Date.now;
    try {
      const baseMs = realNow();
      Date.now = () => baseMs - 1000 * 1000; // 1000s ago
      const oldToken = uploadsService.createPrivateDocToken(rawPrivateUrl, 60);
      Date.now = realNow;
      expect(uploadsService.verifyPrivateDocToken(oldToken)).toBeNull();
      // Unwrap still recovers our HMAC-verified canonical URL when user saves an open form
      expect(uploadsService.verifyPrivateDocToken(oldToken, { ignoreExpiration: true })?.u).toBe(rawPrivateUrl);
    } finally {
      Date.now = realNow;
    }
  });

  test('builds expiring signed Cloudinary private download URLs for raw and image assets', () => {
    const rawDl = uploadsService.buildCloudinaryPrivateDownloadUrl(rawPrivateUrl, 300);
    expect(rawDl).toContain(`https://api.cloudinary.com/v1_1/${cloud}/raw/download?`);
    expect(rawDl).toContain('type=private');
    expect(rawDl).toContain('expires_at=');
    expect(rawDl).toContain('signature=');

    const imgDl = uploadsService.buildCloudinaryPrivateDownloadUrl(imgPrivateUrl, 300);
    expect(imgDl).toContain(`https://api.cloudinary.com/v1_1/${cloud}/image/download?`);
    expect(imgDl).toContain('format=jpg');
  });

  test('enforces allowed_formats and private type on signature helpers', () => {
    const orgDocSig = uploadsService.createOrganizerDocumentSignature();
    expect(orgDocSig.fields.type).toBe('private');
    expect(orgDocSig.fields.allowed_formats).toBe('pdf,docx,jpg,jpeg,png,webp');

    const policySig = uploadsService.createPolicyDocumentSignature();
    expect(policySig.fields.allowed_formats).toBe('pdf,docx,txt');

    const annSig = uploadsService.createAnnouncementAttachmentSignature();
    expect(annSig.fields.allowed_formats).not.toContain('svg');
    expect(annSig.fields.allowed_formats).not.toContain('html');
  });
});

