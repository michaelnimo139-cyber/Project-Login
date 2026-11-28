require('dotenv').config();
const { deletedDb, initializeDeletedDatabase } = require('./deletedDb');

async function initialize() {
  try {
    await initializeDeletedDatabase();
    console.log('Turso deleted-users archive initialized successfully.');
  } finally {
    await deletedDb.close();
  }
}

initialize().catch(err => {
  console.error('Failed to initialize deleted-users archive:', err);
  process.exitCode = 1;
});
