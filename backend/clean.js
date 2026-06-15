const mongoose = require('mongoose');

mongoose.connect('mongodb://127.0.0.1:27017/dental_saas')
  .then(async () => {
    const Center = require('./models/Center');
    const centers = await Center.find({});
    console.log('Centers before update:');
    centers.forEach(c => console.log(c._id, 'customDomain:', c.customDomain));
    
    for (let c of centers) {
      if (c.customDomain === '' || c.customDomain === null) {
        await Center.collection.updateOne({ _id: c._id }, { $unset: { customDomain: 1 } });
      }
    }
    
    console.log('Fixed existing empty strings.');
    process.exit(0);
  })
  .catch(console.error);
