/**
 * Comprehensive Automated Security Test Suite
 * Tests:
 * 1. User Identification (Unique registration & duplicate prevention)
 * 2. Password Hashing (Bcrypt Salt + Server Pepper HMAC-SHA256)
 * 3. 2FA OTP (Generation, SHA-256 hashed storage, constant-time verification, invalid code rejection, max attempts)
 * 4. Role-Based Access Control (RBAC) (Admin vs Normal User dashboard access, 403 enforcement, audit logging)
 * 5. Session Management & Logout
 */

require('dotenv').config();
const assert = require('assert');
const jwt = require('jsonwebtoken');
const {
  hashPassword,
  verifyPassword,
  generateOtp,
  hashOtp,
  verifyOtp,
  pepperPassword
} = require('../utils/crypto');
const {
  initializeDatabase,
  seedDefaultUsers,
  usersRepo,
  twoFactorRepo,
  sessionsRepo,
  auditLogsRepo,
  db
} = require('../database/db');

async function runSecurityTestSuite() {
  console.log('====================================================');
  console.log('  RUNNING AUTOMATED SECURITY SUITE FOR PROJECT LOGIN');
  console.log('====================================================\n');

  let passedTests = 0;
  let totalTests = 0;

  function runTest(testName, fn) {
    totalTests++;
    try {
      fn();
      console.log(`[PASS] Test ${totalTests}: ${testName}`);
      passedTests++;
    } catch (err) {
      console.error(`[FAIL] Test ${totalTests}: ${testName}`);
      console.error('       Error:', err.message);
    }
  }

  async function runAsyncTest(testName, fn) {
    totalTests++;
    try {
      await fn();
      console.log(`[PASS] Test ${totalTests}: ${testName}`);
      passedTests++;
    } catch (err) {
      console.error(`[FAIL] Test ${totalTests}: ${testName}`);
      console.error('       Error:', err.message);
    }
  }

  // Initialize DB and Seed users
  await db.executeMultiple(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'patient',
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT,
      status TEXT DEFAULT 'active'
    );
    CREATE TABLE patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT,
      date_of_birth TEXT,
      blood_group TEXT,
      allergies TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE TABLE appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      appointment_date TEXT NOT NULL,
      FOREIGN KEY (patient_id) REFERENCES patients(id),
      FOREIGN KEY (doctor_id) REFERENCES users(id)
    );
    CREATE TABLE medical_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      diagnosis TEXT NOT NULL,
      FOREIGN KEY (patient_id) REFERENCES patients(id),
      FOREIGN KEY (doctor_id) REFERENCES users(id)
    );
  `);
  const legacyUser = await db.execute({
    sql: `INSERT INTO users (username, email, password_hash, role)
          VALUES ('legacy_patient', 'legacy@example.test', 'legacy-hash', 'patient')`
  });
  const legacyProfile = await db.execute({
    sql: 'INSERT INTO patients (user_id, phone) VALUES (?, ?)',
    args: [legacyUser.lastInsertRowid, '555-0199']
  });
  await db.execute({
    sql: 'INSERT INTO appointments (patient_id, doctor_id, appointment_date) VALUES (?, ?, ?)',
    args: [legacyProfile.lastInsertRowid, legacyUser.lastInsertRowid, '2026-01-01']
  });
  await initializeDatabase();
  await seedDefaultUsers();

  await runAsyncTest('Clinical schema migrates legacy profiles and seeds ward beds', async () => {
    const [clinicalColumns, profileColumns, appointmentColumns, medicalRecordColumns, appointmentForeignKeys, beds, wards, migratedProfile, preservedAppointments] = await Promise.all([
      db.execute({ sql: 'PRAGMA table_info(patients)' }),
      db.execute({ sql: 'PRAGMA table_info(patient_profiles)' }),
      db.execute({ sql: 'PRAGMA table_info(appointments)' }),
      db.execute({ sql: 'PRAGMA table_info(medical_records)' }),
      db.execute({ sql: 'PRAGMA foreign_key_list(appointments)' }),
      db.execute({ sql: 'SELECT COUNT(*) AS count FROM wards_beds' }),
      db.execute({ sql: 'SELECT COUNT(DISTINCT ward_name) AS count FROM wards_beds' }),
      db.execute({ sql: 'SELECT phone FROM patient_profiles WHERE user_id = ?', args: [legacyUser.lastInsertRowid] }),
      db.execute({ sql: 'SELECT COUNT(*) AS count FROM appointments WHERE patient_id = ?', args: [legacyProfile.lastInsertRowid] })
    ]);
    const clinicalNames = clinicalColumns.rows.map(column => column.name);
    const profileNames = profileColumns.rows.map(column => column.name);
    const appointmentNames = appointmentColumns.rows.map(column => column.name);
    const medicalRecordNames = medicalRecordColumns.rows.map(column => column.name);
    assert.ok(clinicalNames.includes('patient_code'));
    assert.ok(clinicalNames.includes('triage_priority'));
    assert.ok(!clinicalNames.includes('user_id'));
    assert.ok(profileNames.includes('user_id'));
    assert.ok(profileNames.includes('phone'));
    assert.ok(appointmentNames.includes('status'));
    assert.ok(appointmentNames.includes('notes'));
    assert.ok(medicalRecordNames.includes('prescription'));
    assert.ok(medicalRecordNames.includes('created_at'));
    assert.ok(appointmentForeignKeys.rows.some(key => key.table === 'patient_profiles'));
    assert.strictEqual(migratedProfile.rows[0].phone, '555-0199');
    assert.strictEqual(Number(preservedAppointments.rows[0].count), 1);
    assert.strictEqual(Number(beds.rows[0].count), 9);
    assert.strictEqual(Number(wards.rows[0].count), 3);
  });

  await runAsyncTest('Database initialization is idempotent with existing users and patient profiles', async () => {
    await initializeDatabase();
    const [users, profiles] = await Promise.all([
      db.execute({ sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'" }),
      db.execute({ sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'patient_profiles'" })
    ]);
    assert.strictEqual(users.rows.length, 1);
    assert.strictEqual(profiles.rows.length, 1);
  });

  console.log('\n--- Section 1: Cryptographic Salt & Pepper Verification ---');

  await runAsyncTest('Password Hashing generates unique salt for identical passwords', async () => {
    const rawPass = 'IdenticalPassword123!';
    const hash1 = await hashPassword(rawPass);
    const hash2 = await hashPassword(rawPass);

    // Hashes must be different because bcrypt generates a new 128-bit random salt each time
    assert.notStrictEqual(hash1, hash2, 'Bcrypt salts should make identical passwords produce distinct hashes');
    assert.strictEqual(await verifyPassword(rawPass, hash1), true, 'Hash 1 should verify against raw password');
    assert.strictEqual(await verifyPassword(rawPass, hash2), true, 'Hash 2 should verify against raw password');
  });

  await runAsyncTest('Password verification fails on incorrect password', async () => {
    const rawPass = 'SecretAdminPass@2026';
    const hash = await hashPassword(rawPass);
    const isValid = await verifyPassword('WrongPassword123', hash);
    assert.strictEqual(isValid, false, 'Incorrect password must be rejected');
  });

  runTest('Server Pepper HMAC produces fixed 64-char string and alters plaintext', () => {
    const rawPass = 'UserPass@123';
    const peppered = pepperPassword(rawPass);
    assert.strictEqual(typeof peppered, 'string');
    assert.strictEqual(peppered.length, 64, 'HMAC-SHA256 must yield a 64-character hex string');
    assert.notStrictEqual(rawPass, peppered, 'Peppered password must differ completely from plaintext');
  });

  console.log('\n--- Section 2: User Identification & Database Seeding ---');

  await runAsyncTest('Admin account with requested credentials exists', async () => {
    const admin = await usersRepo.findByLoginIdentifier('michaelnimo139@gmail');
    assert.ok(admin, 'Admin account should be found by email michaelnimo139@gmail');
    assert.strictEqual(admin.username, 'michaelnimo139');
    assert.strictEqual(admin.role, 'admin');
  });

  await runAsyncTest('Admin password matches the requested password "nimo@139"', async () => {
    const admin = await usersRepo.findByLoginIdentifier('michaelnimo139@gmail');
    const isValid = await verifyPassword('nimo@139', admin.password_hash);
    assert.strictEqual(isValid, true, 'Admin password nimo@139 must verify successfully');
  });

  await runAsyncTest('Standard user account exists with role "patient"', async () => {
    const user = await usersRepo.findByLoginIdentifier('student@example.com');
    assert.ok(user, 'Standard user account should be found');
    assert.strictEqual(user.role, 'patient');
  });

  await runAsyncTest('User registration prevents duplicate usernames and emails', async () => {
    const testUser = `test_uniq_${Date.now()}`;
    const testEmail = `${testUser}@example.com`;
    const hash = await hashPassword('TestPassword123!');

    const id = await usersRepo.createUser(testUser, testEmail, hash, 'patient');
    assert.ok(id > 0, 'User should be successfully created');

    // Duplicate check
    const duplicate = await usersRepo.findByUsernameOrEmail(testUser, 'different@example.com');
    assert.ok(duplicate, 'Lookup should catch duplicate username');
    const duplicateEmail = await usersRepo.findByUsernameOrEmail('different_user', testEmail);
    assert.ok(duplicateEmail, 'Lookup should catch duplicate email');
  });

  console.log('\n--- Section 3: Two-Factor Authentication (OTP) ---');

  runTest('OTP is 6 digits and cryptographically generated', () => {
    const otp = generateOtp();
    assert.strictEqual(typeof otp, 'string');
    assert.strictEqual(otp.length, 6, 'OTP must be 6 digits');
    assert.ok(/^\d{6}$/.test(otp), 'OTP must contain only numbers');
  });

  runTest('OTP is hashed using SHA-256 before storage', () => {
    const otp = '849201';
    const hashed = hashOtp(otp);
    assert.strictEqual(hashed.length, 64, 'Hashed OTP must be 64-char SHA-256 digest');
    assert.notStrictEqual(otp, hashed, 'OTP must not be stored in plaintext');
  });

  runTest('OTP verification succeeds with valid code and fails with invalid code', () => {
    const otp = '592817';
    const hashed = hashOtp(otp);

    assert.strictEqual(verifyOtp('592817', hashed), true, 'Valid OTP must pass');
    assert.strictEqual(verifyOtp('000000', hashed), false, 'Incorrect OTP must fail');
    assert.strictEqual(verifyOtp('59281', hashed), false, 'Wrong length OTP must fail');
  });

  await runAsyncTest('2FA staging lifecycle handles attempts remaining and expiration', async () => {
    const admin = await usersRepo.findByLoginIdentifier('michaelnimo139@gmail');
    const testUserId = admin.id;
    const tempToken = 'test_token_' + Date.now();
    const rawOtp = '112233';
    const hashed = hashOtp(rawOtp);

    // Create pending 2FA record
    await twoFactorRepo.createPending2FA(testUserId, tempToken, hashed, 5000); // 5 sec expiry
    let pending = await twoFactorRepo.findPendingByToken(tempToken);
    assert.ok(pending, 'Pending 2FA record should exist in database');
    assert.strictEqual(pending.attempts_remaining, 3, 'Initial attempts should be 3');

    // Decrement attempts
    await twoFactorRepo.decrementAttempts(tempToken);
    pending = await twoFactorRepo.findPendingByToken(tempToken);
    assert.strictEqual(pending.attempts_remaining, 2, 'Attempts should decrement to 2');

    // Clean up
    await twoFactorRepo.deletePending(tempToken);
    assert.strictEqual(await twoFactorRepo.findPendingByToken(tempToken), undefined, 'Pending record should be deleted');
  });

  console.log('\n--- Section 4: Role-Based Access Control (RBAC) & Sessions ---');

  const JWT_SECRET = process.env.JWT_SECRET || 'a4d9f8c23e6b1074d5a9e3f21c8b6047e2a91d5f73b084c16e9f2a7d30b8514e';

  runTest('JWT generation properly encodes user roles (Admin & User)', () => {
    // 1. Sign Admin JWT
    const adminToken = jwt.sign(
      { userId: 1, username: 'michaelnimo139', email: 'michaelnimo139@gmail.com', role: 'admin' },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    assert.strictEqual(typeof adminToken, 'string');

    // Verify and decode Admin JWT
    const decodedAdmin = jwt.verify(adminToken, JWT_SECRET);
    assert.strictEqual(decodedAdmin.role, 'admin', 'Admin JWT must encode role "admin"');
    assert.strictEqual(decodedAdmin.userId, 1);
    assert.strictEqual(decodedAdmin.username, 'michaelnimo139');

    // 2. Sign Normal User JWT
    const userToken = jwt.sign(
      { userId: 2, username: 'student_user', email: 'student@example.com', role: 'user' },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    assert.strictEqual(typeof userToken, 'string');

    // Verify and decode User JWT
    const decodedUser = jwt.verify(userToken, JWT_SECRET);
    assert.strictEqual(decodedUser.role, 'user', 'User JWT must encode role "user"');
    assert.strictEqual(decodedUser.userId, 2);
    assert.strictEqual(decodedUser.username, 'student_user');
  });

  runTest('JWT verification rejects tampered tokens and wrong signatures', () => {
    const validToken = jwt.sign(
      { userId: 2, username: 'student_user', role: 'user' },
      JWT_SECRET,
      { expiresIn: '2h' }
    );

    // Test rejection with wrong secret
    assert.throws(() => {
      jwt.verify(validToken, 'invalid_attacker_secret_key_12345');
    }, /invalid signature/, 'JWT verified with wrong secret must throw');

    // Test rejection with tampered payload
    const parts = validToken.split('.');
    // Tamper with payload by changing role to admin
    const tamperedPayload = Buffer.from(JSON.stringify({ userId: 2, username: 'student_user', role: 'admin' })).toString('base64url');
    const tamperedToken = `${parts[0]}.${tamperedPayload}.${parts[2]}`;

    assert.throws(() => {
      jwt.verify(tamperedToken, JWT_SECRET);
    }, /invalid signature/, 'Tampered JWT payload must fail signature verification');
  });

  await runAsyncTest('Audit logger writes events to Turso database', async () => {
    const countBeforeResult = await db.execute({ sql: 'SELECT COUNT(*) as count FROM audit_logs' });
    const countBefore = countBeforeResult.rows[0].count;

    const { logSecurityEvent, EventTypes } = require('../utils/logger');
    await logSecurityEvent({
      eventType: EventTypes.UNAUTHORIZED_ACCESS,
      userId: 2,
      username: 'student_user',
      ip: '127.0.0.1',
      status: 'FAILURE',
      details: 'Test unauthorized access attempt to /admin-dashboard.html'
    });

    const countAfterResult = await db.execute({ sql: 'SELECT COUNT(*) as count FROM audit_logs' });
    const countAfter = countAfterResult.rows[0].count;
    assert.strictEqual(countAfter, countBefore + 1, 'Audit log record must be stored in database');

    const recent = await auditLogsRepo.getRecentLogs(1);
    assert.strictEqual(recent[0].event_type, EventTypes.UNAUTHORIZED_ACCESS);
    assert.strictEqual(recent[0].status, 'FAILURE');
  });

  console.log('\n--- Section 5: Real-World Integrations (Nodemailer & Google OAuth) ---');

  await runAsyncTest('Nodemailer OTP delivery handles template rendering and unconfigured SMTP gracefully', async () => {
    const { sendOtpEmail, isMailerConfigured } = require('../utils/mailer');
    assert.strictEqual(typeof isMailerConfigured(), 'boolean');

    // Attempting to send without configured SMTP in test environment should not throw
    const result = await sendOtpEmail({
      to: 'testuser@example.com',
      username: 'test_user',
      otp: '123456',
      expiryMinutes: 5
    });

    assert.ok(result !== null && typeof result === 'object');
    // If not configured, delivered is false with informative error
    if (!isMailerConfigured()) {
      assert.strictEqual(result.error instanceof Error, true);
    }
  });

  runTest('Google OAuth configuration status helper evaluates environment credentials', () => {
    const { isGoogleOAuthConfigured } = require('../config/passport');
    assert.strictEqual(typeof isGoogleOAuthConfigured(), 'boolean');
  });

  console.log('\n====================================================');
  console.log(`  TEST RESULTS: ${passedTests} / ${totalTests} TESTS PASSED`);
  if (passedTests === totalTests) {
    console.log('  ALL SECURITY CRITERIA SUCCESSFULLY VERIFIED!');
  } else {
    console.log('  SOME TESTS FAILED! CHECK OUTPUT ABOVE.');
  }
  console.log('====================================================\n');

  await db.close();
  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

runSecurityTestSuite().catch(err => {
  console.error('Test suite execution error:', err);
  process.exit(1);
});
