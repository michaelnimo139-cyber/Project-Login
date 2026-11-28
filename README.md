# Secure Login Authentication System

A comprehensive authentication and authorization system built with **Node.js**, **Express**, and **Turso Cloud** through **`@libsql/client`**. This system demonstrates defensive architectures for user identification, credential protection, two-factor authentication, and server-enforced role-based access control.

---

## 🛡️ Core Security Architecture & Concepts

### 1. User Identification
- Users register with unique credentials (unique username and email).
- Enforces database-level uniqueness constraints and case-insensitive normalization (`COLLATE NOCASE`).
- Supports login via either username or email address.

### 2. Password Security: Salt & Pepper
- **Per-User Cryptographic Salt**: Automatically generated 128-bit random salt for each user via `bcrypt` (work factor: 12). Defeats rainbow table and precomputed dictionary attacks.
- **Server-Side Pepper**: A high-entropy secret key stored in the server environment (`.env`), completely separated from the database.
- **HMAC-SHA256 Pepper Binding**: Passwords are processed using HMAC-SHA256 with the pepper key before bcrypt hashing. This completely prevents password cracking even if the entire user database is compromised, and eliminates bcrypt's 72-byte truncation limitation.
- **Zero Plaintext Storage**: Plaintext passwords, raw salts, OTPs, and pepper secrets are never stored in plaintext in the database or client code.

### 3. Two-Factor Authentication (2FA OTP)
- Upon password validation, the server generates a cryptographically random 6-digit One-Time Password (OTP) via `crypto.randomInt()`.
- **Hashed OTP Storage**: The OTP is stored in the database as a **SHA-256 hash**, never in plaintext.
- **Constant-Time Verification**: Checked using `crypto.timingSafeEqual()` to eliminate side-channel timing attack vectors.
- **Expiry & Rate-Limiting**: OTPs expire after 5 minutes (configurable) and are strictly limited to 3 failed attempts before automatic invalidation.
- **Interactive Simulated Dispatch**: A mock dispatch banner renders on-screen and in server logs to emulate SMS/Email delivery for live evaluation and grading.

### 4. Server-Side Role-Based Access Control (RBAC)
- Supports **Administrator (`admin`)**, **Doctor (`doctor`)**, **Nurse (`nurse`)**, and **Patient (`patient`)** roles.
- Doctors, nurses, and administrators are routed to their role-specific dashboards; patients use `/user-dashboard.html`.
- Administrators access `/admin-dashboard.html` to manage accounts, roles, and audit logs.
- **Strict Server-Side Enforcement**: Protected routes and API endpoints (`/api/admin/*`) are gated with `requireRole('admin')` middleware. Unauthorized access attempts yield **HTTP 403 Forbidden** and trigger an immediate entry in the security audit logs.
- Security against UI tampering: Protections are enforced at the HTTP layer, not just by hiding UI buttons.

### 5. Clinical Workflows
- Nurses can register patients, record vitals and triage priority, manage ward-bed assignments, and record medication administration.
- Doctors can review the triage-prioritized queue, record consultations and lab orders, prescribe medication, admit patients, and discharge them.
- All clinical roles can view a patient's longitudinal chart. Administrators have read-only clinical census, statistics, and audit views.
- Clinical APIs are mounted at `/hospital`; access is enforced by role on the server and unauthorized role requests return HTTP 403.
- The database initializes the clinical tables and seeds nine beds across General, Emergency, and Maternity wards. Legacy login-linked patient profiles are migrated to `patient_profiles` to keep them distinct from clinical patient records.

