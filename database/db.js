/**
 * Turso database module for users, authentication state, audit logs, and hospital records.
 */

const { createClient } = require('@libsql/client');
const { hashPassword } = require('../utils/crypto');
const logger = require('../utils/logger');

if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
  throw new Error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be configured.');
}

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

async function hasColumn(tableName, columnName) {
  const columns = await db.execute({ sql: `PRAGMA table_info(${tableName})` });
  return columns.rows.some(col => col.name === columnName);
}

async function ensureColumn(tableName, columnName, columnDefinition) {
  const tableExists = await db.execute({
    sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    args: [tableName]
  });
  if (!tableExists.rows.length) return;

  const exists = await hasColumn(tableName, columnName);
  if (!exists) {
    await db.execute({
      sql: `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`
    });
  }
}

async function migrateLegacyPatientProfiles() {
  const table = await db.execute({
    sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'patients'"
  });
  if (!table.rows.length) return;

  const columns = await db.execute({ sql: 'PRAGMA table_info(patients)' });
  const columnNames = columns.rows.map(column => column.name);
  const isLegacySchema = columnNames.includes('user_id') && !columnNames.includes('patient_code');
  if (!isLegacySchema) return;

  const existingProfiles = await db.execute({
    sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'patient_profiles'"
  });
  if (existingProfiles.rows.length) {
    logger.warn('Skipping legacy patients rename because patient_profiles already exists.');
    return;
  }
  await db.execute({ sql: 'ALTER TABLE patients RENAME TO patient_profiles' });
}

async function seedInitialBeds() {
  const existingBeds = await db.execute({ sql: 'SELECT COUNT(*) AS count FROM wards_beds' });
  if (Number(existingBeds.rows[0].count) > 0) return;

  const beds = [
    ['General Ward', 'G-01'], ['General Ward', 'G-02'], ['General Ward', 'G-03'],
    ['General Ward', 'G-04'], ['Emergency Ward', 'E-01'], ['Emergency Ward', 'E-02'],
    ['Emergency Ward', 'E-03'], ['Maternity Ward', 'M-01'], ['Maternity Ward', 'M-02']
  ];

  await withTransaction(async transaction => {
    for (const [wardName, bedNumber] of beds) {
      await transaction.execute({
        sql: `INSERT OR IGNORE INTO wards_beds (ward_name, bed_number, status, updated_at)
              VALUES (?, ?, 'available', CURRENT_TIMESTAMP)`,
        args: [wardName, bedNumber]
      });
    }
  });
}

