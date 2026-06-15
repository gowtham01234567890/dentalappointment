// Data-protection / consent configuration (DPDP / GDPR alignment).
// Bump CONSENT_VERSION whenever the consent wording materially changes so
// stored consent records remain auditable against the exact text shown.
module.exports = {
  CONSENT_VERSION: '1.0',
  CONSENT_TEXT:
    'I consent to this clinic collecting and processing my personal and health ' +
    'information for the purpose of booking and managing my dental appointments, ' +
    'in accordance with the Privacy Policy.',
  // Cancelled / no-show appointment records older than this are anonymised
  // by the retention job (DPDP/GDPR data-minimisation).
  RETENTION_DAYS: parseInt(process.env.RETENTION_DAYS, 10) || 90,
};
