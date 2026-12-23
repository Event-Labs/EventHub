'use strict';

const RefundStatus = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  AWAITING_BANK_INFO: 'AWAITING_BANK_INFO',
  PROCESSING: 'PROCESSING',
  SUBMITTED: 'SUBMITTED',
  RECONCILING: 'RECONCILING',
  REFUNDED: 'REFUNDED',
  FAILED: 'FAILED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
};

const MandatoryOrigins = new Set([
  'EVENT_RESCHEDULED',
  'EVENT_CANCELLED',
  'LATE_PAYMENT',
  'PAID_AFTER_EXPIRY',
]);

const ACTIVE_ATTEMPT_STATUSES = new Set(['PREPARED', 'PROCESSING', 'SUBMITTED', 'RECONCILING']);
const TERMINAL_REFUND_STATUSES = new Set([RefundStatus.REFUNDED, RefundStatus.REJECTED, RefundStatus.CANCELLED]);

function normalizeStatus(status) {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'REFUND_PROCESSING') return RefundStatus.PROCESSING;
  return s;
}

function isMandatoryRefund(refund) {
  if (!refund) return false;
  if (refund.reschedule_request_id) return true;
  const origin = String(refund.refund_origin || '').toUpperCase();
  return MandatoryOrigins.has(origin);
}

/**
 * Phase 7.2: Exact rules for when a Customer can update payout bank account.
 * - PENDING: only when missing/intermediary bank info
 * - APPROVED: only when no payout attempt has been created
 * - AWAITING_BANK_INFO: yes
 * - PROCESSING / SUBMITTED / RECONCILING / REFUNDED / REJECTED: NEVER
 * - FAILED: only when confirmed failed (no active attempt)
 */
function canCustomerEditBankAccount(refund, hasActiveAttempt = false) {
  if (!refund || hasActiveAttempt) return false;
  if (refund.disputed) return false;
  const status = normalizeStatus(refund.status);

  if (status === RefundStatus.AWAITING_BANK_INFO) return true;
  if (status === RefundStatus.FAILED) return true;
  if (status === RefundStatus.APPROVED) return !refund.gateway_refund_ref;
  if (status === RefundStatus.PENDING) {
    const missingBank = !refund.bank_name || !refund.bank_account_number || !refund.bank_account_name;
    const needsCustomerInput = refund.refund_destination_source === 'CUSTOMER_INPUT';
    return missingBank || needsCustomerInput;
  }
  return false;
}

function canOrganizerReject(refund, hasActiveAttempt = false) {
  if (!refund || hasActiveAttempt) return false;
  if (isMandatoryRefund(refund)) return false;
  const status = normalizeStatus(refund.status);
  return status === RefundStatus.PENDING || status === RefundStatus.AWAITING_BANK_INFO || status === RefundStatus.FAILED;
}

function canManualRefund(refund, hasActiveAttempt = false) {
  if (!refund || hasActiveAttempt) return false;
  const status = normalizeStatus(refund.status);
  if ([RefundStatus.RECONCILING, RefundStatus.REFUNDED, RefundStatus.REJECTED].includes(status)) {
    return false;
  }
  if (status === RefundStatus.PROCESSING && refund.execution_mode === 'PAYOS_AUTO') {
    return false;
  }
  return [
    RefundStatus.PENDING,
    RefundStatus.APPROVED,
    RefundStatus.AWAITING_BANK_INFO,
    RefundStatus.PROCESSING,
    RefundStatus.SUBMITTED,
    RefundStatus.FAILED,
  ].includes(status);
}

function canAutoPayout(refund, hasActiveAttempt = false) {
  if (!refund || hasActiveAttempt) return false;
  const status = normalizeStatus(refund.status);
  return [
    RefundStatus.PENDING,
    RefundStatus.APPROVED,
    RefundStatus.AWAITING_BANK_INFO,
    RefundStatus.FAILED,
  ].includes(status);
}

function canCustomerConfirmReceived(refund) {
  if (!refund) return false;
  const status = normalizeStatus(refund.status);
  return status === RefundStatus.SUBMITTED || status === RefundStatus.REFUNDED;
}

function canWebhookOrWorkerFinalize(refund) {
  if (!refund) return false;
  const status = normalizeStatus(refund.status);
  return [
    RefundStatus.PROCESSING,
    RefundStatus.SUBMITTED,
    RefundStatus.RECONCILING,
    RefundStatus.APPROVED,
    RefundStatus.FAILED,
  ].includes(status);
}

module.exports = {
  RefundStatus,
  MandatoryOrigins,
  ACTIVE_ATTEMPT_STATUSES,
  TERMINAL_REFUND_STATUSES,
  normalizeStatus,
  isMandatoryRefund,
  canCustomerEditBankAccount,
  canOrganizerReject,
  canManualRefund,
  canAutoPayout,
  canCustomerConfirmReceived,
  canWebhookOrWorkerFinalize,
};