async function initializeDatabase() {
  await db.execute({ sql: 'PRAGMA foreign_keys = ON' });
  await migrateLegacyPatientProfiles();

  const schemas = [
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'patient' CHECK(role IN ('admin', 'doctor', 'nurse', 'patient')),
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'locked'))
    )`,
    `CREATE TABLE IF NOT EXISTS patient_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT,
      date_of_birth TEXT,
      blood_group TEXT,
      allergies TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      age INTEGER NOT NULL CHECK(age >= 0),
      gender TEXT NOT NULL,
      phone TEXT,
      emergency_contact TEXT,
      insurance_id TEXT,
      chief_complaint TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting_triage'
        CHECK(status IN ('waiting_triage', 'waiting_doctor', 'admitted', 'discharged')),
      triage_priority TEXT NOT NULL DEFAULT 'routine'
        CHECK(triage_priority IN ('routine', 'urgent', 'emergency')),
      assigned_doctor_id INTEGER,
      created_by INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (assigned_doctor_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      appointment_date TEXT NOT NULL,
      status TEXT CHECK(status IN ('Scheduled', 'Completed', 'Cancelled')) DEFAULT 'Scheduled',
      notes TEXT,
      FOREIGN KEY (patient_id) REFERENCES patient_profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS medical_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      diagnosis TEXT NOT NULL,
      prescription TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (patient_id) REFERENCES patient_profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS vitals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      blood_pressure TEXT,
      heart_rate REAL,
      temperature REAL,
      spo2 REAL,
      weight REAL,
      notes TEXT,
      recorded_by INTEGER,
      recorded_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS consultations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER,
      symptoms TEXT NOT NULL,
      diagnosis TEXT NOT NULL,
      treatment_plan TEXT NOT NULL,
      lab_orders TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS prescriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER,
      medication_name TEXT NOT NULL,
      dosage TEXT NOT NULL,
      frequency TEXT NOT NULL,
      duration TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'administered')),
      administered_by INTEGER,
      administered_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (administered_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS wards_beds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ward_name TEXT NOT NULL,
      bed_number TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available', 'occupied')),
      patient_id INTEGER,
      assigned_by INTEGER,
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE (ward_name, bed_number),
      FOREIGN KEY (patient_id) REFERENCES patients(id),
      FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS bed_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bed_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      assigned_by INTEGER,
      assigned_at TEXT DEFAULT (datetime('now')),
      released_at TEXT,
      FOREIGN KEY (bed_id) REFERENCES wards_beds(id),
      FOREIGN KEY (patient_id) REFERENCES patients(id),
      FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS pending_2fa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      temp_token TEXT UNIQUE NOT NULL,
      hashed_otp TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts_remaining INTEGER DEFAULT 3,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_token TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      user_agent TEXT,
      ip_address TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT,
      event_type TEXT NOT NULL,
      ip_address TEXT,
      status TEXT NOT NULL,
      details TEXT,
      timestamp TEXT DEFAULT (datetime('now'))
    )`,
    'CREATE INDEX IF NOT EXISTS idx_patients_queue ON patients(status, triage_priority, created_at)',
    'CREATE INDEX IF NOT EXISTS idx_vitals_patient_recorded ON vitals(patient_id, recorded_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_consultations_patient_created ON consultations(patient_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_prescriptions_patient_status ON prescriptions(patient_id, status)'
  ];

  for (const sql of schemas) {
    await db.execute({ sql });
  }

  const compatibilityColumns = [
    ['users', 'role', "TEXT NOT NULL DEFAULT 'patient'"],
    ['users', 'created_at', "TEXT DEFAULT (datetime('now'))"],
    ['users', 'last_login', 'TEXT'],
    ['users', 'status', "TEXT DEFAULT 'active'"],
    ['patient_profiles', 'date_of_birth', 'TEXT'],
    ['patient_profiles', 'blood_group', 'TEXT'],
    ['patient_profiles', 'allergies', 'TEXT'],
    ['appointments', 'status', "TEXT DEFAULT 'Scheduled'"],
    ['appointments', 'notes', 'TEXT'],
    ['medical_records', 'prescription', 'TEXT'],
    ['medical_records', 'created_at', "TEXT DEFAULT (datetime('now'))"]
  ];
  for (const [tableName, columnName, columnDefinition] of compatibilityColumns) {
    await ensureColumn(tableName, columnName, columnDefinition);
  }

  logger.setDatabase(db);
  await seedInitialBeds();
}

async function withTransaction(callback) {
  const transaction = await db.transaction('write');
  try {
    const result = await callback(transaction);
    await transaction.commit();
    return result;
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
}

async function seedDefaultUsers() {
  const findByLogin = async (username, email) => {
    const result = await db.execute({
      sql: 'SELECT id FROM users WHERE username = ? OR email = ?',
      args: [username, email]
    });
    return result.rows[0];
  };

  const defaults = [
    { username: 'michaelnimo139', email: 'michaelnimo139@gmail.com', role: 'admin', password: 'nimo@139' },
    { username: 'dr_smith', email: 'smith@hospital.com', role: 'doctor', password: 'DoctorPass@2026' },
    { username: 'nurse_mary', email: 'nurse@hospital.com', role: 'nurse', password: 'NursePass@2026' },
    { username: 'student_user', email: 'student@example.com', role: 'patient', password: 'UserPass@2026' }
  ];

  for (const account of defaults) {
    if (await findByLogin(account.username, account.email)) continue;

    const passwordHash = await hashPassword(account.password);
    await withTransaction(async transaction => {
      const result = await transaction.execute({
        sql: `INSERT OR IGNORE INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)`,
        args: [account.username, account.email, passwordHash, account.role]
      });

      if (account.role === 'patient' && result.rowsAffected > 0) {
        await transaction.execute({
          sql: `INSERT INTO patient_profiles (user_id, phone, date_of_birth, blood_group, allergies)
                VALUES (?, ?, ?, ?, ?)`,
          args: [result.lastInsertRowid, '+233500000000', '2000-01-01', 'O+', 'None']
        });
      }

      console.log(`[SEED] ${account.role} account created: ${account.email}`);
    });
  }
}

const usersRepo = {
  async findById(id) {
    const result = await db.execute({
      sql: 'SELECT id, username, email, role, created_at, last_login, status FROM users WHERE id = ?',
      args: [id]
    });
    return result.rows[0];
  },

  async findByLoginIdentifier(identifier) {
    const clean = identifier.trim().toLowerCase();
    const result = await db.execute({
      sql: `SELECT * FROM users
            WHERE LOWER(username) = ?
               OR LOWER(email) = ?
               OR LOWER(email) = ?
               OR (LOWER(email) LIKE ? AND ? NOT LIKE '%@%')`,
      args: [clean, clean, `${clean}.com`, `${clean}%`, clean]
    });
    return result.rows[0];
  },

  async findByUsernameOrEmail(username, email) {
    const result = await db.execute({
      sql: 'SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?',
      args: [username.trim().toLowerCase(), email.trim().toLowerCase()]
    });
    return result.rows[0];
  },

  async createUser(username, email, passwordHash, role = 'patient') {
    return withTransaction(async transaction => {
      const result = await transaction.execute({
        sql: `INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)`,
        args: [username.trim(), email.trim().toLowerCase(), passwordHash, role]
      });

      if (role === 'patient') {
        await transaction.execute({
          sql: 'INSERT INTO patient_profiles (user_id) VALUES (?)',
          args: [result.lastInsertRowid]
        });
      }

      return Number(result.lastInsertRowid);
    });
  },

  async updateLastLogin(userId) {
    return db.execute({
      sql: "UPDATE users SET last_login = datetime('now') WHERE id = ?",
      args: [userId]
    });
  },

  async getAllUsers() {
    const result = await db.execute({
      sql: `SELECT id, username, email, role, created_at, last_login, status
            FROM users ORDER BY id ASC`
    });
    return result.rows;
  },

  async updateUserRole(userId, newRole) {
    return db.execute({ sql: 'UPDATE users SET role = ? WHERE id = ?', args: [newRole, userId] });
  },

  async updateUserStatus(userId, status) {
    return db.execute({ sql: 'UPDATE users SET status = ? WHERE id = ?', args: [status, userId] });
  }
};

const twoFactorRepo = {
  async createPending2FA(userId, tempToken, hashedOtp, expiryMs) {
    return withTransaction(async transaction => {
      await transaction.execute({ sql: 'DELETE FROM pending_2fa WHERE user_id = ?', args: [userId] });
      return transaction.execute({
        sql: `INSERT INTO pending_2fa (user_id, temp_token, hashed_otp, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?)`,
        args: [userId, tempToken, hashedOtp, Date.now() + expiryMs, Date.now()]
      });
    });
  },

  async findPendingByToken(tempToken) {
    const result = await db.execute({ sql: 'SELECT * FROM pending_2fa WHERE temp_token = ?', args: [tempToken] });
    return result.rows[0];
  },

  async decrementAttempts(tempToken) {
    await db.execute({
      sql: 'UPDATE pending_2fa SET attempts_remaining = attempts_remaining - 1 WHERE temp_token = ?',
      args: [tempToken]
    });
    const result = await db.execute({
      sql: 'SELECT attempts_remaining FROM pending_2fa WHERE temp_token = ?',
      args: [tempToken]
    });
    return result.rows[0];
  },

  async deletePending(tempToken) {
    return db.execute({ sql: 'DELETE FROM pending_2fa WHERE temp_token = ?', args: [tempToken] });
  },

  async cleanupExpired() {
    return db.execute({ sql: 'DELETE FROM pending_2fa WHERE expires_at < ?', args: [Date.now()] });
  }
};

const sessionsRepo = {
  async createSession(token, userId, role, maxAgeMs, userAgent = '', ip = '') {
    return db.execute({
      sql: `INSERT INTO sessions (session_token, user_id, role, expires_at, created_at, user_agent, ip_address)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [token, userId, role, Date.now() + maxAgeMs, Date.now(), userAgent, ip]
    });
  },

  async findSession(token) {
    const result = await db.execute({
      sql: `SELECT s.*, u.username, u.email, u.status
            FROM sessions s JOIN users u ON s.user_id = u.id
            WHERE s.session_token = ? AND s.expires_at > ?`,
      args: [token, Date.now()]
    });
    return result.rows[0];
  },

  async deleteSession(token) {
    return db.execute({ sql: 'DELETE FROM sessions WHERE session_token = ?', args: [token] });
  },

  async deleteUserSessions(userId) {
    return db.execute({ sql: 'DELETE FROM sessions WHERE user_id = ?', args: [userId] });
  },

  async cleanupExpired() {
    return db.execute({ sql: 'DELETE FROM sessions WHERE expires_at < ?', args: [Date.now()] });
  }
};

const auditLogsRepo = {
  async getRecentLogs(limit = 50) {
    const result = await db.execute({
      sql: 'SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?',
      args: [limit]
    });
    return result.rows;
  },

  async getUserLogs(userId, limit = 20) {
    const result = await db.execute({
      sql: 'SELECT * FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?',
      args: [userId, limit]
    });
    return result.rows;
  }
};

module.exports = {
  db,
  withTransaction,
  initializeDatabase,
  seedDefaultUsers,
  usersRepo,
  twoFactorRepo,
  sessionsRepo,
  auditLogsRepo
};
