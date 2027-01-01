const adminState = {
  token: localStorage.getItem('orbit_admin_token') || '',
  section: 'overview',
  theme: localStorage.getItem('orbit_theme') || 'light',
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function toast(msg, type = 'success') {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (adminState.token) headers.Authorization = `Bearer ${adminState.token}`;
  if (opts.body && typeof opts.body === 'object') {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, { ...opts, headers, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

document.documentElement.setAttribute('data-theme', adminState.theme);
document.getElementById('adm-theme-btn').onclick = () => {
  adminState.theme = adminState.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', adminState.theme);
  localStorage.setItem('orbit_theme', adminState.theme);
};

document.getElementById('admin-login-form').onsubmit = async e => {
  e.preventDefault();
  const errEl = document.getElementById('admin-err');
  errEl.classList.add('hidden');
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: { email: document.getElementById('adm-email').value, password: document.getElementById('adm-pass').value },
    });
    if (res.user.role !== 'admin' && res.user.role !== 'moderator') {
      throw new Error('This account does not have admin privileges.');
    }
    adminState.token = res.token;
    localStorage.setItem('orbit_admin_token', res.token);
    enterAdmin();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
};

document.getElementById('adm-logout-btn').onclick = () => {
  localStorage.removeItem('orbit_admin_token');
  adminState.token = '';
  document.getElementById('admin-shell').classList.add('hidden');
  document.getElementById('admin-gate').classList.remove('hidden');
};

document.querySelectorAll('.admin-nav-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.admin-nav-btn').forEach(b => b.classList.toggle('active', b === btn));
    adminState.section = btn.dataset.sec;
    loadSection();
  };
});

async function enterAdmin() {
  document.getElementById('admin-gate').classList.add('hidden');
  document.getElementById('admin-shell').classList.remove('hidden');
  await loadSection();
}

