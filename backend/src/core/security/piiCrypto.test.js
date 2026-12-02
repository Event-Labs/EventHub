const fieldCrypto = require('./fieldCrypto');
const {
  encryptRefundBankAccount,
  decryptRefundBankAccount,
  encryptIdentityNumber,
  decryptIdentityNumber,
  sanitizeAndEncryptKycOcrData,
  decryptKycOcrData,
} = require('./piiCrypto');

describe('piiCrypto', () => {
  describe('refund bank account encryption', () => {
    test('encrypts plaintext account number and decrypts using matching organizer key', () => {
      const orgId = 'org-uuid-123';
      const plain = '19036789123456';
      const encrypted = encryptRefundBankAccount(plain, orgId);

      expect(encrypted).not.toBe(plain);
      expect(fieldCrypto.isEncrypted(encrypted)).toBe(true);
      expect(decryptRefundBankAccount(encrypted, ['wrong-org', orgId])).toBe(plain);
    });

    test('preserves backward compatibility with legacy plaintext account numbers', () => {
      expect(decryptRefundBankAccount('0123456789', ['org-1'])).toBe('0123456789');
      expect(decryptRefundBankAccount(null, ['org-1'])).toBeNull();
    });

    test('does not double-encrypt an already encrypted value', () => {
      const enc = encryptRefundBankAccount('970422112233', 'org-1');
      expect(encryptRefundBankAccount(enc, 'org-1')).toBe(enc);
    });
  });

  describe('identity number and KYC OCR PII encryption', () => {
    test('encrypts and decrypts 12-digit CCCD bound to userId', () => {
      const userId = 'user-uuid-456';
      const cccd = '079203001234';
      const encrypted = encryptIdentityNumber(cccd, userId);

      expect(encrypted.startsWith('enc.')).toBe(true);
      expect(decryptIdentityNumber(encrypted, [userId])).toBe(cccd);
      expect(decryptIdentityNumber(cccd, [userId])).toBe(cccd);
    });

    test('strips raw OCR/QR dumps and encrypts sensitive PII inside kyc_ocr_data while keeping verification metadata', () => {
      const userId = 'user-uuid-789';
      const rawKyc = {
        id_number: '001099012345',
        old_id_number: '012345678',
        full_name: 'NGUYEN VAN A',
        dob: '01/01/1999',
        gender: 'Nam',
        province: 'Hà Nội',
        address: 'Số 1 Đại Cồ Việt, Hai Bà Trưng, Hà Nội',
        scan_method: 'AI_OCR_AND_QR',
        overall_confidence: 0.98,
        social_link: 'https://facebook.com/eventhub',
        raw_qr_data: '001099012345|012345678|Nguyen Van A|01011999|Nam|Ha Noi|01012022',
        raw_ocr_text: 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM...',
      };

      const stored = sanitizeAndEncryptKycOcrData(rawKyc, userId);

      expect(stored.raw_qr_data).toBeUndefined();
      expect(stored.raw_ocr_text).toBeUndefined();
      expect(fieldCrypto.isEncrypted(stored.id_number)).toBe(true);
      expect(fieldCrypto.isEncrypted(stored.old_id_number)).toBe(true);
      expect(fieldCrypto.isEncrypted(stored.address)).toBe(true);
      expect(stored.dob).toBe('01/01/1999');
      expect(stored.scan_method).toBe('AI_OCR_AND_QR');
      expect(stored.overall_confidence).toBe(0.98);

      const decrypted = decryptKycOcrData(stored, [userId]);
      expect(decrypted.id_number).toBe('001099012345');
      expect(decrypted.old_id_number).toBe('012345678');
      expect(decrypted.address).toBe('Số 1 Đại Cồ Việt, Hai Bà Trưng, Hà Nội');
      expect(decrypted.raw_qr_data).toBeUndefined();
    });
  });
});

