const { createClient } = require('@libsql/client');

if (!process.env.TURSO_DELETED_DB_URL || !process.env.TURSO_DELETED_DB_TOKEN) {
  throw new Error('TURSO_DELETED_DB_URL and TURSO_DELETED_DB_TOKEN must be configured.');
}

const deletedDb = createClient({
  url: process.env.TURSO_DELETED_DB_URL,
  authToken: process.env.TURSO_DELETED_DB_TOKEN
});

async function initializeDeletedDatabase() {
  await deletedDb.execute(`
    CREATE TABLE IF NOT EXISTS deleted_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_user_id INTEGER,
      username TEXT,
      email TEXT,
      role TEXT,
      password_hash TEXT,
      deleted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      deleted_by TEXT
    )
  `);
}

module.exports = { deletedDb, initializeDeletedDatabase };
