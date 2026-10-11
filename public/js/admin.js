/**
 * Administrator Dashboard Controller
 * Manages user accounts, role-based authorization changes, and security audit log monitoring.
 */

document.addEventListener('DOMContentLoaded', () => {
  loadAdminDashboard();

  // Refresh button
  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      loadAdminDashboard();
      showAdminAlert('Dashboard data refreshed.', 'info');
    });
  }

  // Logout button
  const adminLogoutBtn = document.getElementById('adminLogoutBtn');
  if (adminLogoutBtn) {
    adminLogoutBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch (err) {
        console.error('Logout error:', err);
      } finally {
        window.location.href = '/login.html?message=Logged out successfully.';
      }
    });
  }
});

function showAdminAlert(message, type = 'info') {
  const alertBox = document.getElementById('adminAlert');
  if (!alertBox) return;

  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
  alertBox.style.display = 'block';
  setTimeout(() => {
    alertBox.style.display = 'none';
  }, 4000);
}

async function loadAdminDashboard() {
  try {
    const response = await fetch('/api/admin/overview');
    if (!response.ok) {
      if (response.status === 401) {
        window.location.href = '/login.html?message=Please log in to continue.';
        return;
      }
      if (response.status === 403) {
        window.location.href = '/unauthorized.html';
        return;
      }
      throw new Error('Failed to load admin overview');
    }

    const data = await response.json();
    const { metrics, users, auditLogs } = data;

    // Set navbar admin name
    const meRes = await fetch('/api/auth/me');
    if (meRes.ok) {
      const meData = await meRes.json();
      document.getElementById('navAdminUsername').textContent = meData.user.username;
    }

    // Populate Metrics
    document.getElementById('statTotalUsers').textContent = metrics.totalUsers;
    document.getElementById('statActiveSessions').textContent = metrics.activeSessions;
    document.getElementById('statAdminCount').textContent = metrics.adminCount;
    document.getElementById('statSecurityAlerts').textContent = metrics.securityAlerts;

    // Populate Users Table
    renderUsersTable(users);

    // Populate Security Audit Logs Table
    renderAuditLogsTable(auditLogs);
  } catch (err) {
    console.error('Admin overview loading error:', err);
    showAdminAlert('Error communicating with administration backend.', 'danger');
  }
}

function renderUsersTable(users) {
  const tbody = document.getElementById('usersTableBody');
  if (!users || users.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: #94a3b8;">No registered users found.</td></tr>';
    return;
  }

  tbody.innerHTML = users.map(user => {
    const isUserRole = user.role === 'user';
    const isActive = user.status === 'active';

    return `
      <tr>
        <td style="font-family: monospace; color: #94a3b8;">#${user.id}</td>
        <td><strong>${escapeHtml(user.username)}</strong></td>
        <td style="color: #cbd5e1;">${escapeHtml(user.email)}</td>
        <td>
          <span class="status-tag ${user.role === 'admin' ? 'status-failure' : 'status-active'}">
            ${user.role.toUpperCase()}
          </span>
        </td>
        <td>
          <span class="status-tag ${isActive ? 'status-active' : 'status-failure'}">
            ${user.status.toUpperCase()}
          </span>
        </td>
        <td style="font-size: 0.8rem; color: #94a3b8;">${new Date(user.created_at).toLocaleDateString()}</td>
        <td style="font-size: 0.8rem; color: #94a3b8;">${user.last_login ? new Date(user.last_login).toLocaleTimeString() : 'Never'}</td>
        <td>
          <div style="display: flex; gap: 0.5rem;">
            <button 
              class="btn-sm ${isUserRole ? 'btn-primary' : 'btn-secondary'}" 
              onclick="toggleRole(${user.id}, '${isUserRole ? 'admin' : 'user'}')"
              title="Change authorization role"
            >
              ${isUserRole ? 'Promote to Admin' : 'Demote to User'}
            </button>
            <button 
              class="btn-sm ${isActive ? 'btn-danger' : 'btn-secondary'}" 
              onclick="toggleStatus(${user.id}, '${isActive ? 'locked' : 'active'}')"
              title="Change account lock status"
            >
              ${isActive ? 'Lock' : 'Unlock'}
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function renderAuditLogsTable(logs) {
  const tbody = document.getElementById('auditLogsTableBody');
  if (!logs || logs.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: #94a3b8;">No audit events recorded.</td></tr>';
    return;
  }

  tbody.innerHTML = logs.map(log => {
    const isFail = log.status === 'FAILURE';
    return `
      <tr>
        <td style="font-family: monospace; font-size: 0.8rem; color: #94a3b8;">${new Date(log.timestamp).toLocaleString()}</td>
        <td><strong>${escapeHtml(log.event_type)}</strong></td>
        <td><span style="font-family: monospace; color: #38bdf8;">${escapeHtml(log.username || 'System')}</span></td>
        <td>
          <span class="status-tag ${isFail ? 'status-failure' : 'status-success'}">
            ${log.status}
          </span>
        </td>
        <td style="font-family: monospace; font-size: 0.8rem;">${log.ip_address || '127.0.0.1'}</td>
        <td style="color: #cbd5e1; font-size: 0.825rem;">${escapeHtml(log.details)}</td>
      </tr>
    `;
  }).join('');
}

async function toggleRole(userId, newRole) {
  try {
    const response = await fetch(`/api/admin/users/${userId}/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newRole })
    });
    const data = await response.json();
    if (response.ok && data.success) {
      showAdminAlert(data.message, 'success');
      loadAdminDashboard();
    } else {
      showAdminAlert(data.error || 'Failed to update role.', 'danger');
    }
  } catch (err) {
    showAdminAlert('Network error updating role.', 'danger');
  }
}

async function toggleStatus(userId, status) {
  try {
    const response = await fetch(`/api/admin/users/${userId}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
    const data = await response.json();
    if (response.ok && data.success) {
      showAdminAlert(data.message, 'success');
      loadAdminDashboard();
    } else {
      showAdminAlert(data.error || 'Failed to update status.', 'danger');
    }
  } catch (err) {
    showAdminAlert('Network error updating status.', 'danger');
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
