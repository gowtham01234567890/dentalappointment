const mongoose = require('mongoose');

const CenterSchema = new mongoose.Schema({
  name: { type: String, required: true },
  slug: { type: String, unique: true, sparse: true },
  address: { type: String },
  admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  contactPhone: { type: String },
  contactEmail: { type: String },
  timezone: { type: String, default: 'Asia/Kolkata' },
  upiId: { type: String, trim: true },   // clinic's UPI VPA for fee-free direct payments (e.g. clinic@okbank)
  upiName: { type: String, trim: true }  // payee name shown in the UPI app (defaults to clinic name)
}, { timestamps: true });

module.exports = mongoose.model('Center', CenterSchema);
