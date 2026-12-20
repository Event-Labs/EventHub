const db = require('../../infrastructure/database/db.client');
const { client: redis } = require('../../infrastructure/redis/redis.client');
const logger = require('../../core/logger');
const paymentsRepository = require('./payments.repository');
const paymentsService = require('./payments.service');

const ADVISORY_LOCK_ID = 8421894;
const RECONCILE_INTERVAL_MS = 90 * 1000; // 1.5 minutes
const MAX_RETRIES = 5;

let reconcileTimer = null;
let isReconciling = false;

async function acquirePaymentLock(paymentOrderId) {
  if (!redis.isOpen) return true; // Advisory lock still protects single-instance sweep
  try {
    const res = await redis.set(`payos:reconcile:lock:${paymentOrderId}`, '1', { NX: true, EX: 30 });
    return res === 'OK';
  } catch (_) {
    return true;
  }
}

async function releasePaymentLock(paymentOrderId) {
  if (!redis.isOpen) return;
  await redis.del(`payos:reconcile:lock:${paymentOrderId}`).catch(() => {});
}

async function getRetryState(paymentOrderId) {
  if (!redis.isOpen) return { count: 0, nextAllowedAt: 0 };
  try {
    const raw = await redis.get(`payos:reconcile:retry:${paymentOrderId}`);
    return raw ? JSON.parse(raw) : { count: 0, nextAllowedAt: 0 };
  } catch (_) {
    return { count: 0, nextAllowedAt: 0 };
  }
}

async function recordRetryFailure(paymentOrderId, currentCount) {
  if (!redis.isOpen) return;
  const nextCount = currentCount + 1;
  const backoffSec = Math.min(960, 60 * Math.pow(2, currentCount)); // 60s, 120s, 240s, 480s, 960s
  const payload = {
    count: nextCount,
    nextAllowedAt: Date.now() + backoffSec * 1000,
  };
  await redis.set(`payos:reconcile:retry:${paymentOrderId}`, JSON.stringify(payload), { EX: 7200 }).catch(() => {});
}

async function clearRetryState(paymentOrderId) {
  if (!redis.isOpen) return;
  await redis.del(`payos:reconcile:retry:${paymentOrderId}`).catch(() => {});
}

async function runPaymentReconciliationSweep() {
  if (isReconciling) return { skipped: true };
  isReconciling = true;

  let client = null;
  let lockAcquired = false;
  let processed = 0;
  let reconciled = 0;
  let failed = 0;

  try {
    client = await db.getClient();
    const lockRes = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [ADVISORY_LOCK_ID]);
    lockAcquired = Boolean(lockRes.rows[0]?.acquired);

    if (!lockAcquired) {
      return { skipped: true, reason: 'ADVISORY_LOCK_HELD' };
    }

    const candidates = await paymentsRepository.findReconciliationCandidates(25);
    if (!candidates || candidates.length === 0) {
      return { processed: 0, reconciled: 0, failed: 0 };
    }

    for (const po of candidates) {
      const retryState = await getRetryState(po.id);
      if (retryState.count >= MAX_RETRIES) continue;
      if (retryState.nextAllowedAt && retryState.nextAllowedAt > Date.now()) continue;

      const gotLock = await acquirePaymentLock(po.id);
      if (!gotLock) continue;

      processed += 1;
      try {
        const payosData = await paymentsService.syncTicketOrderFromPayosAnyUser(po.order_id);
        await clearRetryState(po.id);
        if (payosData && ['PAID', 'SUCCEEDED', 'SUCCESS', 'COMPLETED'].includes(String(payosData.status || payosData.paymentStatus || '').toUpperCase())) {
          reconciled += 1;
        }
      } catch (err) {
        failed += 1;
        await recordRetryFailure(po.id, retryState.count);
        logger.warn(`[PaymentReconciliationWorker] Failed reconciling paymentOrder=${po.id} order=${po.order_id}: ${err.message}`);
      } finally {
        await releasePaymentLock(po.id);
      }
    }

    if (reconciled > 0 || failed > 0) {
      logger.info(`[PaymentReconciliationWorker] Sweep done: processed=${processed}, reconciled=${reconciled}, failed=${failed}`);
    }
    return { processed, reconciled, failed };
  } catch (err) {
    logger.error('[PaymentReconciliationWorker] Error during sweep:', err);
    return { processed, reconciled, failed, error: err.message };
  } finally {
    if (client) {
      let unlockSucceeded = false;
      if (lockAcquired) {
        try {
          await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_ID]);
          unlockSucceeded = true;
        } catch (unlockErr) {
          logger.error('[PaymentReconciliationWorker] Failed to release advisory lock:', unlockErr);
        }
      }
      client.release(lockAcquired && !unlockSucceeded ? true : undefined);
    }
    isReconciling = false;
  }
}

function startPaymentReconciliationWorker() {
  if (reconcileTimer) return;
  logger.info('[PaymentReconciliationWorker] Starting periodic worker (interval: 90s, advisory-lock protected)...');
  reconcileTimer = setInterval(() => {
    runPaymentReconciliationSweep().catch((err) =>
      logger.error('[PaymentReconciliationWorker] Sweep error:', err)
    );
  }, RECONCILE_INTERVAL_MS);
}

function stopPaymentReconciliationWorker() {
  if (reconcileTimer) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
    logger.info('[PaymentReconciliationWorker] Stopped periodic worker.');
  }
}

module.exports = {
  startPaymentReconciliationWorker,
  stopPaymentReconciliationWorker,
  runPaymentReconciliationSweep,
};
