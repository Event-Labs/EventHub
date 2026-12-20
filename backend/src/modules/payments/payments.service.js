const AppError = require('../../core/errors/AppError');
const ErrorCodes = require('../../core/errors/errorCodes');
const env = require('../../config/env');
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
  return paidStatuses.has(status) || amountPaid >= Number(paymentOrder.amount || 0);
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
    if (!channel) {
      if (env.PLATFORM_PAYOS_CLIENT_ID && env.PLATFORM_PAYOS_API_KEY && env.PLATFORM_PAYOS_CHECKSUM_KEY) {
        return {
          organizer_id: null,
          provider: 'PAYOS',
          client_id: env.PLATFORM_PAYOS_CLIENT_ID,
          api_key_encrypted: env.PLATFORM_PAYOS_API_KEY,
          checksum_key_encrypted: env.PLATFORM_PAYOS_CHECKSUM_KEY,
          status: 'ACTIVE',
          is_default: true,
        };
      }
      throw new AppError(
        'Ban tổ chức sự kiện chưa thiết lập kênh thanh toán PayOS.',
        400,
        ErrorCodes.ORDER_INVALID_ITEMS,
      );
    }
    return channel;
  }

  async createTicketOrderPayosLink({ paymentOrder, channel, orderItems, returnUrl, cancelUrl }) {
    let resolvedChannel = channel;
    const organizerId = channel?.organizer_id || paymentOrder?.organizer_id;
    if (organizerId) {
      try {
        const creds = await organizerPaymentsService.getDecryptedCredentials(organizerId);
        if (creds) {
          resolvedChannel = {
            client_id: creds.clientId,
            api_key_encrypted: creds.apiKey,
            checksum_key_encrypted: creds.checksumKey,
          };
        }
      } catch (err) {
        logger.error(`[PAYMENT_LINK] Failed to load decrypted credentials for organizer ${organizerId}: ${err.message}`);
      }
    }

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

    const paymentOrder = await paymentsRepository.findPaymentOrderByProviderCode(providerOrderCode);
    if (!paymentOrder) {
      logger.warn(`[PAYOS_WEBHOOK] payment order not found providerOrderCode=${providerOrderCode}`);
      throw new AppError('Payment order not found', 404, ErrorCodes.RESOURCE_NOT_FOUND);
    }

    let checksumKey = paymentOrder.checksum_key_encrypted;
    const organizerId = paymentOrder.organizer_id;
    if (checksumKey && organizerId && fieldCrypto.isEncrypted(checksumKey)) {
      try {
        checksumKey = fieldCrypto.decrypt(checksumKey, organizerId, 'payos_checksum_key', { allowLegacy: true });
      } catch (err) {
        logger.error(`[PAYOS_WEBHOOK] Failed to decrypt checksum key for order ${providerOrderCode}: ${err.message}`);
      }
    }

    if (!payosClient.verifyWebhookData(data, payload.signature, checksumKey)) {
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

  async syncTicketOrderFromPayos(orderId, userId) {
    const paymentOrder = await paymentsRepository.findLatestPaymentOrderWithChannelByOrderId(orderId, userId);
    if (!paymentOrder || (paymentOrder.status !== 'PENDING' && paymentOrder.status !== 'EXPIRED')) {
      return null;
    }

    let channelForPayos = paymentOrder;
    const organizerId = paymentOrder.organizer_id;
    if (organizerId) {
      try {
        const creds = await organizerPaymentsService.getDecryptedCredentials(organizerId);
        if (creds) {
          channelForPayos = {
            client_id: creds.clientId,
            api_key: creds.apiKey,
            api_key_encrypted: creds.apiKey,
            checksum_key: creds.checksumKey,
          };
        }
      } catch (err) {
        logger.error(`[PAYMENT_SYNC] Failed to get decrypted credentials for organizer ${organizerId}: ${err.message}`);
      }
    }

    if (!channelForPayos?.client_id && env.PLATFORM_PAYOS_CLIENT_ID) {
      channelForPayos = {
        client_id: env.PLATFORM_PAYOS_CLIENT_ID,
        api_key: env.PLATFORM_PAYOS_API_KEY,
        api_key_encrypted: env.PLATFORM_PAYOS_API_KEY,
        checksum_key: env.PLATFORM_PAYOS_CHECKSUM_KEY,
      };
    }

    const paymentData = await payosClient.getPaymentLinkInformation({
      channel: channelForPayos,
      providerOrderCode: paymentOrder.provider_order_code,
    });

    if (!isPayosPaid(paymentData, paymentOrder)) {
      return paymentData;
    }

    await this.confirmAndNotify({
      providerOrderCode: paymentOrder.provider_order_code,
      amount: paymentData.amount || paymentData.amountPaid || paymentOrder.amount,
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

    let channelForPayos = paymentOrder;
    const organizerId = paymentOrder.organizer_id;
    if (organizerId) {
      try {
        const creds = await organizerPaymentsService.getDecryptedCredentials(organizerId);
        if (creds) {
          channelForPayos = {
            client_id: creds.clientId,
            api_key: creds.apiKey,
            api_key_encrypted: creds.apiKey,
            checksum_key: creds.checksumKey,
          };
        }
      } catch (err) {
        logger.error(`[PAYMENT_SYNC_ANY] Failed to get decrypted credentials for organizer ${organizerId}: ${err.message}`);
      }
    }

    if (!channelForPayos?.client_id && env.PLATFORM_PAYOS_CLIENT_ID) {
      channelForPayos = {
        client_id: env.PLATFORM_PAYOS_CLIENT_ID,
        api_key: env.PLATFORM_PAYOS_API_KEY,
        api_key_encrypted: env.PLATFORM_PAYOS_API_KEY,
        checksum_key: env.PLATFORM_PAYOS_CHECKSUM_KEY,
      };
    }

    const paymentData = await payosClient.getPaymentLinkInformation({
      channel: channelForPayos,
      providerOrderCode: paymentOrder.provider_order_code,
    });

    if (!isPayosPaid(paymentData, paymentOrder)) {
      return paymentData;
    }

    await this.confirmAndNotify({
      providerOrderCode: paymentOrder.provider_order_code,
      amount: paymentData.amount || paymentData.amountPaid || paymentOrder.amount,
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
