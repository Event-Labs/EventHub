'use strict';
const db = require('../../infrastructure/database/db.client');
const logger = require('../../core/logger');
const fieldCrypto = require('../../core/security/fieldCrypto');
const emailService = require('../../infrastructure/email/email.service');
const notificationsService = require('../notifications/notifications.service');

let warnedMissingOutboxTable = false;

const AuditActions = {
  PAYMENT_CHANNEL_CREATED: 'PAYMENT_CHANNEL_CREATED',
  PAYMENT_CHANNEL_UPDATED: 'PAYMENT_CHANNEL_UPDATED',
  PAYMENT_CHANNEL_VERIFIED: 'PAYMENT_CHANNEL_VERIFIED',
  PAYMENT_CHANNEL_DISABLED: 'PAYMENT_CHANNEL_DISABLED',
  PAYMENT_CHANNEL_FROZEN: 'PAYMENT_CHANNEL_FROZEN',
  PAYMENT_CHANNEL_UNFROZEN: 'PAYMENT_CHANNEL_UNFROZEN',
  PAYOUT_CHANNEL_CREATED: 'PAYOUT_CHANNEL_CREATED',
  PAYOUT_CHANNEL_UPDATED: 'PAYOUT_CHANNEL_UPDATED',
  PAYOUT_CHANNEL_VERIFIED: 'PAYOUT_CHANNEL_VERIFIED',
  BANK_ACCOUNT_UPDATED: 'BANK_ACCOUNT_UPDATED',
  PAYMENT_CREDENTIALS_ROTATED: 'PAYMENT_CREDENTIALS_ROTATED',
  REFUND_APPROVED: 'REFUND_APPROVED',
  REFUND_REJECTED: 'REFUND_REJECTED',
  REFUND_SUBMITTED: 'REFUND_SUBMITTED',
  REFUND_RECONCILED: 'REFUND_RECONCILED',
  REFUND_COMPLETED: 'REFUND_COMPLETED',
  REFUND_FAILED: 'REFUND_FAILED',
};

function sanitizeState(state) {
  if (!state || typeof state !== 'object') return state ?? null;
  const redacted = logger.redactValue(state);
  if (redacted && typeof redacted === 'object') {
    for (const key of Object.keys(redacted)) {
      if (
        key.includes('api_key') ||
        key.includes('checksum_key') ||
        key.includes('secret') ||
        key.includes('token') ||
        key === 'otp'
      ) {
        redacted[key] = '[REDACTED]';
      }
    }
  }
  return redacted;
}

