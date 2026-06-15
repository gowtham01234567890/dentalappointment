const FeatureFlag = require('../models/FeatureFlag');
const Center = require('../models/Center');

const requireFeature = (featureName) => async (req, res, next) => {
  try {
    const center = req.user?.center
      ? await Center.findById(req.user.center)
      : await Center.findOne({ admin: req.user._id });
    if (!center) return res.status(404).json({ message: 'Center not found' });

    const flags = await FeatureFlag.findOne({ center: center._id });
    if (!flags || flags.features[featureName] === false) {
      return res.status(403).json({ message: `Feature '${featureName}' is not enabled for your plan.` });
    }
    next();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = { requireFeature };
