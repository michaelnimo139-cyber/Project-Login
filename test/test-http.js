/**
 * End-to-End HTTP Integration Test
 * Starts a live test server and verifies complete HTTP request/response flows
 */

const http = require('http');
const assert = require('assert');

async function testHttpFlow() {
  console.log('\n--- Starting HTTP End-to-End Flow Tests ---');

  // Disable the production entrypoint listener; this test owns its test server.
  process.env.VERCEL = '1';
  const app = require('../server.js');
  const server = app.listen(3001);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  const BASE_URL = 'http://localhost:3001';

  async function request(path, options = {}) {
    return new Promise((resolve, reject) => {
      const url = new URL(path, BASE_URL);
      const reqOptions = {
        method: options.method || 'GET',
        headers: options.headers || {},
      };

      const req = http.request(url, reqOptions, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(body); } catch (_) {}
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body,
            json
          });
        });
      });

      req.on('error', reject);

      if (options.body) {
        req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
      }
      req.end();
    });
  }

  async function loginAndGetCookie(identifier, password) {
    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { identifier, password }
    });
    if (login.status !== 200 || !login.json?.requires2FA) {
      throw new Error(`Login failed for ${identifier}: ${login.body}`);
    }
    const verify = await request('/api/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { tempToken: login.json.tempToken, otp: login.json.otpPreview }
    });
    if (verify.status !== 200) throw new Error(`2FA failed for ${identifier}: ${verify.body}`);
    const cookies = verify.headers['set-cookie'];
    return Array.isArray(cookies) ? cookies[0].split(';')[0] : cookies.split(';')[0];
  }

  // 1. Test Admin Login Flow
  console.log('[E2E 1] Testing Admin Login (michaelnimo139@gmail / nimo@139)...');
  const loginRes = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { identifier: 'michaelnimo139@gmail', password: 'nimo@139' }
  });

  if (loginRes.status !== 200 || !loginRes.json?.requires2FA) {
    throw new Error(`Admin login failed: ${JSON.stringify(loginRes.json || loginRes.body)}`);
  }
  console.log('       Password verified! 2FA required. Temp token received.');
  const tempToken = loginRes.json.tempToken;
  const otpPreview = loginRes.json.otpPreview;

  // 2. Test Invalid OTP rejection
  console.log('[E2E 2] Testing Invalid OTP rejection...');
  const badOtpRes = await request('/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { tempToken, otp: '000000' }
  });
  if (badOtpRes.status !== 400) {
    throw new Error(`Expected 400 on bad OTP, got ${badOtpRes.status}`);
  }
  console.log('       Invalid OTP successfully rejected by server with 400 Bad Request!');

  // 3. Test Valid OTP verification
  console.log('[E2E 3] Testing Valid OTP verification...');
  const validOtpRes = await request('/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { tempToken, otp: otpPreview }
  });
  if (validOtpRes.status !== 200 || validOtpRes.json?.redirectUrl !== '/admin-dashboard.html') {
    throw new Error(`Valid OTP verification failed: ${JSON.stringify(validOtpRes.json)}`);
  }
  console.log('       2FA verification succeeded! Redirect URL:', validOtpRes.json.redirectUrl);

  // Extract session cookie and verify it is a valid signed JWT encoding admin role
  const cookieHeader = validOtpRes.headers['set-cookie'];
  const sessionCookie = Array.isArray(cookieHeader) ? cookieHeader[0].split(';')[0] : cookieHeader?.split(';')[0];
  const adminRawJwt = sessionCookie.replace('session_token=', '');
  const jwt = require('jsonwebtoken');
  const decodedAdminToken = jwt.verify(adminRawJwt, process.env.JWT_SECRET || 'a4d9f8c23e6b1074d5a9e3f21c8b6047e2a91d5f73b084c16e9f2a7d30b8514e');
  if (decodedAdminToken.role !== 'admin') {
    throw new Error(`Expected admin role encoded in JWT, found: ${decodedAdminToken.role}`);
  }
  console.log(`       JWT Verified! Encoded User: ${decodedAdminToken.username}, Encoded Role: ${decodedAdminToken.role}`);

  // 4. Test Admin Access to Protected Overview Endpoint
  console.log('[E2E 4] Testing Admin Access to /api/admin/overview with session cookie...');
  const adminOverviewRes = await request('/api/admin/overview', {
    headers: { 'Cookie': sessionCookie }
  });
  if (adminOverviewRes.status !== 200 || !adminOverviewRes.json?.users) {
    throw new Error(`Admin overview access failed: status ${adminOverviewRes.status}`);
  }
  console.log(`       Admin authorized! Total registered users in system: ${adminOverviewRes.json.users.length}`);

  // Verify administrator backups export live database tables and are audited.
  const backupRes = await request('/hospital/admin/backup', {
    method: 'POST',
    headers: { Cookie: sessionCookie }
  });
  assert.strictEqual(backupRes.status, 200, `Database backup failed: ${backupRes.body}`);
  assert.strictEqual(backupRes.json.success, true);
  assert.ok(backupRes.json.snapshot.exportedAt);
  assert.ok(backupRes.json.snapshot.tables.users);
  assert.ok(backupRes.json.snapshot.tables.patients);
  assert.ok(backupRes.json.snapshot.tables.appointments);
  assert.strictEqual(
    backupRes.json.snapshot.recordCounts.users,
    backupRes.json.snapshot.tables.users.length
  );
  assert.ok(backupRes.json.snapshot.tables.audit_logs.some(log => (
    log.event_type === 'DATABASE_BACKUP_CREATED' && log.status === 'SUCCESS'
  )));
  console.log('       Database backup exported live tables and recorded its success in audit logs.');

  // 5. Test Normal User Login & RBAC Rejection
  console.log('[E2E 5] Testing Normal User Login (student@example.com / UserPass@2026)...');
  const userLoginRes = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { identifier: 'student@example.com', password: 'UserPass@2026' }
  });
  const userOtpRes = await request('/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { tempToken: userLoginRes.json.tempToken, otp: userLoginRes.json.otpPreview }
  });
  if (userOtpRes.json?.redirectUrl !== '/user-dashboard.html') {
    throw new Error(`Normal user redirect expected /user-dashboard.html, got ${userOtpRes.json?.redirectUrl}`);
  }
  const userCookieHeader = userOtpRes.headers['set-cookie'];
  const userCookie = Array.isArray(userCookieHeader) ? userCookieHeader[0].split(';')[0] : userCookieHeader?.split(';')[0];
  const userRawJwt = userCookie.replace('session_token=', '');
  const decodedUserToken = jwt.verify(userRawJwt, process.env.JWT_SECRET || 'a4d9f8c23e6b1074d5a9e3f21c8b6047e2a91d5f73b084c16e9f2a7d30b8514e');
  if (decodedUserToken.role !== 'patient') {
    throw new Error(`Expected patient role encoded in JWT, found: ${decodedUserToken.role}`);
  }
  console.log(`       Patient user JWT Verified! Encoded Role: ${decodedUserToken.role}`);
  console.log('       Patient user successfully logged in and directed to /user-dashboard.html');

  // 6. Test RBAC: Normal User tries to access Admin API
  console.log('[E2E 6] Testing RBAC Barrier: Normal User requesting /api/admin/overview...');
  const unauthorizedRes = await request('/api/admin/overview', {
    headers: { 'Cookie': userCookie }
  });
  if (unauthorizedRes.status !== 403) {
    throw new Error(`Expected HTTP 403 Forbidden, but received ${unauthorizedRes.status}`);
  }
  console.log('       RBAC BARRIER WORKING: Server blocked normal user with HTTP 403 Forbidden!');

  // 7. Test Logout
  console.log('[E2E 7] Testing Logout...');
  const logoutRes = await request('/api/auth/logout', {
    method: 'POST',
    headers: { 'Cookie': userCookie }
  });
  if (logoutRes.status !== 200) {
    throw new Error(`Logout failed: ${logoutRes.status}`);
  }
  console.log('       Logged out successfully! Session revoked.');

  // 8. Test Registration Privilege Escalation Prevention
  console.log('[E2E 8] Testing Registration Endpoint (Privilege Escalation Prevention)...');
  const uniqueName = 'student_' + Date.now();
  const regRes = await request('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {
      username: uniqueName,
      email: `${uniqueName}@test.com`,
      password: 'StrongPassword@2026',
      role: 'admin' // Attempt privilege escalation
    }
  });
  if (regRes.status !== 201) {
    throw new Error(`Registration failed: ${regRes.status} ${regRes.body}`);
  }
  // Check user in database: role MUST be 'patient', NOT 'admin'
  const { usersRepo } = require('../database/db');
  const createdUser = await usersRepo.findByLoginIdentifier(uniqueName);
  if (createdUser.role !== 'patient') {
    throw new Error(`VULNERABILITY DETECTED: User was allowed to register with role '${createdUser.role}'!`);
  }
  console.log(`       Privilege escalation prevented! Requested role was 'admin', assigned role is '${createdUser.role}'.`);

  // 9. Test Google OAuth initiation endpoint
  console.log('[E2E 9] Testing Google OAuth Initiation Route (/api/auth/google)...');
  const googleRes = await request('/api/auth/google');
  // When credentials are not yet configured, gracefully redirects to login with informative message
  assert.ok([302, 303, 307].includes(googleRes.status), `Expected redirect status, received ${googleRes.status}`);
  console.log('       Google OAuth route handled request properly with status:', googleRes.status);

  // 10. Test Google OAuth callback endpoint
  console.log('[E2E 10] Testing Google OAuth Callback Route (/api/auth/google/callback)...');
  const googleCbRes = await request('/api/auth/google/callback');
  assert.ok([302, 303, 307, 401].includes(googleCbRes.status), `Expected callback redirect/auth status, received ${googleCbRes.status}`);
  console.log('       Google OAuth callback handled gracefully with status:', googleCbRes.status);

  console.log('\n[E2E 11] Testing role-protected clinical workflows...');
  const nurseCookie = await loginAndGetCookie('nurse@hospital.com', 'NursePass@2026');
  const doctorCookie = await loginAndGetCookie('smith@hospital.com', 'DoctorPass@2026');

  const blockedRegistration = await request('/hospital/patients', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: { fullName: 'Unauthorized Attempt', age: 30, gender: 'Other', chiefComplaint: 'Test' }
  });
  assert.strictEqual(blockedRegistration.status, 403, 'Doctors must not use the nurse-only patient registration API');

  const registeredPatient = await request('/hospital/patients', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: nurseCookie },
    body: {
      fullName: 'Clinical Workflow Test',
      age: 42,
      gender: 'Female',
      phone: '555-0101',
      emergencyContact: '555-0102',
      insuranceId: 'INS-TEST',
      chiefComplaint: 'Persistent chest discomfort'
    }
  });
  assert.strictEqual(registeredPatient.status, 201, `Nurse patient registration failed: ${registeredPatient.body}`);
  const patientId = registeredPatient.json.patientId;
  assert.ok(registeredPatient.json.patientCode, 'Patient registration should return a patient code');

  const triage = await request(`/hospital/patients/${patientId}/vitals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: nurseCookie },
    body: {
      bloodPressure: '150/95',
      heartRate: 108,
      temperature: 37.2,
      spo2: 96,
      weight: 71,
      triagePriority: 'emergency',
      notes: 'Escalated for immediate medical review'
    }
  });
  assert.strictEqual(triage.status, 201, `Triage submission failed: ${triage.body}`);

  const doctorQueue = await request('/hospital/queue', { headers: { Cookie: doctorCookie } });
  assert.strictEqual(doctorQueue.status, 200);
  assert.strictEqual(doctorQueue.json.queue[0].id, patientId, 'Emergency patient should be first in the doctor queue');

  const blockedConsultation = await request(`/hospital/patients/${patientId}/consultations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: nurseCookie },
    body: { symptoms: 'test', diagnosis: 'test', treatmentPlan: 'test' }
  });
  assert.strictEqual(blockedConsultation.status, 403, 'Nurses must not use the doctor-only consultation API');

  const consultation = await request(`/hospital/patients/${patientId}/consultations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: {
      symptoms: 'Chest discomfort and shortness of breath',
      diagnosis: 'Needs further evaluation',
      treatmentPlan: 'Monitor and evaluate; arrange cardiac work-up',
      labOrders: 'ECG, CBC'
    }
  });
  assert.strictEqual(consultation.status, 201, `Consultation save failed: ${consultation.body}`);

  const prescription = await request(`/hospital/patients/${patientId}/prescriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: { medicationName: 'Test medication', dosage: '10 mg', frequency: 'Once daily', duration: '3 days' }
  });
  assert.strictEqual(prescription.status, 201, `Prescription creation failed: ${prescription.body}`);

  const pendingMeds = await request('/hospital/prescriptions/pending', { headers: { Cookie: nurseCookie } });
  assert.strictEqual(pendingMeds.status, 200);
  assert.ok(pendingMeds.json.prescriptions.some(item => item.id === prescription.json.prescriptionId));
  const administered = await request(`/hospital/prescriptions/${prescription.json.prescriptionId}/administer`, {
    method: 'PATCH',
    headers: { Cookie: nurseCookie }
  });
  assert.strictEqual(administered.status, 200, `Prescription administration failed: ${administered.body}`);

  const beds = await request('/hospital/beds', { headers: { Cookie: nurseCookie } });
  assert.strictEqual(beds.status, 200);
  const availableBeds = beds.json.beds.filter(bed => bed.status === 'available');
  assert.ok(availableBeds.length >= 2, 'The hospital should seed multiple available beds');
  const firstBed = availableBeds[0];
  const secondBed = availableBeds[1];

  const nurseBedAssignment = await request(`/hospital/beds/${firstBed.id}/assign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: nurseCookie },
    body: { patientId }
  });
  assert.strictEqual(nurseBedAssignment.status, 200, `Nurse bed assignment failed: ${nurseBedAssignment.body}`);

  const admission = await request(`/hospital/patients/${patientId}/admit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: { bedId: secondBed.id }
  });
  assert.strictEqual(admission.status, 200, `Doctor admission failed: ${admission.body}`);

  const chart = await request(`/hospital/patients/${patientId}/record`, { headers: { Cookie: doctorCookie } });
  assert.strictEqual(chart.status, 200, `Patient chart failed: ${chart.body}`);
  assert.strictEqual(chart.json.record.patient.status, 'admitted');
  assert.strictEqual(chart.json.record.vitals.length, 1);
  assert.strictEqual(chart.json.record.consultations.length, 1);
  assert.strictEqual(chart.json.record.prescriptions[0].status, 'administered');
  assert.strictEqual(chart.json.record.bedHistory.length, 2, 'Bed transfer should retain both assignment records');
  assert.strictEqual(Number(chart.json.record.currentBed.id), Number(secondBed.id));

  const releasedOldBed = await request('/hospital/beds', { headers: { Cookie: nurseCookie } });
  assert.strictEqual(releasedOldBed.json.beds.find(bed => bed.id === firstBed.id).status, 'available');

  const nurseAudit = await request('/hospital/admin/audit', { headers: { Cookie: nurseCookie } });
  assert.strictEqual(nurseAudit.status, 403, 'Clinical audit overview must be admin-only');
  const adminAudit = await request('/hospital/admin/audit', { headers: { Cookie: sessionCookie } });
  assert.strictEqual(adminAudit.status, 200, `Admin audit overview failed: ${adminAudit.body}`);
  assert.ok(adminAudit.json.auditLogs.some(log => log.event_type === 'PATIENT_REGISTERED'));

  const stats = await request('/hospital/stats', { headers: { Cookie: sessionCookie } });
  assert.strictEqual(stats.status, 200);
  assert.strictEqual(Number(stats.json.stats.admitted), 1);

  const discharge = await request(`/hospital/patients/${patientId}/discharge`, {
    method: 'POST',
    headers: { Cookie: doctorCookie }
  });
  assert.strictEqual(discharge.status, 200, `Patient discharge failed: ${discharge.body}`);
  const dischargedChart = await request(`/hospital/patients/${patientId}/record`, { headers: { Cookie: nurseCookie } });
  assert.strictEqual(dischargedChart.json.record.patient.status, 'discharged');
  assert.strictEqual(dischargedChart.json.record.currentBed, null, 'Discharge should release the occupied bed');
  console.log('       Nurse triage, medication, bed transfer; doctor care, admission, discharge; admin audit all passed.');

  console.log('\n====================================================');
  console.log('  ALL END-TO-END HTTP TESTS PASSED PERFECTLY!');
  console.log('====================================================\n');
  await new Promise((resolve, reject) => {
    server.close(err => err ? reject(err) : resolve());
  });
  const { db } = require('../database/db');
  const { deletedDb } = require('../database/deletedDb');
  await Promise.all([db.close(), deletedDb.close()]);
}

testHttpFlow().catch(err => {
  console.error('\nE2E Test Failed:', err);
  process.exit(1);
});
