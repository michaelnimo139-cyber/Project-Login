/**
 * User Dashboard Controller
 * Displays user profile, security activity, and allows testing RBAC barriers.
 */

document.addEventListener('DOMContentLoaded', async () => {
  // 1. Fetch user profile and personal activity logs
  try {
    const response = await fetch('/api/user/profile');
    if (!response.ok) {
      if (response.status === 401) {
        window.location.href = '/login.html?message=Session expired. Please log in again.';
        return;
      }
      throw new Error('Failed to load profile');
    }

    const data = await response.json();
    const user = data.user;
    const activity = data.activity || [];

    // Populate user profile elements
    document.getElementById('navUsername').textContent = user.username;
    document.getElementById('userDisplayName').textContent = user.username;
    document.getElementById('profileUsername').textContent = user.username;
    document.getElementById('profileEmail').textContent = user.email;
    document.getElementById('profileCreated').textContent = new Date(user.createdAt).toLocaleString();
    document.getElementById('profileLastLogin').textContent = user.lastLogin ? new Date(user.lastLogin).toLocaleString() : 'First Session';

    // Populate activity table
    const tbody = document.getElementById('userActivityTableBody');
    if (activity.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: #94a3b8;">No security activity logged yet.</td></tr>';
    } else {
      tbody.innerHTML = activity.map(log => `
        <tr>
          <td style="font-family: monospace; font-size: 0.8rem; color: #94a3b8;">${new Date(log.timestamp).toLocaleString()}</td>
          <td><strong>${formatEventType(log.event_type)}</strong></td>
          <td><span class="status-tag status-${log.status.toLowerCase()}">${log.status}</span></td>
          <td style="font-family: monospace; font-size: 0.8rem;">${log.ip_address || '127.0.0.1'}</td>
          <td style="color: #cbd5e1; font-size: 0.85rem;">${escapeHtml(log.details)}</td>
        </tr>
      `).join('');
    }
  } catch (err) {
    console.error('Error fetching user profile:', err);
  }

  // 2. Handle Logout
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch (err) {
        console.error('Logout error:', err);
      } finally {
        window.location.href = '/login.html?message=You have been successfully logged out.';
      }
    });
  }

  // 3. Test Server-Side Authorization Barrier (RBAC)
  const testUnauthorizedBtn = document.getElementById('testUnauthorizedBtn');
  const testResultBox = document.getElementById('testResultBox');

  if (testUnauthorizedBtn && testResultBox) {
    testUnauthorizedBtn.addEventListener('click', async () => {
      testResultBox.style.display = 'block';
      testResultBox.className = 'alert alert-info';
      testResultBox.innerHTML = '<span class="spinner"></span> Querying restricted Admin API endpoint (/api/admin/overview)...';

      try {
        const response = await fetch('/api/admin/overview', {
          headers: { 'Accept': 'application/json' }
        });

        if (response.status === 403) {
          const resData = await response.json();
          testResultBox.className = 'alert alert-danger';
          testResultBox.innerHTML = `
            <strong>🛑 403 FORBIDDEN - SERVER-SIDE BARRIER ENFORCED!</strong><br>
            The server inspected your session role ('user'), rejected your request to the administrator endpoint, and logged the unauthorized attempt in the security audit logs.<br>
            <span style="font-size: 0.75rem; color: #fca5a5;">Server Response: ${resData.error}</span>
          `;
        } else if (response.ok) {
          testResultBox.className = 'alert alert-warning';
          testResultBox.textContent = 'Warning: Request succeeded. You may have administrator privileges.';
        } else {
          testResultBox.className = 'alert alert-warning';
          testResultBox.textContent = `Server responded with status code: ${response.status}`;
        }
      } catch (err) {
        testResultBox.className = 'alert alert-danger';
        testResultBox.textContent = 'Network error testing authorization barrier.';
      }
    });
  }
});

function formatEventType(type) {
  return type
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, l => l.toUpperCase());
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
