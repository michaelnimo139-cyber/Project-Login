/**
 * Passport Google OAuth 2.0 Configuration Module
 * Manages Google Sign-In strategy, account provisioning, and user lookup.
 */

const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const { usersRepo } = require('../database/db');
const { hashPassword, generateSecureToken } = require('../utils/crypto');
const { logSecurityEvent, EventTypes } = require('../utils/logger');

function isGoogleOAuthConfigured() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  return Boolean(
    clientId && 
    clientSecret && 
    !clientId.includes('your_google_client_id') && 
    !clientSecret.includes('your_google_client_secret')
  );
}

function initializePassport() {
  if (isGoogleOAuthConfigured()) {
    const callbackURL = process.env.GOOGLE_CALLBACK_URL || 'http://localhost:3000/api/auth/google/callback';

    passport.use(new GoogleStrategy({
      clientID: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      callbackURL: callbackURL
    }, async (accessToken, refreshToken, profile, done) => {
      try {
        const email = profile.emails && profile.emails[0] ? profile.emails[0].value.toLowerCase().trim() : null;
        if (!email) {
          return done(new Error('Google profile did not provide an email address'), null);
        }

        // 1. Check if user already exists in Turso
        let user = await usersRepo.findByLoginIdentifier(email);

        if (user) {
          // If account is locked, reject login
          if (user.status === 'locked') {
            await logSecurityEvent({
              eventType: 'OAUTH_LOGIN_FAILED',
              userId: user.id,
              username: user.username,
              status: 'FAILURE',
              details: `Locked account attempted sign-in via Google OAuth (${email})`
            });
            return done(null, false, { message: 'Your account is locked. Please contact an administrator.' });
          }

          // Update last login
          await usersRepo.updateLastLogin(user.id);

          await logSecurityEvent({
            eventType: 'OAUTH_LOGIN_SUCCESS',
            userId: user.id,
            username: user.username,
            status: 'SUCCESS',
            details: `Existing user authenticated via Google OAuth (Email: ${email}, Role: ${user.role})`
          });

          return done(null, user);
        } else {
          // 2. User does not exist: provision a patient account.
          const baseName = email.split('@')[0].replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 20);
          let uniqueUsername = baseName;

          // Ensure unique username
          const existingUsername = await usersRepo.findByLoginIdentifier(uniqueUsername);
          if (existingUsername) {
            uniqueUsername = `${baseName}_${Math.floor(1000 + Math.random() * 9000)}`;
          }

          // Generate random strong password hash for OAuth account
          const randomSecret = generateSecureToken(32);
          const passwordHash = await hashPassword(randomSecret);

          const newUserId = await usersRepo.createUser(uniqueUsername, email, passwordHash, 'patient');
          const newUser = await usersRepo.findById(newUserId);
          await usersRepo.updateLastLogin(newUserId);

          await logSecurityEvent({
            eventType: EventTypes.REGISTER,
            userId: newUserId,
            username: uniqueUsername,
            status: 'SUCCESS',
            details: `New user account provisioned via Google OAuth with default role 'patient' (${email})`
          });

          return done(null, newUser);
        }
      } catch (err) {
        console.error('[PASSPORT_GOOGLE_ERROR]', err);
        return done(err, null);
      }
    }));
  }
}

module.exports = {
  initializePassport,
  isGoogleOAuthConfigured
};
