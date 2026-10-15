// database/deletedDb.js
const Database = require('better-sqlite3');
const path = require('path');

// Secondary isolated database for deleted user archives
const deletedDbPath = path.join(__dirname, 'deleted_users.sqlite');
const deletedDb = new Database(deletedDbPath);

deletedDb.exec(`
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

module.exports = { deletedDb };