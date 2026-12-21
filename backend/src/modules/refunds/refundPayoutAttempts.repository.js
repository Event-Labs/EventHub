'use strict';
const crypto = require('crypto');
const db = require('../../infrastructure/database/db.client');

const ACTIVE_PAYOUT_STATUSES = ['PREPARED', 'PROCESSING', 'SUBMITTED', 'RECONCILING'];

function mapAttemptFromRow(row) {
  if (!row || !row.payout_snapshot) return null;
  const snap = row.payout_snapshot;
  return {
    ...snap,
    refund_id: snap.refund_id || row.id,
    attempt_number: snap.attempt_number ?? row.active_payout_attempt_number ?? 1,
    reference_id: snap.reference_id || row.active_payout_reference_id || null,
    idempotency_key: snap.idempotency_key || row.active_payout_idempotency_key || null,
    provider_payout_id: snap.provider_payout_id || row.active_payout_provider_id || null,
    status: row.active_payout_status || snap.status,
    reconcile_attempts: row.reconcile_attempts ?? snap.reconcile_attempts ?? 0,
    next_reconcile_at: row.next_reconcile_at ?? snap.next_reconcile_at ?? null,
    needs_manual_review: Boolean(row.needs_manual_review ?? snap.needs_manual_review ?? false),
  };
}

class RefundPayoutAttemptsRepository {
  async findActiveByRefundIdForUpdate(refundId, client = db) {
    const { rows } = await client.query(
      `SELECT id, active_payout_attempt_number, active_payout_reference_id,
              active_payout_idempotency_key, active_payout_provider_id,
              active_payout_status, payout_snapshot, reconcile_attempts,
              next_reconcile_at, needs_manual_review
       FROM refund_requests
       WHERE id = $1
         AND active_payout_status = ANY($2::varchar[])
         AND payout_snapshot IS NOT NULL
       FOR UPDATE`,
      [refundId, ACTIVE_PAYOUT_STATUSES]
    );
    return mapAttemptFromRow(rows[0]);
  }

  async findLatestByRefundIdForUpdate(refundId, client = db) {
    const { rows } = await client.query(
      `SELECT id, active_payout_attempt_number, active_payout_reference_id,
              active_payout_idempotency_key, active_payout_provider_id,
              active_payout_status, payout_snapshot, reconcile_attempts,
              next_reconcile_at, needs_manual_review
       FROM refund_requests
       WHERE id = $1
       FOR UPDATE`,
      [refundId]
    );
    return mapAttemptFromRow(rows[0]);
  }

  async findByReferenceOrProviderId(referenceId, providerPayoutId, client = db) {
    if (!referenceId && !providerPayoutId) return null;
    const { rows } = await client.query(
      `SELECT id, active_payout_attempt_number, active_payout_reference_id,
              active_payout_idempotency_key, active_payout_provider_id,
              active_payout_status, payout_snapshot, reconcile_attempts,
              next_reconcile_at, needs_manual_review
       FROM refund_requests
       WHERE ($1::varchar IS NOT NULL AND active_payout_reference_id = $1)
          OR ($2::varchar IS NOT NULL AND active_payout_provider_id = $2)
       LIMIT 1`,
      [referenceId || null, providerPayoutId || null]
    );
    return mapAttemptFromRow(rows[0]);
  }

  async getNextAttemptNumber(refundId, client = db) {
    const { rows: [row] } = await client.query(
      `SELECT COALESCE(active_payout_attempt_number, 0)::int + 1 AS next_num
       FROM refund_requests
       WHERE id = $1`,
      [refundId]
    );
    return Number(row?.next_num || 1);
  }

