const crypto = require('crypto');

const getPayosBaseUrl = () => (process.env.PAYOS_BASE_URL || 'https://api-merchant.payos.vn').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = 12000;

function sortObject(data) {
  return Object.keys(data || {})
    .sort()
    .reduce((acc, key) => {
      const value = data[key];
      acc[key] = value === undefined || value === null ? '' : value;
      return acc;
    }, {});
}

function createSignature(data, checksumKey) {
  const raw = Object.entries(sortObject(data))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  return crypto.createHmac('sha256', checksumKey).update(raw).digest('hex');
}

function verifyWebhookData(data, signature, checksumKey) {
  if (!data || !signature || !checksumKey) return false;
  const expected = createSignature(data, checksumKey);
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function resolveChannelCreds(channel) {
  return {
    clientId: channel?.client_id || channel?.clientId,
    apiKey: channel?.api_key || channel?.apiKey || channel?.api_key_encrypted,
    checksumKey: channel?.checksum_key || channel?.checksumKey || channel?.checksum_key_encrypted,
  };
}

function buildPayosError(fallbackMsg, response, json) {
  const message = json?.desc || json?.message || fallbackMsg;
  const err = new Error(message);
  err.statusCode = response?.status || 500;
  err.payosCode = json?.code ? String(json.code) : null;
  err.payosDesc = json?.desc || null;
  return err;
}

async function createPaymentLink({ channel, order, items, returnUrl, cancelUrl }) {
  const { clientId, apiKey, checksumKey } = resolveChannelCreds(channel);
  const body = {
    orderCode: Number(order.provider_order_code),
    amount: Number(order.amount),
    description: order.description,
    returnUrl,
    cancelUrl,
    items: items.map((item) => ({
      name: item.name,
      quantity: Number(item.quantity),
      price: Number(item.price),
    })),
    expiredAt: Math.floor(new Date(order.expired_at).getTime() / 1000),
  };

  body.signature = createSignature(
    {
      amount: body.amount,
      cancelUrl: body.cancelUrl,
      description: body.description,
      orderCode: body.orderCode,
      returnUrl: body.returnUrl,
    },
    checksumKey,
  );

  const response = await fetch(`${getPayosBaseUrl()}/v2/payment-requests`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': clientId,
      'x-api-key': apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.code !== '00') {
    throw buildPayosError('Unable to create PayOS payment link', response, json);
  }

  return json.data || {};
}

async function getPaymentLinkInformation({ channel, providerOrderCode }) {
  const { clientId, apiKey } = resolveChannelCreds(channel);

  const response = await fetch(`${getPayosBaseUrl()}/v2/payment-requests/${providerOrderCode}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': clientId,
      'x-api-key': apiKey,
    },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.code !== '00') {
    throw buildPayosError('Unable to fetch PayOS payment status', response, json);
  }

  return json.data || {};
}

async function cancelPaymentLink({ channel, providerOrderCode, cancellationReason }) {
  const { clientId, apiKey } = resolveChannelCreds(channel);

  const response = await fetch(`${getPayosBaseUrl()}/v2/payment-requests/${providerOrderCode}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': clientId,
      'x-api-key': apiKey,
    },
    body: JSON.stringify({ cancellationReason: cancellationReason || 'Order cancelled' }),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.code !== '00') {
    throw buildPayosError('Unable to cancel PayOS payment link', response, json);
  }

  return json.data || {};
}

module.exports = {
  createSignature,
  createPaymentLink,
  getPaymentLinkInformation,
  cancelPaymentLink,
  verifyWebhookData,
};
