const { Resend } = require('resend');

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

/**
 * Deeply extracts a clean email address from strings, objects, or formatted headers.
 */
function extractEmail(to) {
  if (!to) return 'michaelnimo139@gmail.com';
  
  if (typeof to === 'string') {
    // Extract email inside angle brackets <email@domain.com> if present
    const match = to.match(/<([^>]+)>/);
    if (match && match[1]) {
      return match[1].trim();
    }
    return to.trim();
  }
  
  if (typeof to === 'object') {
    const emailProp = to.email || to.mail || to.address;
    if (emailProp) {
      return extractEmail(emailProp);
    }
  }
  
  return String(to).trim();
}

/**
 * Sends an email using Resend API (HTTP)
 */
async function sendMail({ to, subject, html, text }) {
  if (!resend) {
    console.error('[MAILER ERROR] RESEND_API_KEY is missing in environment variables.');
    return { error: new Error('RESEND_API_KEY is not configured') };
  }

  try {
    const fromAddress = process.env.EMAIL_FROM || 'Secure Login Portal <onboarding@resend.dev>';
    const recipientEmail = extractEmail(to);

    console.log('[RESEND DISPATCH] Cleaned recipient email:', recipientEmail);

    const response = await resend.emails.send({
      from: fromAddress,
      to: [recipientEmail], // Resend SDK requires an array or clean string
      subject: subject,
      html: html,
      text: text,
    });

    if (response.error) {
      console.error('[MAILER ERROR]', response.error);
      return { error: response.error };
    }

    console.log('[MAILER SUCCESS] Email dispatched successfully:', response.data.id);
    return { error: null, data: response.data };
  } catch (error) {
    console.error('[MAILER EXCEPTION]', error);
    return { error };
  }
}

/**
 * Convenience helper called by routes/auth.js
 */
async function sendOtpEmail(to, otp) {
  const recipientEmail = extractEmail(to);

  return await sendMail({
    to: recipientEmail,
    subject: 'Secure Login Verification Code',
    html: `
      <div style="font-family: Arial, sans-serif; padding: 20px; background: #f4f6f9; border-radius: 8px; color: #333;">
        <h2 style="color: #2563eb;">Authentication Code</h2>
        <p>Your one-time verification code is:</p>
        <div style="font-size: 28px; font-weight: bold; background: #e0e7ff; color: #1e3a8a; padding: 12px 24px; display: inline-block; border-radius: 6px; letter-spacing: 4px; margin: 10px 0;">
          ${otp}
        </div>
        <p style="font-size: 14px; color: #666;">This code expires in 5 minutes. If you did not request this, please ignore this email.</p>
      </div>
    `,
    text: `Your one-time verification code is: ${otp}. It expires in 5 minutes.`
  });
}

function isMailerConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

module.exports = {
  sendMail,
  sendOtpEmail,
  isMailerConfigured
};