  async createPreparedAttempt(data, client = db) {
    const {
      refund_id,
      attempt_number,
      previous_attempt_id = null,
      organizer_id,
      customer_id = null,
      payment_channel_id = null,
      payout_channel_version = null,
      reference_id,
      idempotency_key,
      destination_bank_bin,
      destination_bank_name,
      destination_account_number_encrypted,
      destination_account_holder,
      refund_amount,
      currency = 'VND',
    } = data;

    const { rows: [existing] } = await client.query(
      `SELECT payout_snapshot, payout_attempts_history FROM refund_requests WHERE id = $1 FOR UPDATE`,
      [refund_id]
    );

    const history = Array.isArray(existing?.payout_attempts_history)
      ? [...existing.payout_attempts_history]
      : [];
    if (existing?.payout_snapshot) {
      history.push(existing.payout_snapshot);
    }

    const nowIso = new Date().toISOString();
    const nextReconcileIso = new Date(Date.now() + 60 * 1000).toISOString();
    const snapshot = {
      id: crypto.randomUUID(),
      refund_id,
      attempt_number,
      previous_attempt_id,
      organizer_id,
      customer_id,
      payment_channel_id,
      payout_channel_version,
      reference_id,
      idempotency_key,
      provider_payout_id: null,
      destination_bank_bin,
      destination_bank_name,
      destination_account_number_encrypted,
      destination_account_holder,
      refund_amount,
      currency,
      status: 'PREPARED',
      error_category: null,
      provider_error_code: null,
      provider_error_desc: null,
      reconcile_attempts: 0,
      needs_manual_review: false,
      created_at: nowIso,
      submitted_at: null,
      completed_at: null,
      updated_at: nowIso,
      next_reconcile_at: nextReconcileIso,
    };

    const { rows: [updated] } = await client.query(
      `UPDATE refund_requests
       SET active_payout_attempt_number = $2,
           active_payout_reference_id = $3,
           active_payout_idempotency_key = $4,
           active_payout_provider_id = NULL,
           active_payout_status = 'PREPARED',
           payout_snapshot = $5::jsonb,
           payout_attempts_history = $6::jsonb,
           reconcile_attempts = 0,
           next_reconcile_at = NOW() + INTERVAL '60 seconds',
           needs_manual_review = FALSE,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, active_payout_attempt_number, active_payout_reference_id,
                 active_payout_idempotency_key, active_payout_provider_id,
                 active_payout_status, payout_snapshot, reconcile_attempts,
                 next_reconcile_at, needs_manual_review`,
      [refund_id, attempt_number, reference_id, idempotency_key, JSON.stringify(snapshot), JSON.stringify(history)]
    );

    return mapAttemptFromRow(updated);
  }

  async markSubmittedOrProcessing(attemptId, { status = 'PROCESSING', providerPayoutId = null }, client = db) {
    const nowIso = new Date().toISOString();
    const { rows: [updated] } = await client.query(
      `UPDATE refund_requests
       SET active_payout_status = $2,
           active_payout_provider_id = COALESCE($3, active_payout_provider_id),
           next_reconcile_at = NOW() + INTERVAL '45 seconds',
           payout_snapshot = jsonb_set(
             jsonb_set(
               jsonb_set(
                 jsonb_set(payout_snapshot, '{status}', to_jsonb($2::text)),
                 '{provider_payout_id}', COALESCE(to_jsonb($3::text), payout_snapshot->'provider_payout_id', 'null'::jsonb)
               ),
               '{submitted_at}', COALESCE(NULLIF(payout_snapshot->'submitted_at', 'null'::jsonb), to_jsonb($4::text))
             ),
             '{updated_at}', to_jsonb($4::text)
           ),
           updated_at = NOW()
       WHERE payout_snapshot->>'id' = $1 OR id::text = $1
       RETURNING id, active_payout_attempt_number, active_payout_reference_id,
                 active_payout_idempotency_key, active_payout_provider_id,
                 active_payout_status, payout_snapshot, reconcile_attempts,
                 next_reconcile_at, needs_manual_review`,
      [attemptId, status, providerPayoutId, nowIso]
    );
    return mapAttemptFromRow(updated);
  }

  async markReconciling(attemptId, { errorCategory = null, providerErrorCode = null, providerErrorDesc = null, nextReconcileSeconds = 30 }, client = db) {
    const nowIso = new Date().toISOString();
    const { rows: [updated] } = await client.query(
      `UPDATE refund_requests
       SET active_payout_status = 'RECONCILING',
           next_reconcile_at = NOW() + ($5::text || ' seconds')::interval,
           payout_snapshot = payout_snapshot || jsonb_build_object(
             'status', 'RECONCILING',
             'error_category', COALESCE($2::text, payout_snapshot->>'error_category'),
             'provider_error_code', COALESCE($3::text, payout_snapshot->>'provider_error_code'),
             'provider_error_desc', COALESCE($4::text, payout_snapshot->>'provider_error_desc'),
             'submitted_at', COALESCE(payout_snapshot->>'submitted_at', $6::text),
             'updated_at', $6::text
           ),
           updated_at = NOW()
       WHERE payout_snapshot->>'id' = $1 OR id::text = $1
       RETURNING id, active_payout_attempt_number, active_payout_reference_id,
                 active_payout_idempotency_key, active_payout_provider_id,
                 active_payout_status, payout_snapshot, reconcile_attempts,
                 next_reconcile_at, needs_manual_review`,
      [attemptId, errorCategory, providerErrorCode, providerErrorDesc, String(nextReconcileSeconds), nowIso]
    );
    return mapAttemptFromRow(updated);
  }

