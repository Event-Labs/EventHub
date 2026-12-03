const AppError = require('../errors/AppError');
const ErrorCodes = require('../errors/errorCodes');

const MB = 1024 * 1024;

const UPLOAD_POLICIES = {
  avatar: {
    maxBytes: 5 * MB,
    allowedKinds: ['jpg', 'png', 'webp'],
    label: 'Ảnh đại diện (JPG, PNG, WEBP tối đa 5MB)',
  },
  organizer_avatar: {
    maxBytes: 5 * MB,
    allowedKinds: ['jpg', 'png', 'webp'],
    label: 'Ảnh đại diện Ban tổ chức (JPG, PNG, WEBP tối đa 5MB)',
  },
  event_image: {
    maxBytes: 10 * MB,
    allowedKinds: ['jpg', 'png', 'webp'],
    label: 'Ảnh sự kiện (JPG, PNG, WEBP tối đa 10MB)',
  },
  cccd_image: {
    maxBytes: 10 * MB,
    allowedKinds: ['jpg', 'png', 'webp'],
    label: 'Ảnh thẻ CCCD (JPG, PNG, WEBP tối đa 10MB)',
  },
  seatmap_image: {
    maxBytes: 10 * MB,
    allowedKinds: ['jpg', 'png', 'webp'],
    label: 'Ảnh sơ đồ ghế (JPG, PNG, WEBP tối đa 10MB)',
  },
  organizer_document: {
    maxBytes: 10 * MB,
    allowedKinds: ['pdf', 'docx', 'jpg', 'png', 'webp'],
    label: 'Tài liệu xác minh / giấy phép (PDF, DOCX, JPG, PNG, WEBP tối đa 10MB)',
  },
  organizer_document_image: {
    maxBytes: 10 * MB,
    allowedKinds: ['jpg', 'png', 'webp'],
    label: 'Ảnh minh chứng (JPG, PNG, WEBP tối đa 10MB)',
  },
  ai_event_document: {
    maxBytes: 10 * MB,
    allowedKinds: ['pdf', 'docx', 'txt'],
    label: 'Tài liệu trích xuất sự kiện AI (PDF, DOCX, TXT tối đa 10MB)',
  },
  policy_document: {
    maxBytes: 15 * MB,
    allowedKinds: ['pdf', 'docx', 'txt'],
    label: 'Tài liệu chính sách (PDF, DOCX, TXT tối đa 15MB)',
  },
  announcement_attachment: {
    maxBytes: 25 * MB,
    allowedKinds: ['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'txt', 'jpg', 'png', 'webp', 'zip'],
    label: 'Tệp đính kèm thông báo (PDF, Office, TXT, JPG/PNG/WEBP, ZIP tối đa 25MB)',
  },
};

const KIND_TO_MIME = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  zip: 'application/zip',
  txt: 'text/plain',
};

const DANGEROUS_TEXT_SIGNATURE_RE =
  /^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<iframe[\s>]|<svg[\s>]|<\?xml[^>]*>[\s\S]{0,512}<svg[\s>])/i;

const DANGEROUS_EXTENSIONS = new Set([
  'svg', 'svgz', 'html', 'htm', 'xhtml', 'shtml',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'exe', 'dll', 'bat', 'cmd', 'ps1', 'vbs', 'msi', 'com', 'scr',
  'sh', 'bash', 'php', 'phtml', 'jsp', 'asp', 'aspx', 'py', 'rb', 'pl', 'jar', 'war',
]);

function getExtension(filename = '') {
  const clean = String(filename || '').trim().split(/[?#]/)[0];
  const idx = clean.lastIndexOf('.');
  if (idx === -1 || idx === clean.length - 1) return '';
  return clean.slice(idx + 1).toLowerCase();
}

function sanitizeOriginalFilename(filename = 'document') {
  const raw = String(filename || 'document')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .split(/[\\/]/)
    .pop()
    .trim();
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_');
  return safe.slice(0, 120) || 'document';
}

function isExecutableOrActiveMarkupBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 2) return false;

  // Windows PE (MZ), ELF (\x7FELF), Mach-O, Shebang (#!)
  if (buffer[0] === 0x4d && buffer[1] === 0x5a) return true;
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    return true;
  }
  if (buffer[0] === 0x23 && buffer[1] === 0x21) return true;

  const headUtf8 = buffer.subarray(0, Math.min(buffer.length, 2048)).toString('utf8');
  if (DANGEROUS_TEXT_SIGNATURE_RE.test(headUtf8)) {
    return true;
  }
  return false;
}