async function loadSection() {
  const el = document.getElementById('admin-content');
  try {
    if (adminState.section === 'overview') return renderOverview(el);
    if (adminState.section === 'users') return renderUsers(el);
    if (adminState.section === 'verifications') return renderVerifications(el);
    if (adminState.section === 'reports') return renderReports(el);
    if (adminState.section === 'suspicious') return renderSuspicious(el);
    if (adminState.section === 'videos') return renderVideos(el);
    if (adminState.section === 'subscriptions') return renderSubscriptions(el);
    if (adminState.section === 'audit') return renderAudit(el);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function renderOverview(el) {
  const { metrics: m, countryBreakdown } = await api('/api/admin/overview');
  const maxCountry = Math.max(1, ...countryBreakdown.map(c => c.count));
  const adultPct = m.totalUsers ? Math.round((m.adultUsers / m.totalUsers) * 100) : 0;
  const minorPct = 100 - adultPct;

  el.innerHTML = `
    <div class="section-head"><div><h1>Trust, Safety & Analytics</h1><p>Live metrics across isolated 16–17 and 18+ communities.</p></div></div>
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-label">Total Members</div><div class="kpi-val">${m.totalUsers}</div></div>
      <div class="kpi-card"><div class="kpi-label">18+ Adult Cohort</div><div class="kpi-val">${m.adultUsers}</div></div>
      <div class="kpi-card"><div class="kpi-label">16–17 Safe Cohort</div><div class="kpi-val">${m.minorUsers}</div></div>
      <div class="kpi-card"><div class="kpi-label">Active Matches</div><div class="kpi-val">${m.activeMatches}</div></div>
      <div class="kpi-card"><div class="kpi-label">Messages Sent</div><div class="kpi-val">${m.totalMessages}</div></div>
      <div class="kpi-card"><div class="kpi-label">Open Reports</div><div class="kpi-val" style="color:var(--coral-a);">${m.openReports}</div></div>
      <div class="kpi-card"><div class="kpi-label">Pending Verifications</div><div class="kpi-val">${m.pendingVerifications}</div></div>
      <div class="kpi-card"><div class="kpi-label">Active Revenue (USD)</div><div class="kpi-val" style="color:var(--teal);">\$${m.revenueUsd}</div></div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;">
      <div class="panel-card">
        <h3>Age Cohort Isolation Split</h3>
        <div class="bar-row"><span>18+ Adults</span><div class="bar-track"><div class="bar-fill" style="width:${adultPct}%"></div></div><strong>${adultPct}%</strong></div>
        <div class="bar-row"><span>16–17 Teens</span><div class="bar-track"><div class="bar-fill" style="width:${minorPct}%;background:var(--teal);"></div></div><strong>${minorPct}%</strong></div>
        <p style="font-size:12.5px;color:var(--ink-muted);margin-top:14px;">Cross-cohort matching, messaging, and random video connections are blocked at the API and WebSocket layers.</p>
      </div>
      <div class="panel-card">
        <h3>Global Country Distribution</h3>
        ${countryBreakdown.map(c => `
          <div class="bar-row">
            <span>${esc(c.country)}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.round((c.count / maxCountry) * 100)}%"></div></div>
            <strong>${c.count}</strong>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

async function renderUsers(el) {
  const { users } = await api('/api/admin/users');
  el.innerHTML = `
    <div class="section-head"><div><h1>User Management (${users.length})</h1><p>Manage statuses, cohort verification, and memberships.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>User</th><th>Cohort / Age</th><th>Location</th><th>Plan</th><th>Risk</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${users.map(u => `
            <tr>
              <td>
                <div style="display:flex;align-items:center;gap:10px;">
                  <img src="${esc(u.avatar || '/images/card_lisbon.svg')}" style="width:36px;height:36px;border-radius:50%;object-fit:cover;" />
                  <div><strong>${esc(u.display_name)} ${u.is_verified ? '✓' : ''}</strong><div style="font-size:12px;color:var(--ink-muted);">${esc(u.email || u.username)}</div></div>
                </div>
              </td>
              <td><span class="pill ${u.age_cohort === 'minor' ? 'ok' : 'info'}">${u.age_cohort} (${u.age})</span></td>
              <td>${esc(u.city)}, ${esc(u.country)}</td>
              <td><span class="pill ${u.subscription_tier === 'premium' ? 'warn' : ''}">${u.subscription_tier}</span></td>
              <td><span class="pill ${u.risk_score >= 40 ? 'bad' : u.risk_score > 0 ? 'warn' : 'ok'}">${u.risk_score}</span></td>
              <td><span class="pill ${u.status === 'active' ? 'ok' : 'bad'}">${u.status}</span></td>
              <td>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  ${u.status === 'active'
                    ? `<button class="btn-secondary" style="padding:4px 10px;font-size:11.5px;" data-u-status="${u.id}:suspended">Suspend</button>
                       <button class="btn-danger" style="padding:4px 10px;font-size:11.5px;" data-u-status="${u.id}:banned">Ban</button>`
                    : `<button class="btn-secondary" style="padding:4px 10px;font-size:11.5px;" data-u-status="${u.id}:active">Restore</button>`}
                  <button class="btn-secondary" style="padding:4px 10px;font-size:11.5px;" data-u-tier="${u.id}:${u.subscription_tier === 'premium' ? 'free' : 'premium'}">
                    ${u.subscription_tier === 'premium' ? 'Set Free' : 'Grant Prem'}
                  </button>
                </div>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
  el.querySelectorAll('[data-u-status]').forEach(btn => {
    btn.onclick = async () => {
      const [id, status] = btn.dataset.uStatus.split(':');
      await api(`/api/admin/users/${id}/status`, { method: 'PATCH', body: { status } });
      toast(`User updated to ${status}`);
      renderUsers(el);
    };
  });
  el.querySelectorAll('[data-u-tier]').forEach(btn => {
    btn.onclick = async () => {
      const [id, tier] = btn.dataset.uTier.split(':');
      await api(`/api/admin/users/${id}/subscription`, { method: 'PATCH', body: { tier } });
      toast(`Plan set to ${tier}`);
      renderUsers(el);
    };
  });
}

async function renderVerifications(el) {
  const { verifications } = await api('/api/admin/verifications');
  el.innerHTML = `
    <div class="section-head"><div><h1>Profile Verification Queue</h1><p>Approve or reject verified profile badges.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>User</th><th>Cohort</th><th>Method</th><th>Note</th><th>Status</th><th>Decision</th></tr></thead>
        <tbody>
          ${verifications.map(v => `
            <tr>
              <td><strong>${esc(v.display_name)}</strong> (${v.age}) · ${esc(v.country)}</td>
              <td><span class="pill ${v.age_cohort === 'minor' ? 'ok' : 'info'}">${v.age_cohort}</span></td>
              <td>${esc(v.method)}</td>
              <td>${esc(v.note)}</td>
              <td><span class="pill ${v.status === 'approved' ? 'ok' : v.status === 'rejected' ? 'bad' : 'warn'}">${v.status}</span></td>
              <td>
                ${v.status === 'pending' ? `
                  <button class="btn-secondary" style="padding:5px 10px;font-size:12px;" data-vr="${v.id}:approved">Approve ✓</button>
                  <button class="btn-danger" style="padding:5px 10px;font-size:12px;" data-vr="${v.id}:rejected">Reject</button>
                ` : 'Reviewed'}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
  el.querySelectorAll('[data-vr]').forEach(btn => {
    btn.onclick = async () => {
      const [id, decision] = btn.dataset.vr.split(':');
      await api(`/api/admin/verifications/${id}/review`, { method: 'POST', body: { decision } });
      toast(`Verification ${decision}`);
      renderVerifications(el);
    };
  });
}

async function renderReports(el) {
  const { reports } = await api('/api/admin/reports');
  el.innerHTML = `
    <div class="section-head"><div><h1>Reports & Complaints</h1><p>Investigate reports from profiles, chats, and random video rooms.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Source</th><th>Reporter</th><th>Reported User</th><th>Reason & Details</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${reports.map(r => `
            <tr>
              <td><span class="pill info">${esc(r.source)}</span></td>
              <td>${esc(r.reporter_name)}</td>
              <td><strong>${esc(r.target_name)}</strong> <span class="pill bad">Risk ${r.target_risk}</span></td>
              <td><strong>${esc(r.reason)}</strong><div style="font-size:12px;color:var(--ink-secondary);">${esc(r.details)}</div></td>
              <td><span class="pill ${r.status === 'resolved' ? 'ok' : r.status === 'open' ? 'bad' : 'warn'}">${r.status}</span></td>
              <td>
                <div style="display:flex;gap:6px;">
                  <button class="btn-secondary" style="padding:4px 10px;font-size:11.5px;" data-rep="${r.id}:resolved:0">Resolve</button>
                  <button class="btn-danger" style="padding:4px 10px;font-size:11.5px;" data-rep="${r.id}:resolved:1">Resolve & Ban</button>
                </div>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
  el.querySelectorAll('[data-rep]').forEach(btn => {
    btn.onclick = async () => {
      const [id, status, ban] = btn.dataset.rep.split(':');
      await api(`/api/admin/reports/${id}`, { method: 'PATCH', body: { status, banTarget: ban === '1' } });
      toast(ban === '1' ? 'Report resolved & user banned' : 'Report resolved');
      renderReports(el);
    };
  });
}

async function renderSuspicious(el) {
  const { accounts } = await api('/api/admin/suspicious');
  el.innerHTML = `
    <div class="section-head"><div><h1>Suspicious Account Detection</h1><p>Automated risk scoring from spam filters, moderation alerts, and user reports.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Account</th><th>Cohort</th><th>Risk Score</th><th>Reports</th><th>Bio Snippet</th><th>Status</th></tr></thead>
        <tbody>
          ${accounts.map(a => `
            <tr>
              <td><strong>${esc(a.display_name)}</strong><div style="font-size:12px;color:var(--ink-muted);">${esc(a.email)}</div></td>
              <td><span class="pill info">${a.age_cohort}</span></td>
              <td><span class="pill ${a.risk_score >= 40 ? 'bad' : 'warn'}">${a.risk_score}/100</span></td>
              <td>${a.report_count}</td>
              <td style="max-width:260px;">${esc(a.bio)}</td>
              <td><span class="pill ${a.status === 'active' ? 'warn' : 'bad'}">${a.status}</span></td>
            </tr>
          `).join('') || '<tr><td colspan="6" style="text-align:center;">No suspicious accounts detected.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
}

async function renderVideos(el) {
  const { sessions } = await api('/api/admin/video-sessions');
  el.innerHTML = `
    <div class="section-head"><div><h1>Video-Chat Moderation Log</h1><p>Monitor random video rooms with instant termination controls.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Room ID</th><th>Participants</th><th>Cohort</th><th>Filter</th><th>Flagged</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>
          ${sessions.map(s => `
            <tr>
              <td><code>${esc(s.room_id)}</code></td>
              <td>${esc(s.user_a_name)} ↔ ${esc(s.user_b_name || 'Waiting')}</td>
              <td><span class="pill ${s.cohort === 'minor' ? 'ok' : 'info'}">${s.cohort}</span></td>
              <td>${esc(s.country_filter || 'Global')} / ${esc(s.language_filter || 'Any')}</td>
              <td>${s.flagged ? `<span class="pill bad">Flagged</span> <small>${esc(s.flag_reason)}</small>` : '<span class="pill ok">Clean</span>'}</td>
              <td><span class="pill ${s.status === 'active' ? 'ok' : s.status === 'terminated' ? 'bad' : ''}">${s.status}</span></td>
              <td>${s.status === 'active' ? `<button class="btn-danger" style="padding:4px 10px;font-size:11.5px;" data-term="${s.id}">Terminate</button>` : '—'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
  el.querySelectorAll('[data-term]').forEach(btn => {
    btn.onclick = async () => {
      await api(`/api/admin/video-sessions/${btn.dataset.term}/terminate`, { method: 'POST' });
      toast('Video session terminated.');
      renderVideos(el);
    };
  });
}

async function renderSubscriptions(el) {
  const { subscriptions } = await api('/api/admin/subscriptions');
  el.innerHTML = `
    <div class="section-head"><div><h1>Subscription Management</h1><p>Active and historical Orbit Premium memberships.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Member</th><th>Cohort</th><th>Plan</th><th>Amount</th><th>Status</th><th>Expires</th></tr></thead>
        <tbody>
          ${subscriptions.map(s => `
            <tr>
              <td><strong>${esc(s.display_name)}</strong><div style="font-size:12px;color:var(--ink-muted);">${esc(s.email)}</div></td>
              <td>${esc(s.age_cohort)}</td>
              <td>${esc(s.plan)}</td>
              <td>\$${(s.amount_cents / 100).toFixed(2)} ${s.currency}</td>
              <td><span class="pill ${s.status === 'active' ? 'ok' : 'bad'}">${s.status}</span></td>
              <td>${esc(String(s.expires_at).slice(0, 10))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

async function renderAudit(el) {
  const { logs } = await api('/api/admin/audit-logs');
  el.innerHTML = `
    <div class="section-head"><div><h1>Admin Audit Logs</h1><p>Traceable log of moderation and trust actions.</p></div></div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Timestamp</th><th>Actor</th><th>Action</th><th>Target</th><th>Metadata</th></tr></thead>
        <tbody>
          ${logs.map(l => `
            <tr>
              <td>${esc(l.created_at)}</td>
              <td>${esc(l.actor_name || 'System')}</td>
              <td><code>${esc(l.action)}</code></td>
              <td>${esc(l.target_type)} #${esc(l.target_id)}</td>
              <td><small>${esc(l.meta_json)}</small></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

// Auto-resume if admin token already present
(async function init() {
  if (adminState.token) {
    try {
      await api('/api/admin/overview');
      await enterAdmin();
    } catch {
      localStorage.removeItem('orbit_admin_token');
      adminState.token = '';
    }
  }
})();
