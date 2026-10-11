const { Resend } = require('resend');

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

/**
 * Robustly parses any object, nested object, or string to extract a clean email string.
 */
function extractEmail(to) {
  if (!to) return 'michaelnimo139@gmail.com';

  // If it's an object, search inside it for an email property
  if (typeof to === 'object' && to !== null) {
    // Check common nested object paths
    const possibleEmail = 
      to.email || 
      to.to || 
      to.recipient || 
      (to.user && to.user.email) || 
      (to.data && to.data.email);

    if (possibleEmail) {
      return extractEmail(possibleEmail);
    }

    // Try finding any property value in the object that looks like an email
    const strObj = JSON.stringify(to);
    const match = strObj.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (match) {
      return match[0];
    }
  }

  // Convert to string and handle "Name <email@domain.com>" format
  const str = String(to).trim();
  const angleBracketMatch = str.match(/<([^>]+)>/);
  if (angleBracketMatch && angleBracketMatch[1]) {
    return angleBracketMatch[1].trim();
  }

  // Handle direct "email@domain.com" or formatted string
  const emailMatch = str.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch) {
    return emailMatch[0];
  }

  return 'michaelnimo139@gmail.com';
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

    console.log('[RESEND DISPATCH] Final recipient email:', recipientEmail);

    const response = await resend.emails.send({
      from: fromAddress,
      to: [recipientEmail],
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