function classifyPkZipKind(buffer, extHint = '') {
  // Inspect ZIP entry names in buffer (local file headers & central directory)
  const asciiScan = buffer.toString('latin1');

  // Block archives smuggling active web/executable files inside Office/ZIP containers
  if (
    /(?:^|\/|\\)[^/\\]+\.(?:exe|dll|bat|cmd|ps1|vbs|scr|msi|hta|jar|js|jse|wsf)(?:\x00|PK|$)/i.test(
      asciiScan,
    )
  ) {
    return { blocked: true, reason: 'Tệp nén chứa tệp thực thi bị cấm.' };
  }

  const hasContentTypes = asciiScan.includes('[Content_Types].xml');
  if (hasContentTypes) {
    if (asciiScan.includes('word/')) return { kind: 'docx' };
    if (asciiScan.includes('xl/')) return { kind: 'xlsx' };
    if (asciiScan.includes('ppt/')) return { kind: 'pptx' };
  }

  if (extHint === 'docx' || extHint === 'xlsx' || extHint === 'pptx') {
    // Claimed to be OOXML document, but missing mandatory [Content_Types].xml + word/xl/ppt directory
    return { blocked: true, reason: 'Cấu trúc tệp Office (.docx/.xlsx/.pptx) không hợp lệ hoặc bị giả mạo.' };
  }

  return { kind: 'zip' };
}

function classifyOle2Kind(extHint = '') {
  if (extHint === 'xls') return 'xls';
  if (extHint === 'ppt') return 'ppt';
  return 'doc';
}

function isLikelySafePlainText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  const checkLen = Math.min(buffer.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    const byte = buffer[i];
    if (byte === 0x00) return false; // Binary NUL byte
  }
  const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8');
  if (DANGEROUS_TEXT_SIGNATURE_RE.test(head)) return false;
  return true;
}

/**
 * Inspects actual binary magic bytes of a file buffer.
 * Returns `{ valid: boolean, kind?: string, mimeType?: string, reason?: string }`
 */
function detectFileMagic(buffer, originalFilename = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, reason: 'Tệp tải lên rỗng hoặc không hợp lệ.' };
  }

  const ext = getExtension(originalFilename);
  if (ext && DANGEROUS_EXTENSIONS.has(ext)) {
    return { valid: false, reason: `Định dạng tệp .${ext} bị chặn vì lý do bảo mật.` };
  }

  if (isExecutableOrActiveMarkupBuffer(buffer)) {
    return {
      valid: false,
      reason: 'Phát hiện tệp thực thi hoặc mã HTML/SVG/Script không được phép tải lên.',
    };
  }

  // 1. JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, kind: 'jpg', mimeType: KIND_TO_MIME.jpg };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { valid: true, kind: 'png', mimeType: KIND_TO_MIME.png };
  }

  // 3. WEBP: "RIFF" (0..3) + "WEBP" (8..11)
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, kind: 'webp', mimeType: KIND_TO_MIME.webp };
  }

  // 4. PDF: "%PDF-" at offset 0
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    const firstKb = buffer.subarray(0, Math.min(buffer.length, 2048)).toString('latin1');
    if (/<script[\s>]|<svg[\s>]|onload\s*=|onerror\s*=/i.test(firstKb)) {
      return { valid: false, reason: 'Phát hiện tệp PDF chứa mã kịch bản nhúng không an toàn.' };
    }
    return { valid: true, kind: 'pdf', mimeType: KIND_TO_MIME.pdf };
  }

  // 5. PKZip / OOXML (DOCX, XLSX, PPTX, ZIP): 50 4B 03 04
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    const zipResult = classifyPkZipKind(buffer, ext);
    if (zipResult.blocked) {
      return { valid: false, reason: zipResult.reason };
    }
    return {
      valid: true,
      kind: zipResult.kind,
      mimeType: KIND_TO_MIME[zipResult.kind] || KIND_TO_MIME.zip,
    };
  }

  // 6. Legacy OLE2 Compound Document (.doc, .xls, .ppt): D0 CF 11 E0 A1 B1 1A E1
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  ) {
    const oleKind = classifyOle2Kind(ext);
    return { valid: true, kind: oleKind, mimeType: KIND_TO_MIME[oleKind] };
  }

  // 7. Safe UTF-8 Plain Text (.txt / .md / .json)
  if (isLikelySafePlainText(buffer)) {
    return { valid: true, kind: 'txt', mimeType: KIND_TO_MIME.txt };
  }

  return {
    valid: false,
    reason: 'Không nhận diện được chữ ký nhị phân (magic bytes) hợp lệ của tệp tải lên.',
  };
}