### 6. JWT Session Security & Defense-in-Depth
- **Stateless JSON Web Tokens (JWT)**: Cryptographically signed with HMAC-SHA256 (`JWT_SECRET`), encoding user identity (`userId`, `username`, `email`) and authorization tier (`role`).
- **Cryptographic Tamper Resistance**: Any tampering with the JWT payload (e.g., attempting privilege escalation from `user` to `admin`) invalidates the cryptographic signature, causing immediate rejection.
- **Session Cookie Protections**: Configured with `HttpOnly`, `SameSite: Lax`, and automatic token extraction from cookies or `Authorization: Bearer <token>` headers to mitigate XSS and CSRF attacks.
- **Session Fixation Prevention**: JWTs are issued exclusively *after* successful completion of both authentication factors (password + 2FA OTP).
- **Instant Account Lockout**: Middleware cross-checks account active status against the database on incoming requests, ensuring locked accounts cannot use existing tokens.
- **IP Rate Limiting**: Powered by `express-rate-limit` on authentication endpoints to defend against automated brute-force attacks.
- **Persistent Security Audit Logging**: Every registration, successful login, failed password attempt, OTP dispatch, OTP verification, logout, and unauthorized privilege escalation attempt is recorded in the `audit_logs` table.

---

## 📁 Project Folder Structure

```
Project Login/
├── .env                       # Server environment variables & cryptographic pepper
├── .env.example               # Template environment configuration
├── package.json               # Dependencies and execution scripts
├── server.js                  # Main Express application server & route guards
│
├── config/
│   └── passport.js            # Passport Google OAuth 2.0 strategy & provisioning
│
├── database/
│   ├── db.js                  # Main Turso client, schema initialization, and repositories
│   ├── deletedDb.js           # Turso deleted-users archive client
│   └── init_deleted.js        # Archive schema initialization utility
│
├── middleware/
│   └── auth.js                # JWT session validation & server-side RBAC middleware
│
├── utils/
│   ├── crypto.js              # Pepper HMAC, Bcrypt Salt, OTP hashing, & tokens
│   ├── mailer.js              # Nodemailer email transporter for real 2FA OTP delivery
│   └── logger.js              # Persistent security audit logging
│
├── routes/
│   ├── auth.js                # Register, Login, Google OAuth, 2FA OTP, & Logout
│   ├── api.js                 # User profile, Admin metrics, Role/Status management
│   └── hospitalRoutes.js      # Role-protected clinical patient and ward workflows
│
├── public/
│   ├── css/
│   │   ├── styles.css         # Modern, responsive cybersecurity interface
│   │   └── clinical.css       # Clinical dashboard and patient chart styles
│   ├── js/
│   │   ├── auth.js            # Client-side login, 2FA OTP, & register controller
│   │   ├── user.js            # User dashboard profile & RBAC barrier test
│   │   ├── admin.js           # Admin dashboard metrics, user manager, & audit trail
│   │   ├── clinical.js        # Nurse and doctor workflows and shared patient chart
│   │   └── clinical-admin.js  # Read-only clinical admin dashboard
│   ├── login.html             # Login portal with Google OAuth & quick-fill credentials
│   ├── register.html          # Registration form with Google OAuth
│   ├── verify-otp.html        # 2FA OTP verification page with dispatch simulator
│   ├── user-dashboard.html    # Normal user dashboard & RBAC test tool
│   ├── nurse-dashboard.html   # Nurse intake, triage, beds, and medication workflows
│   ├── doctor-dashboard.html  # Doctor queue, consultations, prescriptions, and admissions
│   ├── admin-dashboard.html   # Administrator monitoring & management dashboard
│   ├── unauthorized.html      # 403 Forbidden access denied interface
│   └── 404.html               # 404 Not Found page
│
├── test/
│   ├── test-auth.js           # Unit test suite (Crypto, Salt, Pepper, OTP, JWT, Mailer)
│   └── test-http.js           # End-to-end HTTP integration test suite (Login, 2FA, RBAC, OAuth)
│
├── README.md                  # Complete project documentation
└── IMPLEMENTATION_REPORT.md   # Official 2-page academic implementation report
```

---

## 🌐 Real-World Integrations (100% Free & No Credit Card)

