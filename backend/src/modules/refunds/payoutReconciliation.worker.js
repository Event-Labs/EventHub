'use strict';
const db = require('../../infrastructure/database/db.client');
const logger = require('../../core/logger');
const refundPayoutAttemptsRepository = require('./refundPayoutAttempts.repository');
const refundsRepository = require('./refunds.repository');
const refundsService = require('./refunds.service');
const payosRefundService = require('./payosRefund.service');
const paymentAuditService = require('../organizer-payments/paymentAudit.service');
const { AuditActions } = paymentAuditService;
const notificationsService = require('../notifications/notifications.service');
const { decryptRefundBankAccount } = require('../../core/security/piiCrypto');
const { resolveBankBin } = require('../../common/utils/bankHelper');

const PAYOUT_RECONCILE_ADVISORY_LOCK_ID = 8421895;
const RECONCILE_INTERVAL_MS = 60 * 1000;
const MAX_RECONCILE_ATTEMPTS = 8;
const BACKOFF_SECONDS = [30, 60, 120, 300, 600, 1200, 1800, 3600];

let workerTimer = null;
let isSweeping = false;
let currentSweepPromise = null;
let warnedMissingAttemptsTable = false;

function verifyPayosStatusMatchesSnapshot(statusRes, attempt) {
  if (!statusRes || !attempt) return { ok: true };
  if (statusRes.amount !== null && statusRes.amount !== undefined) {
    if (Math.abs(Number(statusRes.amount) - Number(attempt.refund_amount)) > 1) {
      return { ok: false, reason: `Amount mismatch: expected=${attempt.refund_amount}, got=${statusRes.amount}` };
    }
  }
  if (statusRes.toAccountNumber && attempt.destination_account_number_encrypted) {
    const expectedAcc = decryptRefundBankAccount(attempt.destination_account_number_encrypted, [
      attempt.organizer_id,
      'platform',
    ]);
    if (expectedAcc && String(statusRes.toAccountNumber).trim() !== String(expectedAcc).trim()) {
      return { ok: false, reason: 'Destination account number mismatch with bank snapshot' };
    }
  }
  if (statusRes.toBin && attempt.destination_bank_bin) {
    const resolved = resolveBankBin(statusRes.toBin) || String(statusRes.toBin).trim();
    if (resolved !== String(attempt.destination_bank_bin).trim()) {
      return { ok: false, reason: `Destination bank BIN mismatch: expected=${attempt.destination_bank_bin}, got=${resolved}` };
    }
  }
  return { ok: true };
}

