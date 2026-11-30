const clients = new Map();

function addClient(userId, res) {
  const key = String(userId);
  const current = clients.get(key) || new Set();
  current.add(res);
  clients.set(key, current);

  res.on('close', () => {
    current.delete(res);
    if (current.size === 0) clients.delete(key);
  });
}

function writeEvent(res, chunk) {
  try {
    if (res.writableEnded || res.destroyed) return false;
    res.write(chunk);
    res.flush?.();
    return true;
  } catch {
    return false;
  }
}

function sendToUser(userId, eventName, payload) {
  const key = String(userId);
  const current = clients.get(key);
  if (!current) return;

  const message = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of current) {
    if (!writeEvent(res, message)) {
      current.delete(res);
    }
  }
  if (current.size === 0) clients.delete(key);
}

function heartbeat() {
  for (const [key, current] of clients.entries()) {
    for (const res of current) {
      if (!writeEvent(res, 'event: ping\ndata: {}\n\n')) {
        current.delete(res);
      }
    }
    if (current.size === 0) clients.delete(key);
  }
}

setInterval(heartbeat, 30000).unref();

module.exports = {
  addClient,
  sendToUser,
};
