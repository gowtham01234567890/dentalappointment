const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const Subscription = require('../models/Subscription');
const Center = require('../models/Center');
const { protect } = require('../middleware/authMiddleware');

const adminOnly = (req, res, next) => {
  if (req.user && req.user.role === 'ADMIN') return next();
  res.status(403).json({ message: 'Admin only' });
};

const getRazorpay = () => {
  if (!process.env.RAZORPAY_KEY_ID) throw new Error('Razorpay not configured');
  const Razorpay = require('razorpay');
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
};

// GET /api/billing/status
router.get('/status', protect, adminOnly, async (req, res) => {
  try {
    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'No clinic found' });

    let sub = await Subscription.findOne({ center: center._id });
    if (!sub) {
      // Auto-create trial subscription if missing (safety net)
      const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      sub = await Subscription.create({ center: center._id, plan: 'free', status: 'trialing', trialEndsAt });
    }

    const now = new Date();
    const trialDaysLeft = sub.status === 'trialing' && sub.trialEndsAt
      ? Math.max(0, Math.ceil((sub.trialEndsAt - now) / (1000 * 60 * 60 * 24)))
      : null;

    // Auto-expire trial
    if (sub.status === 'trialing' && sub.trialEndsAt && sub.trialEndsAt < now) {
      sub.status = 'past_due';
      await sub.save();
    }

    res.json({
      plan: sub.plan,
      status: sub.status,
      trialDaysLeft,
      trialEndsAt: sub.trialEndsAt,
      currentPeriodEnd: sub.currentPeriodEnd,
      razorpaySubscriptionId: sub.razorpaySubscriptionId,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/billing/create-subscription
router.post('/create-subscription', protect, adminOnly, async (req, res) => {
  try {
    if (!process.env.RAZORPAY_PLAN_ID) {
      return res.status(503).json({ message: 'Billing not yet configured. Contact support.' });
    }

    const center = await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'No clinic found' });

    const sub = await Subscription.findOne({ center: center._id });
    if (sub?.status === 'active') {
      return res.status(409).json({ message: 'Already on an active plan.' });
    }

    const razorpay = getRazorpay();
    const rzpSub = await razorpay.subscriptions.create({
      plan_id: process.env.RAZORPAY_PLAN_ID,
      customer_notify: 1,
      total_count: 12,
      notes: { centerId: center._id.toString(), clinicName: center.name },
    });

    if (sub) {
      sub.razorpaySubscriptionId = rzpSub.id;
      sub.status = 'trialing';
      await sub.save();
    } else {
      await Subscription.create({
        center: center._id,
        razorpaySubscriptionId: rzpSub.id,
        status: 'trialing',
      });
    }

    res.json({
      subscriptionId: rzpSub.id,
      keyId: process.env.RAZORPAY_KEY_ID,
      clinicName: center.name,
      email: req.user.email,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/billing/webhook  (Razorpay subscription webhook — no auth middleware)
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;

    if (secret && signature) {
      const expected = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
      if (expected !== signature) return res.status(400).json({ message: 'Invalid signature' });
    }

    const event = JSON.parse(req.body.toString());
    const payload = event.payload?.subscription?.entity;
    if (!payload) return res.json({ received: true });

    const sub = await Subscription.findOne({ razorpaySubscriptionId: payload.id });
    if (!sub) return res.json({ received: true });

    if (event.event === 'subscription.activated') {
      sub.status = 'active';
      sub.plan = 'pro';
      sub.currentPeriodEnd = payload.current_end ? new Date(payload.current_end * 1000) : null;
    } else if (event.event === 'subscription.charged') {
      sub.status = 'active';
      sub.plan = 'pro';
      sub.currentPeriodEnd = payload.current_end ? new Date(payload.current_end * 1000) : null;
    } else if (event.event === 'subscription.cancelled') {
      sub.status = 'cancelled';
      sub.plan = 'free';
    } else if (event.event === 'subscription.halted') {
      sub.status = 'past_due';
    }

    await sub.save();
    res.json({ received: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
