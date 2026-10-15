const Database = require('better-sqlite3');
const path = require('path');

// Define path for the secondary deleted users database
const deletedDbPath = path.join(__dirname, 'deleted_users.sqlite');
const deletedDb = new Database(deletedDbPath);

// Create the deleted users archive table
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

console.log("Secondary deleted_users.sqlite database initialized successfully.");

module.exports = deletedDb;