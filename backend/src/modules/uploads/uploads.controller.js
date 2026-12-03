const ApiResponse = require('../../core/response/ApiResponse');
const uploadsService = require('./uploads.service');

class UploadsController {
  uploadEventImage = async (req, res, next) => {
    try {
      const data = await uploadsService.uploadVerifiedFile(req.file, 'event-image', {
        type: req.body?.type || 'banner',
      });
      res.status(200).json(ApiResponse.success(data, 'Tải ảnh sự kiện lên thành công'));
    } catch (err) {
      next(err);
    }
  };

  uploadAvatar = async (req, res, next) => {
    try {
      const data = await uploadsService.uploadVerifiedFile(req.file, 'avatar');
      res.status(200).json(ApiResponse.success(data, 'Tải ảnh đại diện lên thành công'));
    } catch (err) {
      next(err);
    }
  };

  uploadOrganizerAvatar = async (req, res, next) => {
    try {
      const data = await uploadsService.uploadVerifiedFile(req.file, 'organizer-avatar');
      res.status(200).json(ApiResponse.success(data, 'Tải ảnh tổ chức lên thành công'));
    } catch (err) {
      next(err);
    }
  };

  uploadOrganizerDocument = async (req, res, next) => {
    try {
      const imageOnly = req.body?.imageOnly === 'true' || req.body?.imageOnly === true;
      const data = await uploadsService.uploadVerifiedFile(req.file, 'organizer-document', {
        imageOnly,
      });
      res.status(200).json(ApiResponse.success(data, 'Tải tài liệu bảo mật lên thành công'));
    } catch (err) {
      next(err);
    }
  };

  uploadPolicyDocument = async (req, res, next) => {
    try {
      const data = await uploadsService.uploadVerifiedFile(req.file, 'policy-pdf');
      res.status(200).json(ApiResponse.success(data, 'Tải tài liệu chính sách lên thành công'));
    } catch (err) {
      next(err);
    }
  };

  uploadAnnouncementAttachment = async (req, res, next) => {
    try {
      const data = await uploadsService.uploadVerifiedFile(req.file, 'announcement-attachment');
      res.status(200).json(ApiResponse.success(data, 'Tải tệp đính kèm lên thành công'));
    } catch (err) {
      next(err);
    }
  };

  streamPrivateDocument = async (req, res, next) => {
    try {
      const token = String(req.query?.token || '');
      const filename = req.params?.filename || 'document';
      const { buffer, mimeType, filename: safeName } =
        await uploadsService.fetchPrivateDocumentByToken(token, filename);

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      );
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  };

  createEventImageSignature = async (req, res, next) => {
    try {
      const data = uploadsService.createEventImageSignature(req.body?.type);
      res.status(200).json(ApiResponse.success(data, 'Cloudinary upload signature created'));
    } catch (err) {
      next(err);
    }
  };

  createAvatarSignature = async (req, res, next) => {
    try {
      const data = uploadsService.createAvatarSignature();
      res.status(200).json(ApiResponse.success(data, 'Cloudinary upload signature for avatar created'));
    } catch (err) {
      next(err);
    }
  };

  createOrganizerAvatarSignature = async (req, res, next) => {
    try {
      const data = uploadsService.createOrganizerAvatarSignature();
      res.status(200).json(ApiResponse.success(data, 'Cloudinary upload signature for organizer avatar created'));
    } catch (err) {
      next(err);
    }
  };

  createOrganizerDocumentSignature = async (req, res, next) => {
    try {
      const data = uploadsService.createOrganizerDocumentSignature();
      res.status(200).json(ApiResponse.success(data, 'Cloudinary upload signature for organizer document created'));
    } catch (err) {
      next(err);
    }
  };

  createPolicyPdfSignature = async (req, res, next) => {
    try {
      const data = uploadsService.createPolicyDocumentSignature();
      res.status(200).json(ApiResponse.success(data, 'Cloudinary upload signature for policy document created'));
    } catch (err) {
      next(err);
    }
  };

  createAnnouncementAttachmentSignature = async (req, res, next) => {
    try {
      const data = uploadsService.createAnnouncementAttachmentSignature();
      res.status(200).json(ApiResponse.success(data, 'Cloudinary upload signature for announcement attachment created'));
    } catch (err) {
      next(err);
    }
  };
}

module.exports = new UploadsController();
