const { Resend } = require('resend');

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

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

    const response = await resend.emails.send({
      from: fromAddress,
      to: [to],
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

function isMailerConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

module.exports = {
  sendMail,
  isMailerConfigured
};