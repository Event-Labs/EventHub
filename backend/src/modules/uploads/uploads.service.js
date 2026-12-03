const crypto = require('crypto');
const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const {
  validateUploadedFile,
  detectFileMagic,
  sanitizeOriginalFilename,
} = require('../../core/security/fileValidator');
const { safeFetchExternal } = require('../../core/security/htmlSanitizer');

const EVENT_IMAGE_FOLDERS = {
  thumbnail: 'eventhub/events/thumbnails',
  banner: 'eventhub/events/banners',
};

const UPLOAD_TARGET_CONFIG = {
  'event-image': {
    policy: 'event_image',
    isPrivate: false,
    getFolder: (opts = {}) => EVENT_IMAGE_FOLDERS[opts.type] || EVENT_IMAGE_FOLDERS.banner,
  },
  avatar: {
    policy: 'avatar',
    isPrivate: false,
    getFolder: () => 'eventhub/users/avatar',
  },
  'organizer-avatar': {
    policy: 'organizer_avatar',
    isPrivate: false,
    getFolder: () => 'eventhub/organizers/avatar',
  },
  'organizer-document': {
    policy: (opts = {}) => (opts.imageOnly ? 'organizer_document_image' : 'organizer_document'),
    isPrivate: true,
    getFolder: () => 'eventhub/organizers/documents',
  },
  'policy-pdf': {
    policy: 'policy_document',
    isPrivate: false,
    getFolder: () => 'eventhub/platform-policies',
  },
  'announcement-attachment': {
    policy: 'announcement_attachment',
    isPrivate: false,
    getFolder: () => 'eventhub/announcements/attachments',
  },
};

function requireCloudinaryConfig() {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;

  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    throw new AppError('Cloudinary is not configured', 500, ErrorCodes.INTERNAL_SERVER_ERROR);
  }

  return { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET };
}

function signUploadParams(params, apiSecret) {
  const payload = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');

  return crypto.createHash('sha1').update(`${payload}${apiSecret}`).digest('hex');
}

function getPrivateTokenKey() {
  const baseSecret =
    process.env.JWT_ACCESS_SECRET ||
    process.env.CLOUDINARY_API_SECRET ||
    (process.env.NODE_ENV === 'test' ? 'eventhub-test-private-doc-secret-32b' : null);

  if (!baseSecret) {
    throw new AppError('Document signing secret is not configured', 500, ErrorCodes.INTERNAL_SERVER_ERROR);
  }

  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(baseSecret, 'utf8'),
      Buffer.alloc(0),
      Buffer.from('eventhub:private-doc-token:v1', 'utf8'),
      32,
    ),
  );
}

function getBackendAppBaseUrl() {
  const raw = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
  return String(raw).trim().replace(/\/+$/, '');
}

const PRIVATE_CLOUDINARY_URL_RE =
  /^https:\/\/res\.cloudinary\.com\/([a-zA-Z0-9_-]+)\/(image|raw|video)\/(private|authenticated)\/(?:s--[^/]+--\/)?v(\d+)\/(.+)$/;

function parsePrivateCloudinaryUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const clean = rawUrl.trim().split(/[?#]/)[0];
  const match = PRIVATE_CLOUDINARY_URL_RE.exec(clean);
  if (!match) return null;

  const [, cloudName, resourceType, deliveryType, version, restPath] = match;
  const decodedPath = decodeURIComponent(restPath);
  const filename = sanitizeOriginalFilename(decodedPath.split('/').pop() || 'document');

  let publicId = decodedPath;
  let format = '';

  if (resourceType !== 'raw') {
    const dotIdx = decodedPath.lastIndexOf('.');
    if (dotIdx > decodedPath.lastIndexOf('/')) {
      publicId = decodedPath.slice(0, dotIdx);
      format = decodedPath.slice(dotIdx + 1).toLowerCase();
    }
  }

  return {
    cloudName,
    resourceType,
    deliveryType,
    version,
    publicId,
    format,
    filename,
    canonicalUrl: clean,
  };
}

function isPrivateCloudinaryUrl(rawUrl) {
  return Boolean(parsePrivateCloudinaryUrl(rawUrl));
}

function createPrivateDocToken(canonicalUrl, expiresInSeconds = 900) {
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Number(expiresInSeconds) || 900);
  const payloadB64 = Buffer.from(JSON.stringify({ u: canonicalUrl, exp }), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getPrivateTokenKey())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifyPrivateDocToken(token, { ignoreExpiration = false } = {}) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getPrivateTokenKey())
    .update(payloadB64)
    .digest();

  let providedSig;
  try {
    providedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }

  if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || typeof payload.u !== 'string' || !isPrivateCloudinaryUrl(payload.u)) {
      return null;
    }
    if (!ignoreExpiration) {
      const nowSec = Math.floor(Date.now() / 1000);
      if (!Number.isFinite(payload.exp) || payload.exp < nowSec) {
        return null;
      }
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Extracts the clean canonical `https://res.cloudinary.com/.../private/...` URL
 * if the input is a signed `/api/uploads/private/...?token=...` wrapper URL.
 * Leaves legacy/public URLs untouched.
 */
function unwrapPrivateDocumentUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const trimmed = rawUrl.trim();
  if (!trimmed.includes('/api/uploads/private/')) return trimmed;

  try {
    const parsed = new URL(trimmed, 'http://localhost');
    const token = parsed.searchParams.get('token');
    if (!token) return trimmed;
    const verified = verifyPrivateDocToken(token, { ignoreExpiration: true });
    return verified ? verified.u : trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Generates a short-lived signed Backend streaming URL for private Cloudinary documents.
 * Leaves public `/upload/` URLs untouched for backward compatibility.
 */
function signDocumentUrlForView(rawUrl, { expiresInSeconds = 900 } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const unwrapped = unwrapPrivateDocumentUrl(rawUrl);
  const parsedPrivate = parsePrivateCloudinaryUrl(unwrapped);
  if (!parsedPrivate) {
    return unwrapped;
  }

  const token = createPrivateDocToken(parsedPrivate.canonicalUrl, expiresInSeconds);
  const baseUrl = getBackendAppBaseUrl();
  return `${baseUrl}/api/uploads/private/${encodeURIComponent(parsedPrivate.filename)}?token=${encodeURIComponent(token)}`;
}

/**
 * Builds Cloudinary's official short-lived `/v1_1/<cloud>/<resource_type>/download` URL
 * for server-to-server fetching of `private` / `authenticated` assets.
 */
function buildCloudinaryPrivateDownloadUrl(rawUrl, expiresInSeconds = 300) {
  const unwrapped = unwrapPrivateDocumentUrl(rawUrl);
  const parsed = parsePrivateCloudinaryUrl(unwrapped);
  if (!parsed) return rawUrl;

  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = requireCloudinaryConfig();
  if (parsed.cloudName !== CLOUDINARY_CLOUD_NAME) {
    throw new AppError('Unauthorized storage bucket host', 403, ErrorCodes.AUTH_FORBIDDEN);
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const expiresAt = timestamp + Math.max(60, Number(expiresInSeconds) || 300);
  const paramsToSign = {
    expires_at: expiresAt,
    public_id: parsed.publicId,
    timestamp,
    type: parsed.deliveryType,
    ...(parsed.format ? { format: parsed.format } : {}),
  };
  const signature = signUploadParams(paramsToSign, CLOUDINARY_API_SECRET);

  const query = new URLSearchParams();
  Object.entries(paramsToSign).forEach(([k, v]) => {
    if (v !== '' && v !== undefined && v !== null) {
      query.set(k, String(v));
    }
  });
  query.set('api_key', CLOUDINARY_API_KEY);
  query.set('signature', signature);

  return `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${parsed.resourceType}/download?${query.toString()}`;
}

/**
 * Resolves either a signed Backend wrapper URL or a canonical private Cloudinary URL
 * into a directly fetchable external URL for Backend services (Admin preview, OCR, AI review).
 */
function resolveFetchableDocumentUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const unwrapped = unwrapPrivateDocumentUrl(rawUrl);
  if (isPrivateCloudinaryUrl(unwrapped)) {
    return buildCloudinaryPrivateDownloadUrl(unwrapped, 300);
  }
  return unwrapped;
}

class UploadsService {
  async uploadVerifiedFile(file, target, options = {}) {
    const config = UPLOAD_TARGET_CONFIG[target];
    if (!config) {
      throw new AppError('Loại tải lên không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }

    const policyName = typeof config.policy === 'function' ? config.policy(options) : config.policy;
    const validated = validateUploadedFile(file, policyName);
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = requireCloudinaryConfig();

    const resourceType = validated.isImage ? 'image' : 'raw';
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = config.getFolder(options);
    const uploadParams = {
      folder,
      timestamp,
      ...(config.isPrivate ? { type: 'private' } : {}),
    };
    const signature = signUploadParams(uploadParams, CLOUDINARY_API_SECRET);

    const formData = new FormData();
    Object.entries(uploadParams).forEach(([k, v]) => formData.append(k, String(v)));
    formData.append('api_key', CLOUDINARY_API_KEY);
    formData.append('signature', signature);
    formData.append('file', new Blob([file.buffer], { type: validated.mimeType }), validated.safeFilename);

    const endpoint = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${resourceType}/upload`;
    const response = await fetch(endpoint, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new AppError(
        errBody?.error?.message || 'Không thể tải tệp lên hệ thống lưu trữ đám mây.',
        502,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }

    const data = await response.json();

    if (config.isPrivate) {
      const extSuffix =
        resourceType === 'raw'
          ? ''
          : `.${data.format || validated.kind}`;
      const canonicalUrl = `https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/${resourceType}/private/v${data.version}/${data.public_id}${extSuffix}`;
      const viewUrl = signDocumentUrlForView(canonicalUrl, { expiresInSeconds: 3600 });

      return {
        public_id: data.public_id,
        url: viewUrl,
        secure_url: viewUrl,
        canonical_url: canonicalUrl,
        file_name: validated.safeFilename,
        filename: validated.safeFilename,
        file_size: validated.size,
        size: validated.size,
        mime_type: validated.mimeType,
        contentType: validated.mimeType,
        format: data.format || validated.kind,
        width: data.width,
        height: data.height,
        is_private: true,
      };
    }

    return {
      public_id: data.public_id,
      type: options.type,
      url: data.secure_url,
      secure_url: data.secure_url,
      path: data.secure_url,
      file_name: validated.safeFilename,
      filename: validated.safeFilename,
      file_size: validated.size,
      size: validated.size,
      mime_type: validated.mimeType,
      contentType: validated.mimeType,
      format: data.format || validated.kind,
      width: data.width,
      height: data.height,
      is_private: false,
    };
  }

  async fetchPrivateDocumentByToken(token, requestedFilename = 'document') {
    const payload = verifyPrivateDocToken(token);
    if (!payload) {
      throw new AppError(
        'Liên kết tài liệu bảo mật không hợp lệ hoặc đã hết hạn.',
        403,
        ErrorCodes.AUTH_FORBIDDEN,
      );
    }

    const downloadUrl = buildCloudinaryPrivateDownloadUrl(payload.u, 120);
    const { response, buffer } = await safeFetchExternal(
      downloadUrl,
      { headers: { 'User-Agent': 'EventHub-SecureDocumentGateway/1.0' } },
      { maxBytes: 15 * 1024 * 1024, maxRedirects: 3 },
    );

    if (!response.ok || !buffer) {
      throw new AppError('Không thể truy xuất tài liệu từ kho lưu trữ bảo mật.', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const safeName = sanitizeOriginalFilename(requestedFilename);
    const detected = detectFileMagic(buffer, safeName);
    if (!detected.valid) {
      throw new AppError('Định dạng tài liệu lưu trữ không hợp lệ.', 415, ErrorCodes.INVALID_INPUT);
    }

    return {
      buffer,
      mimeType: detected.mimeType,
      filename: safeName,
    };
  }

  createEventImageSignature(type = 'banner') {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
      requireCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = EVENT_IMAGE_FOLDERS[type] || EVENT_IMAGE_FOLDERS.banner;
    const params = {
      allowed_formats: 'jpg,jpeg,png,webp',
      folder,
      timestamp,
    };

    return {
      cloud_name: CLOUDINARY_CLOUD_NAME,
      upload_url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
      fields: {
        ...params,
        api_key: CLOUDINARY_API_KEY,
        signature: signUploadParams(params, CLOUDINARY_API_SECRET),
      },
    };
  }

  createAvatarSignature() {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
      requireCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'eventhub/users/avatar';
    const params = {
      allowed_formats: 'jpg,jpeg,png,webp',
      folder,
      timestamp,
    };

    return {
      cloud_name: CLOUDINARY_CLOUD_NAME,
      upload_url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
      fields: {
        ...params,
        api_key: CLOUDINARY_API_KEY,
        signature: signUploadParams(params, CLOUDINARY_API_SECRET),
      },
    };
  }

  createOrganizerAvatarSignature() {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
      requireCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'eventhub/organizers/avatar';
    const params = {
      allowed_formats: 'jpg,jpeg,png,webp',
      folder,
      timestamp,
    };

    return {
      cloud_name: CLOUDINARY_CLOUD_NAME,
      upload_url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
      fields: {
        ...params,
        api_key: CLOUDINARY_API_KEY,
        signature: signUploadParams(params, CLOUDINARY_API_SECRET),
      },
    };
  }

  createOrganizerDocumentSignature() {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
      requireCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'eventhub/organizers/documents';
    const params = {
      allowed_formats: 'pdf,docx,jpg,jpeg,png,webp',
      folder,
      timestamp,
      type: 'private',
    };

    return {
      cloud_name: CLOUDINARY_CLOUD_NAME,
      upload_url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/auto/upload`,
      fields: {
        ...params,
        api_key: CLOUDINARY_API_KEY,
        signature: signUploadParams(params, CLOUDINARY_API_SECRET),
      },
    };
  }

  createPolicyDocumentSignature() {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
      requireCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'eventhub/platform-policies';
    const params = {
      allowed_formats: 'pdf,docx,txt',
      folder,
      timestamp,
    };

    return {
      cloud_name: CLOUDINARY_CLOUD_NAME,
      upload_url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/raw/upload`,
      fields: {
        ...params,
        api_key: CLOUDINARY_API_KEY,
        signature: signUploadParams(params, CLOUDINARY_API_SECRET),
      },
    };
  }

  createPolicyPdfSignature() {
    return this.createPolicyDocumentSignature();
  }

  createAnnouncementAttachmentSignature() {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
      requireCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'eventhub/announcements/attachments';
    const params = {
      allowed_formats: 'pdf,docx,doc,xlsx,xls,pptx,ppt,txt,jpg,jpeg,png,webp,zip',
      folder,
      timestamp,
    };

    return {
      cloud_name: CLOUDINARY_CLOUD_NAME,
      upload_url: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/auto/upload`,
      fields: {
        ...params,
        api_key: CLOUDINARY_API_KEY,
        signature: signUploadParams(params, CLOUDINARY_API_SECRET),
      },
    };
  }
}

const uploadsServiceInstance = new UploadsService();

module.exports = Object.assign(uploadsServiceInstance, {
  isPrivateCloudinaryUrl,
  parsePrivateCloudinaryUrl,
  createPrivateDocToken,
  verifyPrivateDocToken,
  unwrapPrivateDocumentUrl,
  signDocumentUrlForView,
  buildCloudinaryPrivateDownloadUrl,
  resolveFetchableDocumentUrl,
});