### 1. Real Email OTP Delivery (Nodemailer via Free Gmail SMTP)
* Uses **Nodemailer** to dispatch real, branded HTML verification emails containing 6-digit OTP codes.
* To activate real email delivery to your inbox:
  1. Open your Google Account at [myaccount.google.com](https://myaccount.google.com).
  2. Navigate to **Security** -> **2-Step Verification** (ensure it is ON).
  3. Go to **Security** -> **App Passwords** ([myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords)).
  4. Generate a new App Password named `AuthPortal`.
  5. In your [`.env`](file:///d:/Project%20Login/.env) file, set:
     ```env
     EMAIL_USER=your_email@gmail.com
     EMAIL_PASS=your_16_character_app_password
     ```
* *Note: When `EMAIL_USER` or `EMAIL_PASS` are not set, the application automatically falls back to graceful logging with full visual OTP preview in console and on-screen, ensuring tests and offline development never break.*

### 2. "Sign in with Google" (Google OAuth 2.0)
* Allows users to authenticate using their existing Google accounts with one click.
* Checks if the Google email already exists in the Turso database:
  * **Existing User**: Authenticates and redirects to their dashboard.
  * **New User**: Automatically provisions a new identity in Turso with the default `patient` role.
* Issues standard secure signed JWT session cookies (`session_token`) upon completion.
* To activate Google OAuth:
  1. Go to the [Google Cloud Console](https://console.cloud.google.com) (completely free, no credit card required).
  2. Create a new project (e.g., `SecureLoginProject`).
  3. Navigate to **APIs & Services** -> **OAuth consent screen**, choose **External**, enter an app name and email, then save.
  4. Navigate to **APIs & Services** -> **Credentials** -> **Create Credentials** -> **OAuth client ID**.
  5. Application Type: **Web application**.
  6. Authorized redirect URIs: `http://localhost:3000/api/auth/google/callback`.
  7. Copy your Client ID and Client Secret into [`.env`](file:///d:/Project%20Login/.env):
     ```env
     GOOGLE_CLIENT_ID=your_client_id.apps.googleusercontent.com
     GOOGLE_CLIENT_SECRET=your_client_secret
     GOOGLE_CALLBACK_URL=http://localhost:3000/api/auth/google/callback
     ```

---

## 🚀 Installation & Execution Instructions

### Prerequisites
- **Node.js** (v18 or higher)
- **npm** (included with Node.js)
- Two Turso Cloud databases: one for application data and one for the deleted-user archive

### Step 1: Install Dependencies
Open a terminal in the project directory (`d:\Project Login`):
```powershell
npm install
```

### Step 2: Environment Configuration
Create a primary and deleted-users database in Turso, generate an auth token for each, and copy `.env.example` to `.env`. Set these required variables:
```env
PORT=3000
NODE_ENV=development
TURSO_DATABASE_URL=libsql://your-primary-database-your-org.turso.io
TURSO_AUTH_TOKEN=your_primary_database_auth_token
TURSO_DELETED_DB_URL=libsql://your-deleted-users-database-your-org.turso.io
TURSO_DELETED_DB_TOKEN=your_deleted_users_database_auth_token
PEPPER_SECRET=c8f62c8e31a89c9d4b2e7f1a35019a84d720b4119d6a782b54e389921f9c8d23
SESSION_SECRET=e7b45a90d1f34c21980a37b1295fc78a109e25d34f0c78a9e6123456789abcde
OTP_EXPIRY_SECONDS=300
SESSION_MAX_AGE_MS=7200000
```
The application creates its schema and default demonstration accounts on startup. Set all four `TURSO_*` variables in Vercel Project Settings before deployment; never commit `.env` or database tokens.
Existing `database/database.sqlite` and `database/deleted_users.sqlite` files are not automatically imported. Import any data you need into the corresponding Turso databases before deploying; configure production backups through Turso rather than relying on Vercel's temporary filesystem.

### Step 3: Run Automated Test Suite
Verify that all cryptographic, database, and RBAC components pass:
```powershell
npm test
```
The suite currently runs 16 security tests and 10 end-to-end HTTP checks.
The database tests write seed accounts and test records, so use dedicated non-production Turso databases in the test environment.

### Step 4: Start the Server
```powershell
npm start
```
Or with auto-restart on changes:
```powershell
npm run dev
```

The system will start at:
```
http://localhost:3000
```

---

## 🔑 Pre-Configured Test Accounts

| Role | Username / Identifier | Password | Access Level |
| :--- | :--- | :--- | :--- |
| **Administrator** | `michaelnimo139@gmail` (or `michaelnimo139`) | `nimo@139` | Full access: User management, system audit logs, security metrics |
| **Normal User** | `student@example.com` (or `student_user`) | `UserPass@2026` | Standard access: Profile details, personal activity log, RBAC barrier test |

> **Tip:** The login page (`/login.html`) includes **Quick-Fill buttons** that automatically populate these test credentials with one click.

---

## 🧪 Security Testing & Evaluation Walkthrough

Follow these steps to demonstrate and verify each security concept:

### Test 1: User Identification & Registration
1. Navigate to `http://localhost:3000/register.html`.
2. Register a new user:
   - Username: `alice_test`
   - Email: `alice@university.edu`
   - Password: `Password@2026`
   - Role: `Normal User`
3. Attempt to register again with the same username or email:
   - The system immediately rejects the duplicate with an HTTP 409 error: *"Username or email already registered."*

### Test 2: Password Authentication (Salt + Pepper Verification)
1. Go to `http://localhost:3000/login.html`.
2. Enter `alice_test` and an incorrect password (e.g., `WrongPassword123`):
   - The system rejects the attempt with a secure generic error: *"Invalid username/email or password."*
   - Check the terminal: A `PASSWORD_VERIFICATION_FAILURE` security event is logged.
3. Enter the correct password (`Password@2026`):
   - The server computes the HMAC-SHA256 pepper, compares it against the stored bcrypt hash with embedded salt, and accepts the password.
   - You are smoothly transitioned to Step 2: 2FA Verification.

### Test 3: Two-Factor Authentication (OTP Verification)
1. On the 2FA screen (`/verify-otp.html`), observe the **Simulated 2FA Dispatch** banner showing the generated 6-digit code.
2. Enter a wrong code (e.g., `000000`):
   - The system rejects the invalid OTP and displays: *"Incorrect verification code. 2 attempt(s) remaining."*
3. Fail 3 consecutive times:
   - The system revokes the pending 2FA token and redirects back to login with a max-attempts security warning.
4. Log in again and enter the exact 6-digit OTP:
   - The server verifies the OTP against its SHA-256 hash using constant-time comparison, destroys the OTP, creates an authenticated session, and redirects to the authorized dashboard.

### Test 4: Role-Based Access Control (RBAC)
1. Log in as **Normal User** (`student@example.com` / `UserPass@2026`).
2. You will be redirected to `/user-dashboard.html`.
3. Try to access the Administrator Dashboard by typing `http://localhost:3000/admin-dashboard.html` into your browser address bar:
   - The server-side guard blocks the request and immediately serves the **403 Forbidden Access Denied** page.
4. Click the button on the User Dashboard labeled **"Attempt Admin Access (Simulate Privilege Escalation)"**:
   - The server returns an HTTP 403 Forbidden JSON error: *"Access Denied: You do not have permission to access this resource."*
   - Check the server console or the audit log: An `UNAUTHORIZED_ACCESS_ATTEMPT` event is permanently recorded.
5. Log out, then log in as **Administrator** (`michaelnimo139@gmail` / `nimo@139`):
   - You will be redirected to `/admin-dashboard.html`.
   - Observe full administrative privileges: Live security audit logs, user management table, role promotion/demotion controls, and account lock/unlock toggles.

---

## 📜 Technology Stack Summary

- **Runtime**: Node.js (v24 LTS / v18+)
- **Server Framework**: Express.js 5
- **Database Engine**: Turso Cloud via `@libsql/client` (remote, persistent, serverless-compatible)
- **Cryptographic Hashing**: `bcryptjs` (Blowfish-based KDF with automatic 128-bit random salt, work factor 12)
- **Pepper Architecture**: Node.js native `crypto.createHmac` (HMAC-SHA256 with server-side environment secret)
- **2FA Engine**: Node.js native `crypto.randomInt` & `crypto.createHash` (SHA-256 OTP hashing)
- **Timing Defense**: Node.js native `crypto.timingSafeEqual`
- **Brute-Force Defense**: `express-rate-limit`
- **Session Transport**: `cookie-parser` with signed, `HttpOnly`, `SameSite: Lax` cookies
