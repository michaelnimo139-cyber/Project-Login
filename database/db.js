/**
 * Database Module (SQLite with node:sqlite)
 * Provides persistent storage for:
 *  - Registered users, hashed passwords, and medical roles (admin, doctor, nurse, patient)
 *  - Pending two-factor authentication tokens (hashed OTPs with expiration)
 *  - Active user sessions with role information
 *  - Security audit logs
 *  - Hospital entities: patients, appointments, and medical records
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('../utils/crypto');
const logger = require('../utils/logger');

const DB_DIR = path.join(__dirname);
if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

const DB_PATH = path.join(DB_DIR, 'database.sqlite');
const db = new DatabaseSync(DB_PATH);

// Enable foreign key constraints and WAL mode
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

// Initialize tables
function initializeDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'patient' CHECK(role IN ('admin', 'doctor', 'nurse', 'patient')),
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'locked'))
    );

    CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT,
      date_of_birth TEXT,
      blood_group TEXT,
      allergies TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      appointment_date TEXT NOT NULL,
      status TEXT CHECK(status IN ('Scheduled', 'Completed', 'Cancelled')) DEFAULT 'Scheduled',
      notes TEXT,
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS medical_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      diagnosis TEXT NOT NULL,
      prescription TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS pending_2fa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      temp_token TEXT UNIQUE NOT NULL,
      hashed_otp TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts_remaining INTEGER DEFAULT 3,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_token TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      user_agent TEXT,
      ip_address TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT,
      event_type TEXT NOT NULL,
      ip_address TEXT,
      status TEXT NOT NULL,
      details TEXT,
      timestamp TEXT DEFAULT (datetime('now'))
    );
  `);

  logger.setDatabase(db);
}

/**
 * Seeds default administrator, doctor, and standard patient accounts if they do not already exist.
 */
async function seedDefaultUsers() {
  // Check if admin user exists
  const findAdmin = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?');
  const existingAdmin = findAdmin.get('michaelnimo139', 'michaelnimo139@gmail.com');

  if (!existingAdmin) {
    console.log('[SEED] Seeding default administrator account...');
    const adminPasswordHash = await hashPassword('nimo@139');
    const insertAdmin = db.prepare(`
      INSERT INTO users (username, email, password_hash, role)
      VALUES (?, ?, ?, 'admin')
    `);
    insertAdmin.run('michaelnimo139', 'michaelnimo139@gmail.com', adminPasswordHash);
    console.log('[SEED] Administrator account created: michaelnimo139@gmail.com (Role: admin)');
  }

  // Check if a sample doctor account exists
  const existingDoctor = findAdmin.get('dr_smith', 'smith@hospital.com');
  if (!existingDoctor) {
    console.log('[SEED] Seeding default doctor account...');
    const docPasswordHash = await hashPassword('DoctorPass@2026');
    const insertDoc = db.prepare(`
      INSERT INTO users (username, email, password_hash, role)
      VALUES (?, ?, ?, 'doctor')
    `);
    insertDoc.run('dr_smith', 'smith@hospital.com', docPasswordHash);
    console.log('[SEED] Doctor account created: smith@hospital.com (Role: doctor)');
  }

  // Check if a normal patient user exists
  const existingPatient = findAdmin.get('student_user', 'student@example.com');
  if (!existingPatient) {
    console.log('[SEED] Seeding default patient account...');
    const userPasswordHash = await hashPassword('UserPass@2026');
    const insertPatient = db.prepare(`
      INSERT INTO users (username, email, password_hash, role)
      VALUES (?, ?, ?, 'patient')
    `);
    const patientUserId = insertPatient.run('student_user', 'student@example.com', userPasswordHash).lastInsertRowid;
    
    // Also create a corresponding patient profile record
    db.prepare(`
      INSERT INTO patients (user_id, phone, date_of_birth, blood_group, allergies)
      VALUES (?, ?, ?, ?, ?)
    `).run(patientUserId, '+233500000000', '2000-01-01', 'O+', 'None');

    console.log('[SEED] Patient account created: student_user (Role: patient)');
  }
}

