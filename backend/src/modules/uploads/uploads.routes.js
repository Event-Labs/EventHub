const express = require('express');
const multer = require('multer');
const uploadsController = require('./uploads.controller');
const { protect, authorize } = require('../../middlewares/auth.middleware');

const router = express.Router();

const upload5Mb = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const upload10Mb = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const upload15Mb = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const upload25Mb = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

// Short-lived HMAC-signed private document gateway
router.get('/private/:filename', uploadsController.streamPrivateDocument);

// Server-validated (magic-bytes + size limit) upload endpoints
router.post(
  '/event-image',
  protect,
  authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'),
  upload10Mb.single('file'),
  uploadsController.uploadEventImage,
);
router.post('/avatar', protect, upload5Mb.single('file'), uploadsController.uploadAvatar);
router.post('/organizer-avatar', protect, upload5Mb.single('file'), uploadsController.uploadOrganizerAvatar);
router.post('/organizer-document', protect, upload10Mb.single('file'), uploadsController.uploadOrganizerDocument);
router.post(
  '/policy-pdf',
  protect,
  authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'),
  upload15Mb.single('file'),
  uploadsController.uploadPolicyDocument,
);
router.post(
  '/announcement-attachment',
  protect,
  authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'),
  upload25Mb.single('file'),
  uploadsController.uploadAnnouncementAttachment,
);

// Hardened Cloudinary signature endpoints (retained for mobile/legacy client compatibility)
router.post('/cloudinary/event-image/signature', protect, authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'), uploadsController.createEventImageSignature);
router.post('/cloudinary/avatar/signature', protect, uploadsController.createAvatarSignature);
router.post('/cloudinary/organizer-avatar/signature', protect, uploadsController.createOrganizerAvatarSignature);
router.post('/cloudinary/organizer-document/signature', protect, uploadsController.createOrganizerDocumentSignature);
router.post('/cloudinary/policy-pdf/signature', protect, authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'), uploadsController.createPolicyPdfSignature);
router.post('/cloudinary/announcement-attachment/signature', protect, authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'), uploadsController.createAnnouncementAttachmentSignature);

module.exports = router;
