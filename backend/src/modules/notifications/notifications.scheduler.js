const logger = require('../../core/logger');
const db = require('../../infrastructure/database/db.client');
const notificationsService = require('./notifications.service');
const reschedulingService = require('../rescheduling/rescheduling.service');

const RESCHEDULE_JOB_LOCK_KEY = 924011;
let interval = null;
let isRunning = false;

async function runRescheduleDeadlineJobSafely() {
  const client = await db.getClient();
  let acquired = false;
  try {
    const { rows: [lockRow] } = await client.query(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [RESCHEDULE_JOB_LOCK_KEY],
    );
    acquired = Boolean(lockRow?.locked);
    if (!acquired) {
      logger.info('[RESCHEDULE_SCHEDULER] Advisory lock held by another instance; skipping sweep.');
      return;
    }
    await reschedulingService.processRescheduleDeadlines();
  } finally {
    if (acquired) {
      await client.query('SELECT pg_advisory_unlock($1)', [RESCHEDULE_JOB_LOCK_KEY]).catch(() => {});
    }
    client.release();
  }
}

function startNotificationScheduler() {
  if (interval) return;

  const run = async () => {
    if (isRunning) return;
    isRunning = true;
    try {
      try {
        await notificationsService.sendDueReminders();
      } catch (error) {
        logger.error('Event reminder scheduler failed:', error);
      }

      try {
        await notificationsService.sendTwoThirdsFeedbackInvitations();
      } catch (error) {
        logger.error('Feedback invitation scheduler failed:', error);
      }

      try {
        await runRescheduleDeadlineJobSafely();
      } catch (error) {
        logger.error('Reschedule deadline scheduler failed:', error);
      }

      try {
        const paymentAuditService = require('../organizer-payments/paymentAudit.service');
        await paymentAuditService.processNotificationOutboxBatch(20);
      } catch (error) {
        logger.error('Payment security outbox retry failed:', error);
      }
    } finally {
      isRunning = false;
    }
  };

  run();
  interval = setInterval(run, 5 * 60 * 1000);
}

module.exports = {
  startNotificationScheduler,
  runRescheduleDeadlineJobSafely,
};