class PaymentAuditService {
  async record({
    actorId = null,
    actorRole = null,
    organizerId = null,
    action,
    paymentChannelId = null,
    channelType = null,
    refundId = null,
    ipAddress = null,
    userAgent = null,
    requestId = null,
    outcome = 'SUCCESS',
    failureReason = null,
    beforeState = null,
    afterState = null,
    maskedChanges = null,
    configVersion = null,
    client = db,
  }) {
    const useSavepoint = client && client !== db;
    try {
      if (useSavepoint) {
        await client.query('SAVEPOINT sp_payment_audit');
      }
      const details = {
        category: 'PAYMENT_AUDIT',
        actor_role: actorRole,
        organizer_id: organizerId,
        payment_channel_id: paymentChannelId,
        channel_type: channelType,
        refund_id: refundId,
        request_id: requestId ? String(requestId).slice(0, 120) : null,
        outcome: outcome === 'FAILURE' ? 'FAILURE' : 'SUCCESS',
        failure_reason: failureReason ? logger.redactString(String(failureReason)).slice(0, 1000) : null,
        before_state: sanitizeState(beforeState),
        after_state: sanitizeState(afterState),
        masked_changes: sanitizeState(maskedChanges),
        config_version: configVersion ?? null,
      };
      await client.query(
        `INSERT INTO security_activity_logs (
          user_id, action, ip_address, user_agent, details
        ) VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [
          actorId || null,
          action,
          ipAddress ? String(ipAddress).slice(0, 100) : null,
          userAgent ? String(userAgent).slice(0, 500) : null,
          JSON.stringify(details),
        ]
      );
      if (useSavepoint) {
        await client.query('RELEASE SAVEPOINT sp_payment_audit');
      }
    } catch (err) {
      if (useSavepoint) {
        await client.query('ROLLBACK TO SAVEPOINT sp_payment_audit').catch(() => {});
      }
      logger.error('[PaymentAuditService] Failed to insert security_activity_logs:', err.message);
    }
  }

  /**
   * Enqueue security alert into notification_outbox and attempt immediate post-commit delivery.
   * NEVER throws or rolls back committed payment configuration if email delivery fails.
   */
  async dispatchSecurityAlert({
    dedupeKey,
    recipientUserId,
    recipientEmail,
    changeTypeLabel,
    bankName = null,
    bankAccountMasked = null,
    ipAddress = null,
    userAgent = null,
    changedAt = new Date().toISOString(),
  }) {
    if (!recipientEmail && !recipientUserId) return;

    const subject = `[EventHub Security] Cảnh báo thay đổi ${changeTypeLabel}`;
    const safeMaskedAcc = bankAccountMasked && !fieldCrypto.isEncrypted(bankAccountMasked)
      ? bankAccountMasked
      : '****';

    const messageText = [
      `Cảnh báo bảo mật từ EventHub:`,
      `Loại thay đổi: ${changeTypeLabel}`,
      `Thời gian: ${changedAt}`,
      ipAddress ? `Địa chỉ IP yêu cầu: ${ipAddress}` : null,
      userAgent ? `Thiết bị / Trình duyệt: ${String(userAgent).slice(0, 160)}` : null,
      bankName ? `Ngân hàng khai báo: ${bankName} (${safeMaskedAcc})` : null,
      `Nếu bạn KHÔNG thực hiện thay đổi này, vui lòng đổi mật khẩu ngay lập tức và liên hệ quản trị viên EventHub để khóa kênh thanh toán.`,
    ].filter(Boolean).join('\n');

    const html = `
      <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111827">
        <h2 style="color:#b45309">Cảnh báo thay đổi cấu hình thanh toán EventHub</h2>
        <p>Hệ thống vừa ghi nhận một thay đổi nhạy cảm trên tài khoản Nhà tổ chức của bạn:</p>
        <ul>
          <li><strong>Loại thay đổi:</strong> ${changeTypeLabel}</li>
          <li><strong>Thời gian:</strong> ${changedAt}</li>
          ${ipAddress ? `<li><strong>Địa chỉ IP:</strong> ${ipAddress}</li>` : ''}
          ${userAgent ? `<li><strong>Thiết bị:</strong> ${String(userAgent).slice(0, 160)}</li>` : ''}
          ${bankName ? `<li><strong>Thông tin ngân hàng:</strong> ${bankName} (${safeMaskedAcc})</li>` : ''}
        </ul>
        <p style="color:#b91c1c;font-weight:600">
          Nếu bạn KHÔNG thực hiện thao tác này, hãy đổi mật khẩu ngay lập tức và liên hệ đội ngũ hỗ trợ EventHub để kiểm tra bảo mật.
        </p>
      </div>
    `;

    const title = `Cảnh báo bảo mật: ${changeTypeLabel}`;
    const content = `Đã cập nhật ${changeTypeLabel} lúc ${changedAt}${bankName ? ` (${bankName} ${safeMaskedAcc})` : ''}. Nếu không phải bạn, hãy liên hệ hỗ trợ ngay.`;
    const safeDedupe = dedupeKey || `sec-alert:${recipientUserId || recipientEmail}:${Date.now()}`;
    const nowIso = new Date().toISOString();

    const metadata = {
      alert_kind: 'SECURITY_ALERT',
      changeType: changeTypeLabel,
      changedAt,
      bankName,
      bankAccountMasked: safeMaskedAcc,
      ...(recipientEmail
        ? {
            email_delivery: {
              dedupe_key: safeDedupe,
              recipient_email: recipientEmail,
              subject,
              messageText,
              html,
              status: 'PENDING',
              attempts: 0,
              max_attempts: 5,
              next_retry_at: nowIso,
              last_error: null,
              sent_at: null,
            },
          }
        : {}),
    };

    // 1. Persist in-app notification + email delivery state inside existing `notifications` table
    let notificationId = null;
    if (recipientUserId) {
      try {
        const { rows } = await db.query(
          `INSERT INTO notifications (user_id, title, content, type, target_role, metadata)
           VALUES ($1, $2, $3, 'SYSTEM', 'ORGANIZER', $4::jsonb)
           ON CONFLICT ((metadata->'email_delivery'->>'dedupe_key'))
             WHERE type = 'SYSTEM'
               AND (metadata->>'alert_kind') = 'SECURITY_ALERT'
               AND (metadata->'email_delivery'->>'dedupe_key') IS NOT NULL
           DO NOTHING
           RETURNING id`,
          [recipientUserId, title, content, JSON.stringify(metadata)]
        );
        notificationId = rows[0]?.id || null;
      } catch (err) {
        if (err?.code === '42P10') {
          try {
            const existing = await db.query(
              `SELECT id FROM notifications
               WHERE type = 'SYSTEM'
                 AND metadata->>'alert_kind' = 'SECURITY_ALERT'
                 AND metadata->'email_delivery'->>'dedupe_key' = $1
               LIMIT 1`,
              [safeDedupe]
            );
            if (!existing.rows[0]) {
              const { rows } = await db.query(
                `INSERT INTO notifications (user_id, title, content, type, target_role, metadata)
                 VALUES ($1, $2, $3, 'SYSTEM', 'ORGANIZER', $4::jsonb)
                 RETURNING id`,
                [recipientUserId, title, content, JSON.stringify(metadata)]
              );
              notificationId = rows[0]?.id || null;
            }
          } catch (fallbackErr) {
            logger.warn('[PaymentAuditService] Failed to insert security notification (fallback):', fallbackErr.message);
          }
        } else {
          logger.warn('[PaymentAuditService] Failed to insert security notification:', err.message);
        }
      }
    }

    if (!recipientEmail) return;

    // 2. Immediate email attempt (non-blocking for caller)
    try {
      await emailService.sendEmail({
        email: recipientEmail,
        subject,
        message: messageText,
        html,
      });
      if (notificationId) {
        const sentAtIso = new Date().toISOString();
        await db.query(
          `UPDATE notifications
           SET metadata = jsonb_set(
             jsonb_set(metadata, '{email_delivery,status}', '"SENT"'::jsonb),
             '{email_delivery,sent_at}', to_jsonb($2::text)
           )
           WHERE id = $1`,
          [notificationId, sentAtIso]
        ).catch(() => {});
      }
    } catch (err) {
      logger.warn('[PaymentAuditService] Immediate security email failed (queued in notifications metadata for retry):', err.message);
      if (notificationId) {
        const nextRetryIso = new Date(Date.now() + 2 * 60 * 1000).toISOString();
        await db.query(
          `UPDATE notifications
           SET metadata = jsonb_set(
             jsonb_set(
               jsonb_set(metadata, '{email_delivery,attempts}', to_jsonb(COALESCE((metadata->'email_delivery'->>'attempts')::int, 0) + 1)),
               '{email_delivery,next_retry_at}', to_jsonb($2::text)
             ),
             '{email_delivery,last_error}', to_jsonb($3::text)
           )
           WHERE id = $1`,
          [notificationId, nextRetryIso, String(err.message || 'SMTP error').slice(0, 500)]
        ).catch(() => {});
      }
    }
  }

  async processNotificationOutboxBatch(limit = 20) {
    let rows = [];
    try {
      const res = await db.query(
        `SELECT id, metadata
         FROM notifications
         WHERE type = 'SYSTEM'
           AND metadata->>'alert_kind' = 'SECURITY_ALERT'
           AND metadata->'email_delivery'->>'status' = 'PENDING'
           AND COALESCE((metadata->'email_delivery'->>'next_retry_at')::timestamptz, created_at) <= NOW()
         ORDER BY COALESCE((metadata->'email_delivery'->>'next_retry_at')::timestamptz, created_at) ASC
         LIMIT $1`,
        [limit]
      );
      rows = res.rows;
    } catch (err) {
      if (err?.code === '42P01' || err?.code === '42703') {
        if (!warnedMissingOutboxTable) {
          warnedMissingOutboxTable = true;
          logger.warn(
            '[PaymentAuditService] Notifications security email index/column not ready yet. Please run: npm run migrate:payment-refund-hardening'
          );
        }
        return { processed: 0, sent: 0, skippedMissingTable: true };
      }
      throw err;
    }
    let sent = 0;
    for (const item of rows) {
      const delivery = item.metadata?.email_delivery || {};
      if (!delivery.recipient_email) continue;
      try {
        await emailService.sendEmail({
          email: delivery.recipient_email,
          subject: delivery.subject || '[EventHub Security] Cảnh báo bảo mật',
          message: delivery.messageText || delivery.subject || 'Cảnh báo bảo mật EventHub',
          html: delivery.html || undefined,
        });
        const sentAtIso = new Date().toISOString();
        await db.query(
          `UPDATE notifications
           SET metadata = jsonb_set(
             jsonb_set(metadata, '{email_delivery,status}', '"SENT"'::jsonb),
             '{email_delivery,sent_at}', to_jsonb($2::text)
           )
           WHERE id = $1`,
          [item.id, sentAtIso]
        );
        sent++;
      } catch (err) {
        const nextAttempts = Number(delivery.attempts || 0) + 1;
        const maxAttempts = Number(delivery.max_attempts || 5);
        const isDead = nextAttempts >= maxAttempts;
        const backoffMinutes = Math.min(60, Math.pow(2, nextAttempts));
        const nextRetryIso = new Date(Date.now() + backoffMinutes * 60 * 1000).toISOString();
        await db.query(
          `UPDATE notifications
           SET metadata = jsonb_set(
             jsonb_set(
               jsonb_set(
                 jsonb_set(metadata, '{email_delivery,attempts}', to_jsonb($2::int)),
                 '{email_delivery,status}', to_jsonb($3::text)
               ),
               '{email_delivery,next_retry_at}', to_jsonb($4::text)
             ),
             '{email_delivery,last_error}', to_jsonb($5::text)
           )
           WHERE id = $1`,
          [item.id, nextAttempts, isDead ? 'FAILED' : 'PENDING', nextRetryIso, String(err.message || 'Error').slice(0, 500)]
        );
      }
    }
    return { scanned: rows.length, sent };
  }
}

module.exports = new PaymentAuditService();
module.exports.AuditActions = AuditActions;
