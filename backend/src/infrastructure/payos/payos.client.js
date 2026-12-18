const crypto = require('crypto');

const PAYOS_BASE_URL = process.env.PAYOS_BASE_URL || 'https://api-merchant.payos.vn';

function sortObject(data) {
  return Object.keys(data || {})
    .sort()
    .reduce((acc, key) => {
      const value = data[key];
      if (value !== undefined && value !== null) acc[key] = value;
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

async function createPaymentLink({ channel, order, items, returnUrl, cancelUrl }) {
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
    channel.checksum_key_encrypted,
  );

  const response = await fetch(`${PAYOS_BASE_URL}/v2/payment-requests`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': channel.client_id,
      'x-api-key': channel.api_key_encrypted,
    },
    body: JSON.stringify(body),
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.code !== '00') {
    const message = json.desc || json.message || 'Unable to create PayOS payment link';
    throw new Error(message);
  }

  return json.data || {};
}

async function getPaymentLinkInformation({ channel, providerOrderCode }) {
  const clientId = channel?.client_id || channel?.clientId;
  const apiKey = channel?.api_key || channel?.apiKey || channel?.api_key_encrypted;

  const response = await fetch(`${PAYOS_BASE_URL}/v2/payment-requests/${providerOrderCode}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': clientId,
      'x-api-key': apiKey,
    },
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.code !== '00') {
    const message = json.desc || json.message || 'Unable to fetch PayOS payment status';
    throw new Error(message);
  }

  return json.data || {};
}

async function cancelPaymentLink({ channel, providerOrderCode, cancellationReason }) {
  const clientId = channel?.client_id || channel?.clientId;
  const apiKey = channel?.api_key || channel?.apiKey || channel?.api_key_encrypted;

  const response = await fetch(`${PAYOS_BASE_URL}/v2/payment-requests/${providerOrderCode}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': clientId,
      'x-api-key': apiKey,
    },
    body: JSON.stringify({ cancellationReason: cancellationReason || 'Order cancelled' }),
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.code !== '00') {
    const message = json.desc || json.message || 'Unable to cancel PayOS payment link';
    throw new Error(message);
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
