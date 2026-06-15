const ComplianceLog = require('../models/ComplianceLog');

const clientIp = (req) =>
  (req.headers['x-forwarded-for']?.split(',')[0] || req.ip || req.connection?.remoteAddress || '').trim();

// Fire-and-forget audit write. Never throws into the request path.
const log = ({ action, actor, actorEmail, targetType, targetId, ip, detail }) => {
  ComplianceLog.create({ action, actor, actorEmail, targetType, targetId, ip, detail })
    .catch(err => console.error('ComplianceLog error:', err.message));
};

module.exports = { log, clientIp };