// User repository helper methods
const usersRepo = {
  findById: (id) => {
    return db.prepare('SELECT id, username, email, role, created_at, last_login, status FROM users WHERE id = ?').get(id);
  },

  findByLoginIdentifier: (identifier) => {
    const clean = identifier.trim().toLowerCase();
    const stmt = db.prepare(`
      SELECT * FROM users 
      WHERE LOWER(username) = ? 
         OR LOWER(email) = ? 
         OR LOWER(email) = ?
         OR (LOWER(email) LIKE ? AND ? NOT LIKE '%@%')
    `);
    return stmt.get(clean, clean, clean + '.com', clean + '%', clean);
  },

  findByUsernameOrEmail: (username, email) => {
    const stmt = db.prepare('SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?');
    return stmt.get(username.trim().toLowerCase(), email.trim().toLowerCase());
  },

  createUser: (username, email, passwordHash, role = 'patient') => {
    const stmt = db.prepare(`
      INSERT INTO users (username, email, password_hash, role)
      VALUES (?, ?, ?, ?)
    `);
    const info = stmt.run(username.trim(), email.trim().toLowerCase(), passwordHash, role);
    
    // If the created user is a patient, automatically create their patient profile link
    if (role === 'patient') {
      db.prepare('INSERT INTO patients (user_id) VALUES (?)').run(info.lastInsertRowid);
    }

    return info.lastInsertRowid;
  },

  updateLastLogin: (userId) => {
    const stmt = db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?");
    stmt.run(userId);
  },

  getAllUsers: () => {
    return db.prepare(`
      SELECT id, username, email, role, created_at, last_login, status 
      FROM users 
      ORDER BY id ASC
    `).all();
  },

  updateUserRole: (userId, newRole) => {
    const stmt = db.prepare('UPDATE users SET role = ? WHERE id = ?');
    return stmt.run(newRole, userId);
  },

  updateUserStatus: (userId, status) => {
    const stmt = db.prepare('UPDATE users SET status = ? WHERE id = ?');
    return stmt.run(status, userId);
  }
};

// 2FA repository helper methods
const twoFactorRepo = {
  createPending2FA: (userId, tempToken, hashedOtp, expiryMs) => {
    db.prepare('DELETE FROM pending_2fa WHERE user_id = ?').run(userId);

    const stmt = db.prepare(`
      INSERT INTO pending_2fa (user_id, temp_token, hashed_otp, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(userId, tempToken, hashedOtp, Date.now() + expiryMs, Date.now());
  },

  findPendingByToken: (tempToken) => {
    return db.prepare('SELECT * FROM pending_2fa WHERE temp_token = ?').get(tempToken);
  },

  decrementAttempts: (tempToken) => {
    const stmt = db.prepare('UPDATE pending_2fa SET attempts_remaining = attempts_remaining - 1 WHERE temp_token = ?');
    stmt.run(tempToken);
    return db.prepare('SELECT attempts_remaining FROM pending_2fa WHERE temp_token = ?').get(tempToken);
  },

  deletePending: (tempToken) => {
    db.prepare('DELETE FROM pending_2fa WHERE temp_token = ?').run(tempToken);
  },

  cleanupExpired: () => {
    db.prepare('DELETE FROM pending_2fa WHERE expires_at < ?').run(Date.now());
  }
};

// Sessions repository helper methods
const sessionsRepo = {
  createSession: (token, userId, role, maxAgeMs, userAgent = '', ip = '') => {
    const stmt = db.prepare(`
      INSERT INTO sessions (session_token, user_id, role, expires_at, created_at, user_agent, ip_address)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(token, userId, role, Date.now() + maxAgeMs, Date.now(), userAgent, ip);
  },

  findSession: (token) => {
    const now = Date.now();
    const stmt = db.prepare(`
      SELECT s.*, u.username, u.email, u.status 
      FROM sessions s
      JOIN users u ON s.user_id = u.id
      WHERE s.session_token = ? AND s.expires_at > ?
    `);
    return stmt.get(token, now);
  },

  deleteSession: (token) => {
    db.prepare('DELETE FROM sessions WHERE session_token = ?').run(token);
  },

  deleteUserSessions: (userId) => {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  },

  cleanupExpired: () => {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  }
};

// Audit logs repository
const auditLogsRepo = {
  getRecentLogs: (limit = 50) => {
    return db.prepare(`
      SELECT * FROM audit_logs 
      ORDER BY id DESC 
      LIMIT ?
    `).all(limit);
  },

  getUserLogs: (userId, limit = 20) => {
    return db.prepare(`
      SELECT * FROM audit_logs 
      WHERE user_id = ? 
      ORDER BY id DESC 
      LIMIT ?
    `).all(userId, limit);
  }
};

module.exports = {
  db,
  initializeDatabase,
  seedDefaultUsers,
  usersRepo,
  twoFactorRepo,
  sessionsRepo,
  auditLogsRepo
};