/**
 * Email Transporter and OTP Delivery Module (Nodemailer)
 * Sends real 2FA One-Time Passwords (OTPs) to users' registered email addresses.
 *
 * Configured via environment variables:
 * - EMAIL_USER: Your Gmail address (e.g., yourname@gmail.com)
 * - EMAIL_PASS: Your Google App Password (16-character token from myaccount.google.com/apppasswords)
 * - SMTP_HOST / SMTP_PORT: (Optional) Custom SMTP server if not using Gmail
 */

const nodemailer = require('nodemailer');

// Build SMTP transporter using environment credentials
function createTransporter() {
  const emailUser = process.env.EMAIL_USER;
  const emailPass = process.env.EMAIL_PASS;

  if (!emailUser || !emailPass) {
    return null;
  }

  // If custom SMTP host is defined, use it; otherwise default to Gmail service
  if (process.env.SMTP_HOST) {
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      family: 4, // <-- Add this here
      auth: {
        user: emailUser,
        pass: emailPass
      }
    });
  }

  return nodemailer.createTransport({
    service: 'gmail',
    family: 4, // <-- And add this here
    auth: {
      user: emailUser,
      pass: emailPass
    }
  });
}
/**
 * Checks whether live SMTP credentials are fully configured
 * @returns {boolean}
 */
function isMailerConfigured() {
  return Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS);
}

/**
 * Sends a 6-digit OTP code to the recipient's email address
 *
 * @param {Object} options
 * @param {string} options.to - Recipient email address
 * @param {string} options.username - Recipient username
 * @param {string} options.otp - 6-digit one-time code
 * @param {number} [options.expiryMinutes=5] - Expiration time in minutes
 * @returns {Promise<{ delivered: boolean, messageId?: string, error?: string }>}
 */
async function sendOtpEmail({ to, username, otp, expiryMinutes = 5 }) {
  const transporter = createTransporter();

  // If email credentials are not set in .env, log diagnostic guidance and return
  if (!transporter) {
    console.log(`\n======================================================`);
    console.log(`[MAILER NOTICE] Real SMTP not yet configured in .env.`);
    console.log(`To enable live Gmail delivery, set EMAIL_USER and EMAIL_PASS in .env.`);
    console.log(`Recipient: ${username} <${to}> | OTP Code: [ ${otp} ] (Valid: ${expiryMinutes}m)`);
    console.log(`======================================================\n`);
    return { delivered: false, error: 'SMTP credentials not configured in .env' };
  }

  const senderAddress = process.env.EMAIL_FROM || `Secure Portal <${process.env.EMAIL_USER}>`;

  const mailOptions = {
    from: senderAddress,
    to: to,
    subject: `🔐 Your 2FA Verification Code: ${otp}`,
    text: `Hello ${username},\n\nYour one-time verification code is: ${otp}\n\nThis code will expire in ${expiryMinutes} minutes.\nIf you did not attempt to sign in, please secure your account immediately.\n\nSecure Login Portal`,
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0f172a; margin: 0; padding: 20px; color: #f8fafc; }
          .container { max-width: 500px; margin: 0 auto; background: #1e293b; border-radius: 12px; padding: 30px; border: 1px solid #334155; }
          .header { text-align: center; margin-bottom: 24px; }
          .title { font-size: 20px; font-weight: 700; color: #ffffff; margin: 0; }
          .subtitle { font-size: 14px; color: #94a3b8; margin-top: 6px; }
          .code-box { background: #0f172a; border: 2px dashed #6366f1; border-radius: 8px; padding: 18px; text-align: center; margin: 24px 0; }
          .otp-code { font-family: monospace; font-size: 32px; font-weight: 800; letter-spacing: 6px; color: #38bdf8; margin: 0; }
          .note { font-size: 13px; color: #94a3b8; line-height: 1.5; text-align: center; }
          .warning { font-size: 12px; color: #fca5a5; margin-top: 20px; padding: 10px; background: rgba(239, 68, 68, 0.1); border-radius: 6px; }
          .footer { margin-top: 24px; text-align: center; font-size: 11px; color: #64748b; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1 class="title">Two-Factor Authentication</h1>
            <p class="subtitle">Secure Verification for ${username}</p>
          </div>
          <p style="font-size: 14px; color: #cbd5e1; text-align: center;">Enter this one-time verification code to complete your login:</p>
          <div class="code-box">
            <div class="otp-code">${otp}</div>
          </div>
          <p class="note">This code is valid for <strong>${expiryMinutes} minutes</strong> and can only be used once.</p>
          <div class="warning">
            ⚠️ <strong>Security Notice:</strong> Never share this code with anyone. System administrators will never ask for your verification code.
          </div>
          <div class="footer">
            Secure Login Authentication System • Cybersecurity Student Project
          </div>
        </div>
      </body>
      </html>
    `
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[MAILER OK] Live OTP email dispatched to ${to} (Message ID: ${info.messageId})`);
    return { delivered: true, messageId: info.messageId };
  } catch (err) {
    console.error(`[MAILER ERROR] Failed to send email to ${to}:`, err.message);
    return { delivered: false, error: err.message };
  }
}

module.exports = {
  sendOtpEmail,
  isMailerConfigured,
  createTransporter
};
