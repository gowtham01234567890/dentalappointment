const crypto = require('crypto');
const Webhook = require('../models/Webhook');

const fireWebhooks = async (centerId, eventName, payload) => {
  const webhooks = await Webhook.find({
    center: centerId,
    isActive: true,
    events: eventName
  });

  for (const wh of webhooks) {
    const body = JSON.stringify({
      event: eventName,
      timestamp: new Date().toISOString(),
      data: payload
    });

    const signature = wh.secret
      ? crypto.createHmac('sha256', wh.secret).update(body).digest('hex')
      : null;

    const headers = {
      'Content-Type': 'application/json',
      'X-ToothSync-Event': eventName,
      ...(signature && { 'X-ToothSync-Signature': `sha256=${signature}` })
    };

    try {
      const res = await fetch(wh.url, { method: 'POST', headers, body });
      await Webhook.findByIdAndUpdate(wh._id, {
        lastTriggeredAt: new Date(),
        lastStatus: res.status
      });
    } catch (err) {
      console.error(`Webhook delivery failed to ${wh.url}:`, err.message);
      await Webhook.findByIdAndUpdate(wh._id, {
        lastTriggeredAt: new Date(),
        lastStatus: 0
      });
    }
  }
};

module.exports = { fireWebhooks };