async function reconcileSingleAttempt(attempt) {
  const statusRes = await payosRefundService.getPayoutStatus({
    payoutId: attempt.provider_payout_id,
    referenceId: attempt.reference_id,
    organizerId: attempt.organizer_id,
    channelId: attempt.payment_channel_id,
    payoutChannelVersion: attempt.payout_channel_version,
  });

  const client = await db.getClient();
  let finalizedRefund = null;
  let notifySuccess = false;
  let lockedRefund = null;

  try {
    await client.query('BEGIN');
    lockedRefund = await refundsRepository.findByIdForUpdate(attempt.refund_id, client);
    const lockedAttempt = lockedRefund?.payout_snapshot || null;

    if (!lockedRefund || !lockedAttempt) {
      await client.query('COMMIT');
      return 'SKIPPED';
    }

    if (['COMPLETED', 'FAILED'].includes(lockedAttempt.status)) {
      await client.query('COMMIT');
      return 'SKIPPED';
    }

    const audit = Array.isArray(lockedRefund.audit_trail) ? lockedRefund.audit_trail : [];
    if (lockedRefund.status === 'REFUNDED' && audit.some((e) => e?.action === 'FINALIZE_REFUND_EFFECTS')) {
      await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
        providerPayoutId: statusRes?.payoutId || lockedAttempt.provider_payout_id,
      }, client);
      await client.query('COMMIT');
      return 'COMPLETED';
    }

    // Special case: PREPARED stuck > 60s (crash after Phase 1 before Phase 2 or before Phase 3)
    if (lockedAttempt.status === 'PREPARED' && statusRes.state === 'NOT_FOUND') {
      await refundPayoutAttemptsRepository.markFailed(lockedAttempt.id, {
        errorCategory: 'CRASH_BEFORE_DISPATCH',
        providerErrorCode: 'NOT_DISPATCHED',
        providerErrorDesc: 'Giao dịch chưa được gửi tới payOS trước khi máy chủ khởi động lại.',
      }, client);
      await refundsRepository.updateStatus(lockedRefund.id, {
        status: 'FAILED',
        failure_code: 'NOT_DISPATCHED',
        organizer_note: 'Lệnh chi tiền chưa được gửi tới payOS. Có thể thực hiện lại an toàn.',
        audit_trail: [
          ...audit,
          { role: 'SYSTEM', action: 'RECONCILE_PREPARED_NOT_DISPATCHED', timestamp: new Date().toISOString() },
        ],
      }, client);
      await paymentAuditService.record({
        organizerId: lockedAttempt.organizer_id,
        refundId: lockedRefund.id,
        action: AuditActions.REFUND_FAILED,
        outcome: 'FAILURE',
        failureReason: 'PREPARED attempt not found at payOS',
        client,
      });
      await client.query('COMMIT');
      return 'FAILED';
    }

    if (statusRes.success && statusRes.state === 'COMPLETED') {
      const snapCheck = verifyPayosStatusMatchesSnapshot(statusRes, lockedAttempt);
      if (!snapCheck.ok) {
        await refundPayoutAttemptsRepository.recordReconcileRetry(lockedAttempt.id, {
          reconcileAttempts: Number(lockedAttempt.reconcile_attempts || 0) + 1,
          nextReconcileSeconds: 3600,
          needsManualReview: true,
          errorCategory: 'FINANCIAL_MISMATCH',
          providerErrorCode: 'SNAPSHOT_MISMATCH',
          providerErrorDesc: snapCheck.reason,
        }, client);
        await refundsRepository.updateStatus(lockedRefund.id, {
          status: 'RECONCILING',
          reconcile_note: `Phát hiện sai lệch dữ liệu đối soát: ${snapCheck.reason}`,
        }, client);
        await paymentAuditService.record({
          organizerId: lockedAttempt.organizer_id,
          refundId: lockedRefund.id,
          action: AuditActions.REFUND_RECONCILED,
          outcome: 'FAILURE',
          failureReason: snapCheck.reason,
          client,
        });
        await client.query('COMMIT');
        await notificationsService.notifyAdmins({
          title: `Cảnh báo đối soát hoàn tiền #${lockedRefund.refund_code || lockedRefund.id.slice(0, 8)}`,
          content: `Giao dịch PayOS có sai lệch dữ liệu tài chính (${snapCheck.reason}). Yêu cầu kiểm tra thủ công.`,
          type: 'REFUND',
          eventId: lockedRefund.event_id,
        }).catch(() => {});
        return 'MANUAL_REVIEW';
      }

      await refundPayoutAttemptsRepository.markCompleted(lockedAttempt.id, {
        providerPayoutId: statusRes.payoutId || lockedAttempt.provider_payout_id,
      }, client);

      const res = await refundsService.finalizeRefundSuccessInTx(client, lockedRefund, {
        finalRefundAmount: lockedAttempt.refund_amount,
        note: `Đã đối soát và xác nhận hoàn tiền thành công qua payOS (Mã GD: ${statusRes.transactionId || lockedAttempt.reference_id})`,
        transactionRef: statusRes.transactionId || lockedAttempt.reference_id,
        gatewayRef: statusRes.payoutId || lockedAttempt.provider_payout_id || lockedAttempt.reference_id,
        actorRole: 'SYSTEM_WORKER',
        source: 'PAYOUT_RECONCILIATION_WORKER',
      });
      finalizedRefund = res.refund;
      notifySuccess = !res.alreadyFinalized;
      await client.query('COMMIT');
    } else if (statusRes.success && statusRes.state === 'FAILED') {
      await refundPayoutAttemptsRepository.markFailed(lockedAttempt.id, {
        errorCategory: 'DEFINITE_PROVIDER_FAILURE',
        providerErrorCode: statusRes.errorCode || 'PAYOS_FAILED',
        providerErrorDesc: statusRes.error || 'payOS xác nhận giao dịch thất bại.',
      }, client);
      await refundsRepository.updateStatus(lockedRefund.id, {
        status: 'FAILED',
        failure_code: statusRes.errorCode || 'PAYOS_FAILED',
        organizer_note: statusRes.error || 'Giao dịch chi hộ PayOS thất bại.',
        audit_trail: [
          ...audit,
          { role: 'SYSTEM_WORKER', action: 'PAYOUT_RECONCILE_FAILED', error_code: statusRes.errorCode, timestamp: new Date().toISOString() },
        ],
      }, client);
      await paymentAuditService.record({
        organizerId: lockedAttempt.organizer_id,
        refundId: lockedRefund.id,
        action: AuditActions.REFUND_FAILED,
        outcome: 'FAILURE',
        failureReason: statusRes.error || statusRes.errorCode,
        client,
      });
      await client.query('COMMIT');
      return 'FAILED';
    } else {
      // Still processing or temporary error -> schedule exponential backoff
      const nextCount = Number(lockedAttempt.reconcile_attempts || 0) + 1;
      const exceeded = nextCount >= MAX_RECONCILE_ATTEMPTS;
      const backoffSec = BACKOFF_SECONDS[Math.min(nextCount - 1, BACKOFF_SECONDS.length - 1)];

      await refundPayoutAttemptsRepository.recordReconcileRetry(lockedAttempt.id, {
        reconcileAttempts: nextCount,
        nextReconcileSeconds: backoffSec,
        needsManualReview: exceeded,
        errorCategory: statusRes.errorCode || 'PENDING_RECONCILE',
        providerErrorCode: statusRes.errorCode || null,
        providerErrorDesc: statusRes.error || null,
      }, client);

      if (exceeded) {
        await refundsRepository.updateStatus(lockedRefund.id, {
          status: 'RECONCILING',
          reconcile_note: 'Quá số lần đối soát tự động với payOS. Đã chuyển Admin kiểm tra thủ công.',
        }, client);
      }

      await client.query('COMMIT');

      if (exceeded) {
        await notificationsService.notifyAdmins({
          title: `Cần đối soát thủ công hoàn tiền #${lockedRefund.refund_code || lockedRefund.id.slice(0, 8)}`,
          content: `Giao dịch hoàn tiền đã vượt quá ${MAX_RECONCILE_ATTEMPTS} lần đối soát tự động mà chưa có kết quả cuối cùng từ payOS.`,
          type: 'REFUND',
          eventId: lockedRefund.event_id,
        }).catch(() => {});
        return 'MANUAL_REVIEW';
      }
      return 'RETRY_SCHEDULED';
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (notifySuccess && finalizedRefund && lockedRefund) {
    refundsService._dispatchRefundSuccessNotification(lockedRefund, finalizedRefund, 'PAYOS');
  }
  return 'COMPLETED';
}

