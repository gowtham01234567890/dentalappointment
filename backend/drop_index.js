const mongoose = require('mongoose');

mongoose.connect('mongodb://127.0.0.1:27017/dental_saas')
  .then(async () => {
    const db = mongoose.connection.db;
    
    console.log('Dropping old indexes...');
    try {
      await db.collection('centers').dropIndex('subdomain_1');
      console.log('Dropped subdomain_1 index');
    } catch (e) {
      console.log('subdomain_1 not found or already dropped');
    }
    
    process.exit(0);
  })
  .catch(console.error);
