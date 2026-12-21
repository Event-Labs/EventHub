const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const env = require('../../config/env');
const db = require('../../infrastructure/database/db.client');
const ordersRepository = require('../orders/orders.repository');
const payosClient = require('../../infrastructure/payos/payos.client');
const paymentsRepository = require('./payments.repository');
const ticketConfirmationEmail = require('../tickets/ticketConfirmationEmail.service');
const organizerPaymentsService = require('../organizer-payments/organizerPayments.service');
const notificationsService = require('../notifications/notifications.service');
const notificationsRepository = require('../notifications/notifications.repository');
const fieldCrypto = require('../../core/security/fieldCrypto');
const logger = require('../../core/logger');

function isPayosPaid(paymentData, paymentOrder) {
  const status = String(paymentData.status || paymentData.paymentStatus || '').toUpperCase();
  const paidStatuses = new Set(['PAID', 'PAID_SUCCESS', 'SUCCEEDED', 'SUCCESS', 'COMPLETED']);
  const amountPaid = Number(paymentData.amountPaid || paymentData.paidAmount || 0);
  const expectedAmount = Number(paymentOrder.amount || 0);
  if (expectedAmount <= 0) {
    return paidStatuses.has(status);
  }
  return paidStatuses.has(status) || amountPaid >= expectedAmount;
}

