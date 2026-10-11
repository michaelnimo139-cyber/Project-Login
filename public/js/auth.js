/**
 * Client-Side Authentication Controller
 * Manages login, OTP verification, and account registration.
 */

// UI Alert Helper
function showAlert(message, type = 'danger') {
  const alertBox = document.getElementById('alertBox');
  if (!alertBox) return;

  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
  alertBox.style.display = 'block';
  alertBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function clearAlert() {
  const alertBox = document.getElementById('alertBox');
  if (alertBox) {
    alertBox.style.display = 'none';
  }
}

// ----------------------------------------------------
// 1. LOGIN PAGE LOGIC
// ----------------------------------------------------
const loginForm = document.getElementById('loginForm');
if (loginForm) {
  // Check for query parameters (e.g. redirected messages)
  const urlParams = new URLSearchParams(window.location.search);
  const msgParam = urlParams.get('message');
  if (msgParam) {
    showAlert(msgParam, 'info');
  }

  // Password visibility toggle
  const toggleBtn = document.getElementById('togglePasswordBtn');
  const passwordInput = document.getElementById('password');
  if (toggleBtn && passwordInput) {
    toggleBtn.addEventListener('click', () => {
      const isPassword = passwordInput.type === 'password';
      passwordInput.type = isPassword ? 'text' : 'password';
      toggleBtn.textContent = isPassword ? 'Hide' : 'Show';
    });
  }

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const submitBtn = document.getElementById('submitBtn');
    const originalText = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span> Verifying Password...';

    const identifier = document.getElementById('identifier').value.trim();
    const password = document.getElementById('password').value;

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password })
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        showAlert(data.error || 'Authentication failed. Please check your credentials.');
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalText;
        return;
      }

      if (data.requires2FA) {
        // Save temporary staging token and simulated OTP preview for student testing
        sessionStorage.setItem('tempToken', data.tempToken);
        sessionStorage.setItem('otpPreview', data.otpPreview || '');
        sessionStorage.setItem('loginUser', JSON.stringify(data.user));

        // Smooth transition to 2FA verification step
        window.location.href = '/verify-otp.html';
      }
    } catch (err) {
      console.error(err);
      showAlert('Unable to connect to authentication server. Please try again.');
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalText;
    }
  });
}

// ----------------------------------------------------
// 2. TWO-FACTOR AUTHENTICATION (OTP) PAGE LOGIC
// ----------------------------------------------------
const otpForm = document.getElementById('otpForm');
if (otpForm) {
  const tempToken = sessionStorage.getItem('tempToken');
  const otpPreview = sessionStorage.getItem('otpPreview');
  const previewDisplay = document.getElementById('otpPreviewDisplay');

  // If no pending 2FA token exists in session, redirect to login
  if (!tempToken) {
    window.location.href = '/login.html?message=Please log in first to receive a verification code.';
  }

  // Display simulated OTP in preview banner
  if (previewDisplay) {
    previewDisplay.textContent = otpPreview || '------';
  }

  // Auto-focus and numeric filter
  const otpInput = document.getElementById('otp');
  if (otpInput) {
    otpInput.focus();
    otpInput.addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/[^0-9]/g, '');
    });
  }

  // Handle OTP form submission
  otpForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const verifyBtn = document.getElementById('verifyBtn');
    const originalText = verifyBtn.innerHTML;
    verifyBtn.disabled = true;
    verifyBtn.innerHTML = '<span class="spinner"></span> Verifying Code...';

    const otp = otpInput.value.trim();
    if (otp.length !== 6) {
      showAlert('Please enter a valid 6-digit verification code.');
      verifyBtn.disabled = false;
      verifyBtn.innerHTML = originalText;
      return;
    }

    try {
      const response = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tempToken, otp })
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        showAlert(data.error || 'Invalid verification code.');
        verifyBtn.disabled = false;
        verifyBtn.innerHTML = originalText;

        // If locked out due to max attempts or expiration
        if (response.status === 403 || data.error?.includes('expired')) {
          sessionStorage.removeItem('tempToken');
          sessionStorage.removeItem('otpPreview');
          setTimeout(() => {
            window.location.href = '/login.html?message=' + encodeURIComponent(data.error);
          }, 2500);
        }
        return;
      }

      // 2FA Verified! Clean up staging storage
      sessionStorage.removeItem('tempToken');
      sessionStorage.removeItem('otpPreview');

      showAlert('Verification successful! Unlocking your dashboard...', 'success');

      // Navigate to authorized dashboard
      setTimeout(() => {
        window.location.href = data.redirectUrl || '/user-dashboard.html';
      }, 700);
    } catch (err) {
      console.error(err);
      showAlert('Failed to contact verification server.');
      verifyBtn.disabled = false;
      verifyBtn.innerHTML = originalText;
    }
  });

  // Handle Resend OTP
  const resendBtn = document.getElementById('resendBtn');
  if (resendBtn) {
    resendBtn.addEventListener('click', async () => {
      resendBtn.disabled = true;
      resendBtn.textContent = 'Resending...';

      try {
        const response = await fetch('/api/auth/resend-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tempToken })
        });

        const data = await response.json();
        if (response.ok && data.success) {
          if (previewDisplay) {
            previewDisplay.textContent = data.otpPreview;
          }
          showAlert('A new verification code has been generated.', 'info');
          if (otpInput) {
            otpInput.value = '';
            otpInput.focus();
          }
        } else {
          showAlert(data.error || 'Failed to resend code.');
        }
      } catch (err) {
        showAlert('Network error while resending code.');
      } finally {
        setTimeout(() => {
          resendBtn.disabled = false;
          resendBtn.textContent = 'Resend Code';
        }, 5000);
      }
    });
  }
}

// ----------------------------------------------------
// 3. REGISTRATION PAGE LOGIC
// ----------------------------------------------------
const registerForm = document.getElementById('registerForm');
if (registerForm) {
  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();

    const username = document.getElementById('username').value.trim();
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;
    const confirmPassword = document.getElementById('confirmPassword').value;
    const role = document.getElementById('role') ? document.getElementById('role').value : 'user';

    if (password !== confirmPassword) {
      showAlert('Passwords do not match. Please re-enter.');
      return;
    }

    if (password.length < 8) {
      showAlert('Password must be at least 8 characters long.');
      return;
    }

    const submitBtn = document.getElementById('submitBtn');
    const originalText = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span> Creating Account...';

    try {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email, password, role })
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        showAlert(data.error || 'Registration failed.');
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalText;
        return;
      }

      showAlert('Registration successful! Redirecting to login...', 'success');
      setTimeout(() => {
        window.location.href = '/login.html?message=Registration successful! Please log in.';
      }, 1500);
    } catch (err) {
      console.error(err);
      showAlert('Unable to complete registration. Server unreachable.');
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalText;
    }
  });
}
