// Generates short, human-readable, globally-unique patient IDs like "PT-7K3M9Q".
// Uses an unambiguous alphabet (no 0/O/1/I/L) so IDs are easy to read aloud.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomCode(len = 6) {
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return out;
}

// Returns a patient ID not currently used by any user.
async function generateUniquePatientId() {
  const User = require('../models/User');
  for (let i = 0; i < 12; i++) {
    const id = 'PT-' + randomCode(6);
    if (!(await User.findOne({ patientId: id }).lean())) return id;
  }
  // Extremely unlikely fallback: timestamp-based, still unique.
  return 'PT-' + Date.now().toString(36).toUpperCase();
}

// Ensures a PATIENT user has a patientId, assigning + saving one if missing.
// Safe to call on every login; returns the id (or undefined for non-patients).
async function ensurePatientId(user) {
  if (!user || user.role !== 'PATIENT') return undefined;
  if (user.patientId) return user.patientId;
  user.patientId = await generateUniquePatientId();
  await user.save({ validateBeforeSave: false });
  return user.patientId;
}

module.exports = { generateUniquePatientId, ensurePatientId };
