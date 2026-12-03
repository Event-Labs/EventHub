import { http } from '@/services/http.js'

const MB = 1024 * 1024

function assertMaxFileSize(file, maxMb, label) {
  if (file.size > maxMb * MB) {
    throw new Error(`Dung lượng ${label} không được vượt quá ${maxMb}MB`)
  }
}

async function postMultipartUpload(endpoint, formData, fallbackError) {
  try {
    const response = await http.post(endpoint, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    })
    return response.data.data
  } catch (err) {
    const msg = err?.response?.data?.message || err?.message || fallbackError
    throw new Error(msg)
  }
}

export async function uploadEventImage(file, type = 'banner') {
  if (!file) return null
  assertMaxFileSize(file, 10, 'ảnh sự kiện')

  const formData = new FormData()
  formData.append('type', type)
  formData.append('file', file)

  return postMultipartUpload('/uploads/event-image', formData, 'Không thể tải ảnh sự kiện lên hệ thống')
}

export async function uploadAvatar(file) {
  if (!file) return null
  assertMaxFileSize(file, 5, 'ảnh đại diện')

  const formData = new FormData()
  formData.append('file', file)

  return postMultipartUpload('/uploads/avatar', formData, 'Không thể tải ảnh đại diện lên hệ thống')
}

export async function uploadOrganizerAvatar(file) {
  if (!file) return null
  assertMaxFileSize(file, 5, 'ảnh đại diện Ban tổ chức')

  const formData = new FormData()
  formData.append('file', file)

  return postMultipartUpload('/uploads/organizer-avatar', formData, 'Không thể tải ảnh tổ chức lên hệ thống')
}

const ORGANIZER_DOCUMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]

const ORGANIZER_IMAGE_DOCUMENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
]

export async function uploadOrganizerDocument(file, options = {}) {
  if (!file) return null
  assertMaxFileSize(file, 10, 'tài liệu xác minh / giấy phép')

  const allowedTypes = options.imageOnly ? ORGANIZER_IMAGE_DOCUMENT_TYPES : ORGANIZER_DOCUMENT_TYPES
  if (!allowedTypes.includes(file.type)) {
    throw new Error(
      options.imageOnly
        ? 'Vui lòng chọn ảnh JPG, PNG hoặc WEBP'
        : 'Vui lòng chọn file PDF, DOCX hoặc ảnh JPG/PNG/WEBP',
    )
  }

  const formData = new FormData()
  if (options.imageOnly) {
    formData.append('imageOnly', 'true')
  }
  formData.append('file', file)

  return postMultipartUpload(
    '/uploads/organizer-document',
    formData,
    'Không thể tải tài liệu minh chứng lên hệ thống bảo mật',
  )
}

const POLICY_DOCUMENT_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
]

export async function uploadPolicyDocument(file) {
  if (!file) return null
  assertMaxFileSize(file, 15, 'tài liệu chính sách')

  if (!POLICY_DOCUMENT_TYPES.includes(file.type)) {
    throw new Error('Vui lòng chọn file PDF, DOCX hoặc TXT')
  }

  const formData = new FormData()
  formData.append('file', file)

  return postMultipartUpload('/uploads/policy-pdf', formData, 'Không thể tải tài liệu chính sách lên hệ thống')
}

export const uploadPolicyPdf = uploadPolicyDocument

export function uploadEventThumbnail(file) {
  return uploadEventImage(file, 'thumbnail')
}

export function uploadEventBanner(file) {
  return uploadEventImage(file, 'banner')
}

const ANNOUNCEMENT_ATTACHMENT_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'text/plain',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/zip',
  'application/x-zip-compressed',
]

export async function uploadAnnouncementAttachment(file) {
  if (!file) return null
  assertMaxFileSize(file, 25, 'tệp đính kèm')

  if (file.type && !ANNOUNCEMENT_ATTACHMENT_TYPES.includes(file.type)) {
    throw new Error('Định dạng tệp đính kèm không được hỗ trợ (chỉ chấp nhận PDF, Office, TXT, JPG/PNG/WEBP, ZIP)')
  }

  const formData = new FormData()
  formData.append('file', file)

  return postMultipartUpload('/uploads/announcement-attachment', formData, 'Không thể tải tệp đính kèm lên hệ thống')
}
