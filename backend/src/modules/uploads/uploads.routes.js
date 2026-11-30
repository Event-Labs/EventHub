const express = require('express');
const uploadsController = require('./uploads.controller');
const { protect, authorize } = require('../../middlewares/auth.middleware');

const router = express.Router();

router.post('/cloudinary/event-image/signature', protect, authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'), uploadsController.createEventImageSignature);
router.post('/cloudinary/avatar/signature', protect, uploadsController.createAvatarSignature);
router.post('/cloudinary/organizer-avatar/signature', protect, uploadsController.createOrganizerAvatarSignature);
router.post('/cloudinary/organizer-document/signature', protect, uploadsController.createOrganizerDocumentSignature);
router.post('/cloudinary/policy-pdf/signature', protect, authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'), uploadsController.createPolicyPdfSignature);
router.post('/cloudinary/announcement-attachment/signature', protect, authorize('ORGANIZER', 'ADMIN', 'SUPER_ADMIN'), uploadsController.createAnnouncementAttachmentSignature);

module.exports = router;