async function runPayoutReconciliationSweep() {
  if (isSweeping) return { skipped: true };
  isSweeping = true;

  let lockClient = null;
  let lockAcquired = false;
  const stats = { processed: 0, completed: 0, failed: 0, retryScheduled: 0, manualReview: 0 };

  const exec = async () => {
    try {
      lockClient = await db.getClient();
      const { rows: [lockRow] } = await lockClient.query(
        'SELECT pg_try_advisory_lock($1) AS acquired',
        [PAYOUT_RECONCILE_ADVISORY_LOCK_ID]
      );
      lockAcquired = Boolean(lockRow?.acquired);
      if (!lockAcquired) {
        return { skipped: true, reason: 'ADVISORY_LOCK_HELD' };
      }

      // Query due attempts and release DB lock BEFORE making external HTTP calls
      const dueAttempts = await refundPayoutAttemptsRepository.findDueForReconciliation(20);
      if (!dueAttempts || dueAttempts.length === 0) {
        return stats;
      }

      for (const attempt of dueAttempts) {
        stats.processed += 1;
        try {
          const outcome = await reconcileSingleAttempt(attempt);
          if (outcome === 'COMPLETED') stats.completed += 1;
          else if (outcome === 'FAILED') stats.failed += 1;
          else if (outcome === 'MANUAL_REVIEW') stats.manualReview += 1;
          else if (outcome === 'RETRY_SCHEDULED') stats.retryScheduled += 1;
        } catch (err) {
          logger.warn(`[PayoutReconciliationWorker] Error reconciling attempt=${attempt.id}: ${err.message}`);
        }
      }

      return stats;
    } catch (err) {
      if (err?.code === '42P01' || err?.code === '42703') {
        if (!warnedMissingAttemptsTable) {
          warnedMissingAttemptsTable = true;
          logger.warn(
            '[PayoutReconciliationWorker] Payout reconciliation columns on "refund_requests" do not exist yet. Please run: npm run migrate:payment-refund-hardening'
          );
        }
        return { ...stats, skippedMissingTable: true };
      }
      logger.error('[PayoutReconciliationWorker] Sweep error:', err);
      return { ...stats, error: err.message };
    } finally {
      if (lockClient) {
        let unlocked = false;
        if (lockAcquired) {
          try {
            await lockClient.query('SELECT pg_advisory_unlock($1)', [PAYOUT_RECONCILE_ADVISORY_LOCK_ID]);
            unlocked = true;
          } catch (_) {}
        }
        lockClient.release(lockAcquired && !unlocked ? true : undefined);
      }
      isSweeping = false;
    }
  };

  currentSweepPromise = exec();
  try {
    return await currentSweepPromise;
  } finally {
    currentSweepPromise = null;
  }
}

function startPayoutReconciliationWorker() {
  if (workerTimer) return;
  logger.info('[PayoutReconciliationWorker] Starting periodic worker (interval: 60s, advisory-lock protected)...');
  workerTimer = setInterval(() => {
    runPayoutReconciliationSweep().catch((err) =>
      logger.error('[PayoutReconciliationWorker] Sweep error:', err)
    );
  }, RECONCILE_INTERVAL_MS);
  if (typeof workerTimer.unref === 'function') {
    workerTimer.unref();
  }
}

async function stopPayoutReconciliationWorker() {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
    logger.info('[PayoutReconciliationWorker] Stopped periodic worker.');
  }
  if (currentSweepPromise) {
    await currentSweepPromise.catch(() => {});
  }
}

module.exports = {
  startPayoutReconciliationWorker,
  stopPayoutReconciliationWorker,
  runPayoutReconciliationSweep,
  reconcileSingleAttempt,
  verifyPayosStatusMatchesSnapshot,
  PAYOUT_RECONCILE_ADVISORY_LOCK_ID,
};
