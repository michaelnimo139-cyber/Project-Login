/**
 * End-to-End HTTP Integration Test
 * Starts a live test server and verifies complete HTTP request/response flows
 */

const http = require('http');
const assert = require('assert');

async function testHttpFlow() {
  console.log('\n--- Starting HTTP End-to-End Flow Tests ---');

  // Start the server programmatically
  process.env.PORT = '3001';
  const app = require('../server.js');

  // Give server 500ms to bind
  await new Promise(resolve => setTimeout(resolve, 500));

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
  if (decodedUserToken.role !== 'user') {
    throw new Error(`Expected user role encoded in JWT, found: ${decodedUserToken.role}`);
  }
  console.log(`       Normal user JWT Verified! Encoded Role: ${decodedUserToken.role}`);
  console.log('       Normal user successfully logged in and directed to /user-dashboard.html');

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
  // Check user in database: role MUST be 'user', NOT 'admin'
  const { usersRepo } = require('../database/db');
  const createdUser = usersRepo.findByLoginIdentifier(uniqueName);
  if (createdUser.role !== 'user') {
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

  console.log('\n====================================================');
  console.log('  ALL END-TO-END HTTP TESTS PASSED PERFECTLY!');
  console.log('====================================================\n');
  process.exit(0);
}

testHttpFlow().catch(err => {
  console.error('\nE2E Test Failed:', err);
  process.exit(1);
});
