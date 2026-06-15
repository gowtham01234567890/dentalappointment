const mongoose = require('mongoose');

const TenantBrandingSchema = new mongoose.Schema({
  center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true, unique: true },
  logoUrl: { type: String },
  primaryColor: { type: String, default: '#2563eb' },
  accentColor: { type: String, default: '#7c3aed' },
  headerText: { type: String },
  footerText: { type: String },
  showPoweredBy: { type: Boolean, default: true },
  fromName: { type: String },
  fromEmail: { type: String }
}, { timestamps: true });

module.exports = mongoose.model('TenantBranding', TenantBrandingSchema);