class PaymentsService {
  async dispatchOrderPaidNotifications(details) {
    if (!details?.order) return;

    const tasks = [];

    // Thông báo cho Customer đã mua vé thành công
    if (details.order.user_id) {
      tasks.push(
        notificationsService.notifyCustomer(details.order.user_id, {
          title: `Đặt vé thành công - Đơn hàng #${details.order.order_code}`,
          content: `Bạn đã thanh toán thành công đơn hàng #${details.order.order_code} (${details.tickets.length} vé) cho sự kiện "${details.order.event_title}". Vé đã sẵn sàng trong tài khoản của bạn.`,
          type: 'PAYMENT',
          eventId: details.order.event_id || null,
          metadata: {
            order_id: details.order.id,
            order_code: details.order.order_code,
            event_id: details.order.event_id,
            action_url: '/my-tickets',
          },
        }).catch((err) => logger.warn(`[NOTIFY_CUSTOMER_ORDER_PAID_FAIL] ${err.message}`)),
      );
    }

    // Thông báo cho Organizer sự kiện có đơn hàng mới
    if (details.order.event_id) {
      tasks.push(
        notificationsRepository
          .getOrganizerUserIdByEventId(details.order.event_id)
          .then((orgUserId) => {
            if (!orgUserId) return null;
            return notificationsService.notifyOrganizer(orgUserId, {
              title: `Đơn hàng mới: Sự kiện "${details.order.event_title}"`,
              content: `Đơn hàng #${details.order.order_code} đã thanh toán thành công (${details.tickets.length} vé - ${Number(details.order.total_amount).toLocaleString('vi-VN')} VND).`,
              type: 'PAYMENT',
              eventId: details.order.event_id,
              metadata: {
                order_id: details.order.id,
                order_code: details.order.order_code,
                event_id: details.order.event_id,
                action_url: '/organizer/orders',
              },
            });
          })
          .catch((err) => logger.warn(`[NOTIFY_ORGANIZER_NEW_ORDER_FAIL] ${err.message}`)),
      );
    }

    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  async notifyAndQueueTicketConfirmation(orderId) {
    try {
      logger.info(`[PAYMENT_EMAIL] preparing orderId=${orderId}`);
      const details = await ordersRepository.findPaidOrderEmailDetails(orderId);
      if (!details) {
        logger.warn(`[PAYMENT_EMAIL] skipped orderId=${orderId} reason=paid_order_details_not_found`);
        return false;
      }

      // Dispatch instant SSE + DB notifications before slow SMTP delivery.
      await this.dispatchOrderPaidNotifications(details);

      setImmediate(() => {
        logger.info(`[PAYMENT_EMAIL] details loaded orderId=${orderId} ticketCount=${details.tickets.length} hasRecipient=${Boolean(details.order.buyer_email)}`);
        ticketConfirmationEmail
          .sendOrderConfirmation(details.order, details.tickets)
          .then((sent) => {
            logger.info(`[PAYMENT_EMAIL] finished orderId=${orderId} sent=${sent}`);
          })
          .catch((err) => {
            logger.error(`[PAYMENT_EMAIL] failed orderId=${orderId} code=${err.code || 'unknown'} message=${JSON.stringify(err.message || '')}`);
          });
      });

      return true;
    } catch (error) {
      logger.error(`[PAYMENT_NOTIFY] failed orderId=${orderId} message=${JSON.stringify(error.message || '')}`);
      return false;
    }
  }

  async sendTicketConfirmation(orderId) {
    try {
      logger.info(`[PAYMENT_EMAIL] preparing orderId=${orderId}`);
      const details = await ordersRepository.findPaidOrderEmailDetails(orderId);
      if (!details) {
        logger.warn(`[PAYMENT_EMAIL] skipped orderId=${orderId} reason=paid_order_details_not_found`);
        return false;
      }

      await this.dispatchOrderPaidNotifications(details);

      logger.info(`[PAYMENT_EMAIL] details loaded orderId=${orderId} ticketCount=${details.tickets.length} hasRecipient=${Boolean(details.order.buyer_email)}`);
      const sent = await ticketConfirmationEmail.sendOrderConfirmation(details.order, details.tickets);
      logger.info(`[PAYMENT_EMAIL] finished orderId=${orderId} sent=${sent}`);

      return sent;
    } catch (error) {
      logger.error(`[PAYMENT_EMAIL] failed orderId=${orderId} code=${error.code || 'unknown'} message=${JSON.stringify(error.message || '')} stack=${JSON.stringify(error.stack || '')}`);
      return false;
    }
  }

  async confirmAndNotify(args) {
    logger.info(`[PAYMENT_CONFIRM] started providerOrderCode=${args.providerOrderCode || 'missing'} transactionId=${args.transactionId || 'missing'} amount=${args.amount ?? 'missing'}`);
    const result = await ordersRepository.confirmPayment(args);
    if (result.alreadyRefunded) {
      logger.warn(`[PAYMENT_CONFIRM] late callback ignored for already REFUNDED orderId=${result.orderId}`);
      return result;
    }
    if (result.paidAfterExpiry) {
      logger.warn(`[PAYMENT_CONFIRM] PAID_AFTER_EXPIRY orderId=${result.order?.id}; auto refund request created`);
      await this.dispatchPaidAfterExpiryNotifications(result).catch((err) => {
        logger.warn(`[PAYMENT_CONFIRM] paidAfterExpiry notification failed: ${err.message}`);
      });
      return result;
    }
    if (!result.alreadyPaid && !result.lateCancelledEvent && !result.lateRescheduledSession) {
      await this.notifyAndQueueTicketConfirmation(result.order.id);
    } else if (result.lateCancelledEvent || result.lateRescheduledSession) {
      logger.warn(`[PAYMENT_CONFIRM] late payment for cancelled/rescheduled orderId=${result.order?.id}; auto refund request created`);
    } else {
      logger.warn(`[PAYMENT_CONFIRM] already paid orderId=${result.orderId}; confirmation email is not retried`);
    }
    return result;
  }

  async dispatchPaidAfterExpiryNotifications(result) {
    const order = result?.order;
    if (!order) return;
    const tasks = [];
    if (order.user_id) {
      tasks.push(
        notificationsService.notifyCustomer(order.user_id, {
          title: `Thanh toán sau khi hết hạn giữ vé - Đơn #${order.order_code}`,
          content: `Hệ thống đã ghi nhận thanh toán cho đơn hàng #${order.order_code} sau khi hết thời gian giữ chỗ. Yêu cầu hoàn tiền tự động (PAID_AFTER_EXPIRY) đã được tạo và đang chờ xử lý.`,
          type: 'REFUND',
          eventId: order.event_id || null,
          metadata: {
            order_id: order.id,
            order_code: order.order_code,
            reason: 'PAID_AFTER_EXPIRY',
            action_url: '/my-tickets',
          },
        }).catch(() => {}),
      );
    }
    if (result.organizerUserId) {
      tasks.push(
        notificationsService.notifyOrganizer(result.organizerUserId, {
          title: `Yêu cầu hoàn tiền tự động (PAID_AFTER_EXPIRY) - Đơn #${order.order_code}`,
          content: `Đơn hàng #${order.order_code} thanh toán sau khi hết hạn giữ chỗ (${Number(result.refundAmount || 0).toLocaleString('vi-VN')} VND). Hệ thống đã tạo yêu cầu hoàn tiền tự động.`,
          type: 'REFUND',
          eventId: order.event_id || null,
          metadata: {
            order_id: order.id,
            order_code: order.order_code,
            reason: 'PAID_AFTER_EXPIRY',
            action_url: '/organizer/refunds',
          },
        }).catch(() => {}),
      );
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  async getOrganizerPayosChannelForEvent(eventId) {
    const channel = await paymentsRepository.findOrganizerPayosChannelForEvent(eventId);
    if (!channel || channel.status !== 'ACTIVE') {
      const anyChannelRes = await db.query(
        `SELECT opc.status
         FROM events e
         JOIN organizer_payment_channels opc ON opc.organizer_id = e.organizer_id
         WHERE e.id = $1 AND opc.provider = 'PAYOS'
         ORDER BY opc.is_default DESC, opc.created_at DESC
         LIMIT 1`,
        [eventId]
      );
      if (anyChannelRes.rows[0]?.status === 'FROZEN') {
        throw new AppError(
          'Kênh thanh toán của Ban tổ chức đang tạm khóa khẩn cấp để xử lý bảo mật. Vui lòng thử lại sau.',
          503,
          'PAYMENT_CHANNEL_FROZEN',
        );
      }
      throw new AppError(
        'Ban tổ chức sự kiện chưa kích hoạt kênh thanh toán PayOS hợp lệ.',
        400,
        'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
      );
    }
    return channel;
  }

  async createTicketOrderPayosLink({ paymentOrder, channel, orderItems, returnUrl, cancelUrl }) {
    const organizerId = channel?.organizer_id || paymentOrder?.organizer_id;
    if (!organizerId) {
      throw new AppError(
        'Không xác định được kênh thanh toán của Ban tổ chức.',
        400,
        'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
      );
    }

    const creds = await organizerPaymentsService.getDecryptedCredentials(organizerId);
    if (!creds || creds.status !== 'ACTIVE') {
      throw new AppError(
        'Kênh thanh toán PayOS của Ban tổ chức chưa được kích hoạt.',
        400,
        'ORGANIZER_PAYMENT_CHANNEL_NOT_READY',
      );
    }

    const resolvedChannel = {
      client_id: creds.clientId,
      api_key_encrypted: creds.apiKey,
      checksum_key_encrypted: creds.checksumKey,
    };

    const paymentData = await payosClient.createPaymentLink({
      channel: resolvedChannel,
      order: paymentOrder,
      items: orderItems.map((item) => ({
        name: item.ticket_type_name || 'Event ticket',
        quantity: item.quantity,
        price: item.unit_price,
      })),
      returnUrl: returnUrl || `${env.CLIENT_URL}/payment-confirmation?orderId=${paymentOrder.order_id}`,
      cancelUrl: cancelUrl || `${env.CLIENT_URL}/payment-confirmation?orderId=${paymentOrder.order_id}&cancelled=true`,
    });

    return paymentsRepository.attachPaymentLink(paymentOrder.id, paymentData);
  }

  async handlePayosWebhook(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new AppError('Invalid PayOS webhook payload', 400, ErrorCodes.INVALID_INPUT);
    }
    const data = payload.data || payload;
    const providerOrderCode = data.orderCode || data.order_code;
    const amount = data.amount;
    const currency = data.currency ? String(data.currency).toUpperCase() : 'VND';

    logger.info(`[PAYOS_WEBHOOK] received providerOrderCode=${providerOrderCode || 'missing'} amount=${amount ?? 'missing'} currency=${currency} code=${data.code || payload.code || 'missing'} hasSignature=${Boolean(payload.signature)}`);

    if (!providerOrderCode) {
      logger.warn('[PAYOS_WEBHOOK] suspicious callback missing orderCode');
      throw new AppError('Missing PayOS orderCode', 400, ErrorCodes.INVALID_INPUT);
    }

    if (Number(providerOrderCode) === 123) {
      logger.info('[PAYOS_WEBHOOK] acknowledged PayOS webhook ping orderCode=123');
      return { ok: true, ping: true };
    }

    const paymentOrder = await paymentsRepository.findPaymentOrderByProviderCode(providerOrderCode);
    if (!paymentOrder) {
      logger.warn(`[PAYOS_WEBHOOK] payment order not found providerOrderCode=${providerOrderCode}`);
      throw new AppError('Payment order not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    let candidateChecksumKeys = [];
    if (paymentOrder.payment_owner_type === 'PLATFORM') {
      if (env.PLATFORM_PAYOS_CHECKSUM_KEY) {
        candidateChecksumKeys.push(env.PLATFORM_PAYOS_CHECKSUM_KEY);
      }
    } else if (paymentOrder.payment_channel_id) {
      candidateChecksumKeys = await organizerPaymentsService.getCandidateChecksumKeys({
        channelId: paymentOrder.payment_channel_id,
        channelType: 'INBOUND',
        preferredVersion: paymentOrder.payment_channel_version || paymentOrder.channel_config_version || null,
      });
    } else if (paymentOrder.checksum_key_encrypted && paymentOrder.organizer_id) {
      if (fieldCrypto.isEncrypted(paymentOrder.checksum_key_encrypted)) {
        try {
          candidateChecksumKeys.push(
            fieldCrypto.decrypt(paymentOrder.checksum_key_encrypted, paymentOrder.organizer_id, 'payos_checksum_key', { allowLegacy: true })
          );
        } catch (err) {
          logger.error(`[PAYOS_WEBHOOK] Failed to decrypt checksum key for order ${providerOrderCode}`);
          throw new AppError('Không thể giải mã khóa xác thực webhook.', 500, 'CREDENTIALS_DECRYPTION_FAILED');
        }
      } else {
        candidateChecksumKeys.push(paymentOrder.checksum_key_encrypted);
      }
    }

    const signatureValid = candidateChecksumKeys.some((key) => payosClient.verifyWebhookData(data, payload.signature, key));
    if (!signatureValid) {
      logger.warn(`[PAYOS_WEBHOOK] SUSPICIOUS_CALLBACK invalid signature providerOrderCode=${providerOrderCode}`);
      throw new AppError('Invalid PayOS webhook signature', 400, ErrorCodes.INVALID_INPUT);
    }

    if (currency !== 'VND') {
      logger.warn(`[PAYOS_WEBHOOK] SUSPICIOUS_CALLBACK currency mismatch providerOrderCode=${providerOrderCode} currency=${currency}`);
      throw new AppError('Invalid payment currency', 400, ErrorCodes.INVALID_INPUT);
    }

    const statusCode = data.code || payload.code;
    const rawStatus = String(data.status || '').toUpperCase();
    if ((statusCode && statusCode !== '00') || (rawStatus && !['PAID', 'SUCCEEDED', 'SUCCESS', 'COMPLETED'].includes(rawStatus))) {
      logger.info(`[PAYOS_WEBHOOK] ignored non-paid status providerOrderCode=${providerOrderCode} statusCode=${statusCode} status=${rawStatus}`);
      return { ok: true, ignored: true };
    }

    if (Number(paymentOrder.amount) !== Number(amount)) {
      logger.warn(`[PAYOS_WEBHOOK] SUSPICIOUS_CALLBACK amount mismatch providerOrderCode=${providerOrderCode} expected=${paymentOrder.amount} got=${amount}`);
      throw new AppError('Số tiền thanh toán không hợp lệ.', 400, ErrorCodes.INVALID_INPUT);
    }

    await this.confirmAndNotify({
      providerOrderCode,
      amount,
      transactionId: data.reference || data.transactionId || data.transaction_id,
      rawPayload: payload,
    });

    logger.info(`[PAYOS_WEBHOOK] processed providerOrderCode=${providerOrderCode}`);

    return { ok: true };
  }

  async _resolvePayosChannelForSync(paymentOrder) {
    if (paymentOrder.payment_owner_type === 'PLATFORM') {
      if (!env.PLATFORM_PAYOS_CLIENT_ID || !env.PLATFORM_PAYOS_API_KEY) {
        throw new AppError('Kênh thanh toán nền tảng chưa được cấu hình.', 500, ErrorCodes.PAYMENT_PROVIDER_ERROR);
      }
      return {
        client_id: env.PLATFORM_PAYOS_CLIENT_ID,
        api_key: env.PLATFORM_PAYOS_API_KEY,
        api_key_encrypted: env.PLATFORM_PAYOS_API_KEY,
        checksum_key: env.PLATFORM_PAYOS_CHECKSUM_KEY,
      };
    }

    const creds = await organizerPaymentsService.getDecryptedCredentialsByVersion({
      organizerId: paymentOrder.organizer_id,
      channelId: paymentOrder.payment_channel_id || null,
      channelType: 'INBOUND',
      version: paymentOrder.payment_channel_version || null,
    });
    if (!creds?.clientId || !creds?.apiKey) {
      throw new AppError('Không tìm thấy thông tin kênh thanh toán hợp lệ để đối soát.', 400, 'ORGANIZER_PAYMENT_CHANNEL_NOT_READY');
    }
    return {
      client_id: creds.clientId,
      api_key: creds.apiKey,
      api_key_encrypted: creds.apiKey,
      checksum_key: creds.checksumKey,
    };
  }

  async syncTicketOrderFromPayos(orderId, userId) {
    const paymentOrder = await paymentsRepository.findLatestPaymentOrderWithChannelByOrderId(orderId, userId);
    if (!paymentOrder || (paymentOrder.status !== 'PENDING' && paymentOrder.status !== 'EXPIRED')) {
      return null;
    }

    const channelForPayos = await this._resolvePayosChannelForSync(paymentOrder);

    const paymentData = await payosClient.getPaymentLinkInformation({
      channel: channelForPayos,
      providerOrderCode: paymentOrder.provider_order_code,
    });

    if (!isPayosPaid(paymentData, paymentOrder)) {
      return paymentData;
    }

    const paidAmount = Number(paymentData.amountPaid ?? paymentData.paidAmount ?? paymentData.amount ?? 0);
    await this.confirmAndNotify({
      providerOrderCode: paymentOrder.provider_order_code,
      amount: paidAmount,
      transactionId:
        paymentData.reference ||
        paymentData.transactionId ||
        paymentData.transaction_id ||
        paymentData.transactions?.[0]?.reference ||
        String(paymentOrder.provider_order_code),
      rawPayload: { source: 'payos_status_sync', data: paymentData },
    });

    return paymentData;
  }

  async syncTicketOrderFromPayosAnyUser(orderId) {
    const paymentOrder = await paymentsRepository.findLatestPaymentOrderWithChannelByOrderIdAnyUser(orderId);
    if (!paymentOrder || (paymentOrder.status !== 'PENDING' && paymentOrder.status !== 'EXPIRED')) {
      return null;
    }

    const channelForPayos = await this._resolvePayosChannelForSync(paymentOrder);

    const paymentData = await payosClient.getPaymentLinkInformation({
      channel: channelForPayos,
      providerOrderCode: paymentOrder.provider_order_code,
    });

    if (!isPayosPaid(paymentData, paymentOrder)) {
      return paymentData;
    }

    const paidAmount = Number(paymentData.amountPaid ?? paymentData.paidAmount ?? paymentData.amount ?? 0);
    await this.confirmAndNotify({
      providerOrderCode: paymentOrder.provider_order_code,
      amount: paidAmount,
      transactionId:
        paymentData.reference ||
        paymentData.transactionId ||
        paymentData.transaction_id ||
        paymentData.transactions?.[0]?.reference ||
        String(paymentOrder.provider_order_code),
      rawPayload: { source: 'staff_direct_payos_status_sync', data: paymentData },
    });

    return paymentData;
  }
}

module.exports = new PaymentsService();