  async markCompleted(attemptId, { providerPayoutId = null }, client = db) {
    const nowIso = new Date().toISOString();
    const { rows: [updated] } = await client.query(
      `UPDATE refund_requests
       SET active_payout_status = 'COMPLETED',
           active_payout_provider_id = COALESCE($2::varchar, active_payout_provider_id),
           needs_manual_review = FALSE,
           payout_snapshot = payout_snapshot || jsonb_build_object(
             'status', 'COMPLETED',
             'provider_payout_id', COALESCE($2::text, payout_snapshot->>'provider_payout_id'),
             'completed_at', COALESCE(payout_snapshot->>'completed_at', $3::text),
             'needs_manual_review', false,
             'updated_at', $3::text
           ),
           updated_at = NOW()
       WHERE payout_snapshot->>'id' = $1 OR id::text = $1
       RETURNING id, active_payout_attempt_number, active_payout_reference_id,
                 active_payout_idempotency_key, active_payout_provider_id,
                 active_payout_status, payout_snapshot, reconcile_attempts,
                 next_reconcile_at, needs_manual_review`,
      [attemptId, providerPayoutId, nowIso]
    );
    return mapAttemptFromRow(updated);
  }

  async markFailed(attemptId, { errorCategory = null, providerErrorCode = null, providerErrorDesc = null }, client = db) {
    const nowIso = new Date().toISOString();
    const { rows: [updated] } = await client.query(
      `UPDATE refund_requests
       SET active_payout_status = 'FAILED',
           payout_snapshot = payout_snapshot || jsonb_build_object(
             'status', 'FAILED',
             'error_category', COALESCE($2::text, payout_snapshot->>'error_category'),
             'provider_error_code', COALESCE($3::text, payout_snapshot->>'provider_error_code'),
             'provider_error_desc', COALESCE($4::text, payout_snapshot->>'provider_error_desc'),
             'updated_at', $5::text
           ),
           updated_at = NOW()
       WHERE payout_snapshot->>'id' = $1 OR id::text = $1
       RETURNING id, active_payout_attempt_number, active_payout_reference_id,
                 active_payout_idempotency_key, active_payout_provider_id,
                 active_payout_status, payout_snapshot, reconcile_attempts,
                 next_reconcile_at, needs_manual_review`,
      [attemptId, errorCategory, providerErrorCode, providerErrorDesc, nowIso]
    );
    return mapAttemptFromRow(updated);
  }

  async findDueForReconciliation(limit = 20, client = db) {
    const { rows } = await client.query(
      `SELECT id, active_payout_attempt_number, active_payout_reference_id,
              active_payout_idempotency_key, active_payout_provider_id,
              active_payout_status, payout_snapshot, reconcile_attempts,
              next_reconcile_at, needs_manual_review
       FROM refund_requests
       WHERE needs_manual_review = FALSE
         AND payout_snapshot IS NOT NULL
         AND (
           (active_payout_status IN ('RECONCILING', 'PROCESSING', 'SUBMITTED') AND COALESCE(next_reconcile_at, created_at) <= NOW())
           OR (active_payout_status = 'PREPARED' AND COALESCE((payout_snapshot->>'created_at')::timestamptz, updated_at, created_at) <= NOW() - INTERVAL '60 seconds')
         )
       ORDER BY COALESCE(next_reconcile_at, created_at) ASC
       LIMIT $1`,
      [limit]
    );
    return rows.map(mapAttemptFromRow).filter(Boolean);
  }

  async recordReconcileRetry(attemptId, {
    reconcileAttempts,
    nextReconcileSeconds = 60,
    needsManualReview = false,
    errorCategory = null,
    providerErrorCode = null,
    providerErrorDesc = null,
  }, client = db) {
    const nowIso = new Date().toISOString();
    const { rows: [updated] } = await client.query(
      `UPDATE refund_requests
       SET reconcile_attempts = $2::int,
           next_reconcile_at = NOW() + ($3::text || ' seconds')::interval,
           needs_manual_review = $4::boolean,
           payout_snapshot = payout_snapshot || jsonb_build_object(
             'reconcile_attempts', $2::int,
             'needs_manual_review', $4::boolean,
             'error_category', COALESCE($5::text, payout_snapshot->>'error_category'),
             'provider_error_code', COALESCE($6::text, payout_snapshot->>'provider_error_code'),
             'provider_error_desc', COALESCE($7::text, payout_snapshot->>'provider_error_desc'),
             'updated_at', $8::text
           ),
           updated_at = NOW()
       WHERE payout_snapshot->>'id' = $1 OR id::text = $1
       RETURNING id, active_payout_attempt_number, active_payout_reference_id,
                 active_payout_idempotency_key, active_payout_provider_id,
                 active_payout_status, payout_snapshot, reconcile_attempts,
                 next_reconcile_at, needs_manual_review`,
      [
        attemptId,
        reconcileAttempts,
        String(nextReconcileSeconds),
        needsManualReview,
        errorCategory,
        providerErrorCode,
        providerErrorDesc,
        nowIso,
      ]
    );
    return mapAttemptFromRow(updated);
  }
}

module.exports = new RefundPayoutAttemptsRepository();