const COMPATIBLE_EXT_MAP = {
  jpg: new Set(['jpg', 'jpeg', 'jpe', 'jfif', '']),
  png: new Set(['png', '']),
  webp: new Set(['webp', '']),
  pdf: new Set(['pdf', '']),
  docx: new Set(['docx', '']),
  xlsx: new Set(['xlsx', '']),
  pptx: new Set(['pptx', '']),
  doc: new Set(['doc', '']),
  xls: new Set(['xls', '']),
  ppt: new Set(['ppt', '']),
  zip: new Set(['zip', '']),
  txt: new Set(['txt', 'md', 'json', 'csv', '']),
};

/**
 * Validates a Multer file (`{ buffer, originalname, mimetype, size }`) against a named policy.
 * Throws `AppError(400/413/415)` if invalid, or returns `{ kind, mimeType, safeFilename, size }`.
 */
function validateUploadedFile(file, policyName = 'organizer_document') {
  const policy = UPLOAD_POLICIES[policyName];
  if (!policy) {
    throw new AppError(`Cấu hình kiểm duyệt tệp "${policyName}" không tồn tại.`, 500, ErrorCodes.INTERNAL_SERVER_ERROR);
  }

  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new AppError('Vui lòng chọn tệp hợp lệ (tệp trống hoặc không tồn tại).', 400, ErrorCodes.INVALID_INPUT);
  }

  const byteLength = file.buffer.length;
  if (byteLength > policy.maxBytes) {
    const maxMb = Math.round((policy.maxBytes / MB) * 10) / 10;
    throw new AppError(
      `Dung lượng tệp vượt quá giới hạn cho phép (${maxMb}MB) đối với ${policy.label}.`,
      413,
      ErrorCodes.INVALID_INPUT,
    );
  }

  const originalName = file.originalname || 'document';
  const ext = getExtension(originalName);
  const detected = detectFileMagic(file.buffer, originalName);

  if (!detected.valid) {
    throw new AppError(detected.reason || `Tệp không hợp lệ. Yêu cầu: ${policy.label}.`, 415, ErrorCodes.INVALID_INPUT);
  }

  if (!policy.allowedKinds.includes(detected.kind)) {
    throw new AppError(
      `Định dạng tệp thực tế (.${detected.kind}) không được phép. Yêu cầu: ${policy.label}.`,
      415,
      ErrorCodes.INVALID_INPUT,
    );
  }

  // Prevent extension masquerading (e.g. a valid PNG renamed to .pdf or a TXT renamed to .jpg)
  const compatibleExts = COMPATIBLE_EXT_MAP[detected.kind];
  if (ext && compatibleExts && !compatibleExts.has(ext)) {
    throw new AppError(
      `Phần mở rộng tệp (.${ext}) không khớp với định dạng nội dung thực tế (.${detected.kind}).`,
      415,
      ErrorCodes.INVALID_INPUT,
    );
  }

  const baseSafe = sanitizeOriginalFilename(originalName).replace(/\.[^.]+$/, '') || 'file';
  const canonicalExt = detected.kind === 'jpg' && ext === 'jpeg' ? 'jpeg' : detected.kind;
  const safeFilename = `${baseSafe}.${canonicalExt}`;

  return {
    kind: detected.kind,
    mimeType: detected.mimeType,
    safeFilename,
    size: byteLength,
    isImage: ['jpg', 'png', 'webp'].includes(detected.kind),
  };
}

module.exports = {
  UPLOAD_POLICIES,
  KIND_TO_MIME,
  detectFileMagic,
  validateUploadedFile,
  sanitizeOriginalFilename,
  getExtension,
};

