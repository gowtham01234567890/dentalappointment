const mongoose = require('mongoose');

const SubscriptionSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true, unique: true },
  plan: { type: String, enum: ['free', 'pro'], default: 'free' },
  status: { type: String, enum: ['trialing', 'active', 'past_due', 'cancelled'], default: 'trialing' },
  trialEndsAt: { type: Date },
  currentPeriodEnd: { type: Date },
  razorpaySubscriptionId: { type: String },
  razorpayCustomerId: { type: String },
}, { timestamps: true });

module.exports = mongoose.model('Subscription', SubscriptionSchema);
