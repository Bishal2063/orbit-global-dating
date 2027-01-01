/* Orbit — Global Dating & Social Video Chat SPA */
const state = {
  user: null,
  token: localStorage.getItem('orbit_token') || '',
  activeTab: 'discover',
  ws: null,
  theme: localStorage.getItem('orbit_theme') || 'light',
  notifications: [],
  unreadMessages: 0,
  likesReceivedCount: 0,

  // Discover state
  deck: [],
  filterMeta: { countries: [], cities: [], languages: [], interests: [] },
  filters: { country: '', city: '', language: '', interest: '', maxDistance: '', global: 'true', verifiedOnly: 'false' },
  cardPhotoIdx: 0,

  // Likes state
  likesData: { likesReceived: [], likesSent: [], totalReceived: 0 },

  // Matches & Chat state
  matches: [],
  activeMatchId: null,
  activeMessages: [],
  activePartner: null,
  typingPartner: false,
  typingTimer: null,
  mediaRecorder: null,
  recChunks: [],
  recStartedAt: 0,
  recTimerInterval: null,

  // Live Video state
  video: {
    active: false,
    waiting: false,
    isLivePeer: false,
    roomId: null,
    sessionId: null,
    peerMinimal: null,
    peerFull: null,
    myConsent: false,
    peerConsent: false,
    revealed: false,
    micOn: true,
    camOn: true,
    country: 'Global',
    language: 'Any',
    messages: [],
    localStream: null,
    pc: null,
    fallbackTimer: null,
  },
};

const ALL_INTERESTS = [
  'Travel', 'Coffee', 'Photography', 'Indie Music', 'Hiking', 'Cooking', 'Art Museums',
  'Surfing', 'Film', 'Books', 'Yoga', 'Running', 'Coding', 'Gaming', 'Languages',
  'Vinyl Records', 'Podcasts', 'Foodie', 'Cycling', 'Architecture', 'Guitar', 'Anime',
];
const ALL_LANGUAGES = ['English', 'Nepali', 'Japanese', 'Spanish', 'Portuguese', 'French', 'German', 'Hindi', 'Mandarin', 'Italian', 'Korean', 'Marathi'];
const GLOBAL_COUNTRIES = [
  'Nepal', 'Japan', 'Portugal', 'Brazil', 'United Kingdom', 'India', 'France', 'Canada',
  'Spain', 'Germany', 'Thailand', 'Singapore', 'UAE', 'Kenya', 'Nigeria', 'Egypt',
  'Argentina', 'Mexico', 'Netherlands', 'Italy', 'Turkey', 'Philippines', 'Bangladesh',
  'Sri Lanka', 'South Korea', 'USA', 'Australia',
];
const GLOBAL_CITIES = [
  'Kathmandu', 'Pokhara', 'Bangkok', 'Singapore', 'Dubai', 'Nairobi', 'Lagos', 'Cairo',
  'Buenos Aires', 'Mexico City', 'Amsterdam', 'Rome', 'Istanbul', 'Manila', 'Dhaka',
  'Colombo', 'Tokyo', 'Osaka', 'Seoul', 'Lisbon', 'London', 'Paris', 'Berlin', 'Madrid',
  'New York', 'Vancouver', 'Rio de Janeiro', 'Mumbai', 'Sydney',
];

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, type = '') {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 220);
  }, 3200);
}

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === 'object') {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, { ...opts, headers, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', state.theme);
  localStorage.setItem('orbit_theme', state.theme);
  const icon = state.theme === 'dark' ? '☀️' : '🌙';
  document.getElementById('auth-theme-btn').textContent = icon;
  document.getElementById('header-theme-btn').textContent = icon;
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function openModal(html) {
  const root = document.getElementById('modal-root');
  document.getElementById('modal-card').innerHTML = html;
  root.classList.remove('hidden');
}
function closeModal() {
  document.getElementById('modal-root').classList.add('hidden');
  document.getElementById('modal-card').innerHTML = '';
}
document.getElementById('modal-root').addEventListener('click', e => {
  if (e.target.id === 'modal-root') closeModal();
});

// ---------- AUTH & BOOT ----------
function bindAuthEvents() {
  document.getElementById('auth-theme-btn').onclick = () => setTheme(state.theme === 'dark' ? 'light' : 'dark');
  document.getElementById('header-theme-btn').onclick = async () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (state.user) api('/api/profile', { method: 'PUT', body: { themePreference: next } }).catch(() => {});
  };

  document.querySelectorAll('.auth-tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.auth-tab').forEach(t => t.classList.toggle('active', t === tab));
      const mode = tab.dataset.authMode;
      document.getElementById('login-form').classList.toggle('hidden', mode !== 'login');
      document.getElementById('register-form').classList.toggle('hidden', mode !== 'register');
      document.getElementById('auth-error').classList.add('hidden');
    };
  });

  document.getElementById('reg-provider').onchange = e => {
    const isPhone = e.target.value === 'phone';
    document.getElementById('reg-email-wrap').classList.toggle('hidden', isPhone);
    document.getElementById('reg-phone-wrap').classList.toggle('hidden', !isPhone);
  };

  document.getElementById('reg-dob').onchange = e => {
    const dob = new Date(e.target.value);
    const today = new Date();
    let age = today.getUTCFullYear() - dob.getUTCFullYear();
    const m = today.getUTCMonth() - dob.getUTCMonth();
    if (m < 0 || (m === 0 && today.getUTCDate() < dob.getUTCDate())) age--;
    document.getElementById('reg-minor-notice').classList.toggle('hidden', !(age >= 16 && age < 18));
    const errEl = document.getElementById('auth-error');
    if (age < 16) {
      errEl.textContent = 'Orbit requires users to be at least 16 years old.';
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  };

  document.getElementById('login-form').onsubmit = async e => {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    errEl.classList.add('hidden');
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: {
          identifier: document.getElementById('login-identifier').value,
          password: document.getElementById('login-password').value,
        },
      });
      await finishLogin(data);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  };

  document.getElementById('register-form').onsubmit = async e => {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    errEl.classList.add('hidden');
    try {
      const provider = document.getElementById('reg-provider').value;
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: {
          provider,
          email: document.getElementById('reg-email').value,
          phone: document.getElementById('reg-phone').value,
          password: document.getElementById('reg-password').value,
          dob: document.getElementById('reg-dob').value,
          displayName: document.getElementById('reg-name').value,
          city: document.getElementById('reg-city').value,
          gender: document.getElementById('reg-gender').value,
          guardianSafeguardAck: document.getElementById('reg-guardian-ack').checked,
        },
      });
      toast(data.ageCohortNote || 'Welcome to Orbit!', 'success');
      await finishLogin(data);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  };

  const showAuthErr = err => {
    const errEl = document.getElementById('auth-error');
    errEl.textContent = err.message || 'Sign-in failed.';
    errEl.classList.remove('hidden');
    toast(err.message || 'Sign-in failed.', 'error');
  };

  document.getElementById('btn-google-auth').onclick = async () => {
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { demoProvider: 'google' } });
      await finishLogin(data);
      toast('Signed in with Google demo account', 'success');
    } catch (err) { showAuthErr(err); }
  };
  document.getElementById('btn-apple-auth').onclick = async () => {
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { demoProvider: 'apple' } });
      await finishLogin(data);
      toast('Signed in with Apple demo account', 'success');
    } catch (err) { showAuthErr(err); }
  };

  document.getElementById('demo-adult-btn').onclick = async () => {
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email: 'demo@orbit.app', password: 'OrbitDemo2026!' } });
      await finishLogin(data);
    } catch (err) { showAuthErr(err); }
  };
  document.getElementById('demo-minor-btn').onclick = async () => {
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email: 'teen@orbit.app', password: 'OrbitTeen2026!' } });
      await finishLogin(data);
      toast('Entered 16–17 Protected Experience', 'success');
    } catch (err) { showAuthErr(err); }
  };

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.getElementById('header-premium-btn')?.classList.add('hidden');
  document.getElementById('header-notif-btn').onclick = openNotificationsModal;
}

async function finishLogin(data) {
  state.token = data.token;
  localStorage.setItem('orbit_token', data.token);
  state.user = data.user;
  if (data.user.themePreference) setTheme(data.user.themePreference);
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  updateHeaderUI();
  connectWebSocket();
  await refreshCounts();
  switchTab('discover');
}

function updateHeaderUI() {
  if (!state.user) return;
  const badge = document.getElementById('header-cohort-badge');
  if (state.user.ageCohort === 'minor') {
    badge.className = 'cohort-badge minor';
    badge.textContent = '🛡️ 16–17 Safe Space';
  } else {
    badge.className = 'cohort-badge adult';
    badge.textContent = '18+ Global';
  }
  document.getElementById('header-premium-btn')?.classList.add('hidden');
  document.getElementById('header-admin-link').classList.toggle('hidden', state.user.role !== 'admin' && state.user.role !== 'moderator');

  const likesBadge = document.getElementById('nav-likes-badge');
  likesBadge.textContent = state.likesReceivedCount;
  likesBadge.classList.toggle('hidden', state.likesReceivedCount <= 0);

  const matchBadge = document.getElementById('nav-matches-badge');
  matchBadge.textContent = state.unreadMessages;
  matchBadge.classList.toggle('hidden', state.unreadMessages <= 0);

  const nBadge = document.getElementById('notif-badge');
  const unreadNotifs = state.notifications.filter(n => !n.is_read).length;
  nBadge.textContent = unreadNotifs;
  nBadge.classList.toggle('hidden', unreadNotifs <= 0);
}

async function refreshCounts() {
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.unreadMessages = me.unreadMessages;
    state.likesReceivedCount = me.likesReceivedCount;
    state.notifications = me.notifications || [];
    updateHeaderUI();
  } catch {
    // ignore
  }
}

// ---------- WEBSOCKET REAL-TIME ----------
function connectWebSocket() {
  if (state.ws) state.ws.close();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  state.ws = ws;

  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'auth', token: state.token }));
  };

  ws.onmessage = async ev => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'new_message') {
      if (state.activeTab === 'matches' && state.activeMatchId === msg.matchId) {
        if (!state.activeMessages.some(m => m.id === msg.message.id)) {
          state.activeMessages.push(msg.message);
          renderChatMessages();
        }
        api(`/api/matches/${msg.matchId}/read`, { method: 'POST' }).catch(() => {});
      } else {
        state.unreadMessages++;
        updateHeaderUI();
        toast(`New message: ${msg.message.body.slice(0, 42)}`);
      }
    } else if (msg.type === 'typing' && state.activeMatchId === msg.matchId) {
      state.typingPartner = msg.isTyping;
      const el = document.getElementById('typing-el');
      if (el) el.classList.toggle('hidden', !msg.isTyping);
    } else if (msg.type === 'messages_read' && state.activeMatchId === msg.matchId) {
      state.activeMessages.forEach(m => { if (m.sender_id === state.user.id) m.is_read = 1; });
      renderChatMessages();
    } else if (msg.type === 'new_match') {
      toast(`It's a Match with ${msg.partner.displayName}!`, 'success');
      showMatchModal(msg.partner, msg.matchId);
      api('/api/matches').then(d => { state.matches = d.matches || []; }).catch(() => {});
      refreshCounts();
    } else if (msg.type === 'presence') {
      const m = state.matches.find(x => x.partner.id === msg.userId);
      if (m) m.partner.online = msg.online;
    } else if (msg.type === 'video_waiting') {
      state.video.waiting = true;
      renderVideoView();
    } else if (msg.type === 'video_matched') {
      state.video.waiting = false;
      state.video.active = true;
      state.video.isLivePeer = true;
      state.video.roomId = msg.roomId;
      state.video.sessionId = msg.sessionId;
      state.video.peerMinimal = msg.peerMinimal;
      state.video.peerFull = null;
      state.video.myConsent = false;
      state.video.peerConsent = false;
      state.video.revealed = false;
      state.video.messages = [{ from: 'System', body: `Connected live with ${msg.peerMinimal.firstName} (${msg.peerMinimal.country})!` }];
      renderVideoView();
      await setupWebRTCPeer(msg.initiator, msg.peerMinimal.id);
    } else if (msg.type === 'webrtc_offer') {
      await handleWebRTCOffer(msg);
    } else if (msg.type === 'webrtc_answer' && state.video.pc) {
      await state.video.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
    } else if (msg.type === 'webrtc_ice' && state.video.pc && msg.candidate) {
      await state.video.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
    } else if (msg.type === 'video_chat_msg') {
      state.video.messages.push({ from: msg.from, body: msg.body });
      renderVideoChatLog();
    } else if (msg.type === 'video_consent_requested') {
      state.video.peerConsent = true;
      toast('Your chat partner wants to mutually reveal full profiles!', 'success');
      renderVideoView();
    } else if (msg.type === 'video_profile_revealed') {
      state.video.revealed = true;
      state.video.peerFull = msg.peerFull;
      toast('Mutual consent reached — full profile unlocked!', 'success');
      renderVideoView();
    } else if (msg.type === 'video_peer_left' || msg.type === 'video_terminated') {
      toast(msg.reason || 'Partner disconnected.');
      endVideoSession(false);
    }
  };
}

// ---------- NAVIGATION ----------
async function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.tab === tab));
  if (tab === 'discover') {
    await loadDiscover();
  } else if (tab === 'likes') {
    await loadLikes();
  } else if (tab === 'matches') {
    await loadMatches();
  } else if (tab === 'video') {
    renderVideoView();
  } else if (tab === 'profile') {
    await refreshCounts();
    renderProfileView();
  }
}

// ---------- 1. DISCOVER (SWIPE DECK) ----------
async function loadDiscover() {
  const qs = new URLSearchParams(state.filters).toString();
  const data = await api(`/api/discover?${qs}`);
  state.deck = data.profiles || [];
  state.filterMeta = data.filters || state.filterMeta;
  state.cardPhotoIdx = 0;
  renderDiscoverView();
}

function renderDiscoverView() {
  const main = document.getElementById('app-main');
  const activeFilterCount = [state.filters.country, state.filters.city, state.filters.language, state.filters.interest].filter(Boolean).length
    + (state.filters.verifiedOnly === 'true' ? 1 : 0);

  const top = state.deck[0];
  const next = state.deck[1];

  main.innerHTML = `
    <div class="discover-layout">
      <div class="deck-column">
        <div class="deck-toolbar">
          <div>
            <h1 style="font-size:24px;font-weight:800;">Discover</h1>
            <p style="font-size:12.5px;color:var(--ink-secondary);">
              ${state.user.ageCohort === 'minor' ? '16–17 Protected Community' : 'Global 18+ Discovery'} · ${state.deck.length} nearby & worldwide
            </p>
          </div>
          <button class="filter-pill-btn" id="open-filters-btn">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>
            Filters ${activeFilterCount ? `(${activeFilterCount})` : ''}
          </button>
        </div>

        <div class="swipe-stage" id="swipe-stage">
          ${top ? `
            ${next ? renderSwipeCardMarkup(next, true) : ''}
            ${renderSwipeCardMarkup(top, false)}
          ` : `
            <div class="empty-state">
              <div style="font-size:44px;">🌍</div>
              <h3>You've seen everyone here</h3>
              <p style="font-size:14px;color:var(--ink-secondary);max-width:260px;">Adjust your global discovery filters or check back as new people join Orbit.</p>
              <button class="btn-secondary" id="reset-filters-btn">Reset Global Filters</button>
            </div>
          `}
        </div>

        <div class="swipe-actions">
          <button class="act-btn undo" id="act-undo" title="Undo last swipe" aria-label="Undo swipe">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>
          </button>
          <button class="act-btn skip" id="act-skip" title="Skip (Left arrow)" aria-label="Skip profile">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
          <button class="act-btn super" id="act-super" title="Super Like (Up arrow)" aria-label="Super Like profile">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          </button>
          <button class="act-btn like" id="act-like" title="Like (Right arrow)" aria-label="Like profile">
            <svg width="27" height="27" viewBox="0 0 24 24" fill="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          </button>
          <button class="act-btn boost" id="act-boost" title="Boost profile" aria-label="Boost profile">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          </button>
        </div>
      </div>

      <aside class="deck-sidebar">
        <h3>Your Orbit Snapshot</h3>
        <div class="stat-mini"><span>Safety cohort</span><strong>${state.user.ageCohort === 'minor' ? '16–17 Only' : '18+ Only'}</strong></div>
        <div class="stat-mini"><span>Discovery mode</span><strong>${state.filters.global === 'true' ? 'Global' : 'Distance'}</strong></div>
        <div class="stat-mini"><span>Super Likes</span><strong>Unlimited</strong></div>
        <div class="stat-mini"><span>Undo &amp; Boost</span><strong>Unlimited</strong></div>
        <div class="stat-mini"><span>Likes waiting</span><strong>${state.likesReceivedCount}</strong></div>
        <div class="stat-mini"><span>Plan</span><strong>All Features Free ✨</strong></div>
        <p style="font-size:12px;color:var(--ink-muted);margin-top:14px;line-height:1.5;">
          💡 Tip: Drag cards left/right, tap top edges to browse photos, or use arrow keys. Exact GPS locations are never shown.
        </p>
        <button class="btn-secondary" style="width:100%;margin-top:14px;" id="sidebar-video-cta">🎥 Start Live Video Chat</button>
      </aside>
    </div>
  `;

  document.getElementById('open-filters-btn').onclick = openFiltersModal;
  document.getElementById('sidebar-video-cta').onclick = () => switchTab('video');
  const resetBtn = document.getElementById('reset-filters-btn');
  if (resetBtn) resetBtn.onclick = () => {
    state.filters = { country: '', city: '', language: '', interest: '', maxDistance: '', global: 'true', verifiedOnly: 'false' };
    loadDiscover();
  };

  document.getElementById('act-skip').onclick = () => performSwipe('skip');
  document.getElementById('act-like').onclick = () => performSwipe('like');
  document.getElementById('act-super').onclick = () => performSwipe('superlike');
  document.getElementById('act-undo').onclick = handleUndo;
  document.getElementById('act-boost').onclick = handleBoost;

  if (top) bindSwipeGestures(top);
}

function renderSwipeCardMarkup(p, isBehind) {
  const photos = p.photos?.length ? p.photos : [{ url: '/images/card_lisbon.svg' }];
  const idx = isBehind ? 0 : Math.min(state.cardPhotoIdx, photos.length - 1);
  const photo = photos[idx];
  const distText = p.approxDistanceKm ? `· ~${p.approxDistanceKm.toLocaleString()} km` : '';

  return `
    <article class="swipe-card ${isBehind ? 'behind' : ''}" id="${isBehind ? 'behind-card' : 'active-card'}" data-user-id="${p.id}">
      <img src="${esc(photo.url)}" alt="${esc(p.displayName)}" />
      <div class="gallery-bars">
        ${photos.map((_, i) => `<div class="gallery-bar ${i === idx ? 'active' : ''}"></div>`).join('')}
      </div>
      ${!isBehind ? `
        <button class="card-more-btn" id="card-detail-btn" title="View full profile & safety options">⋯</button>
        <div class="gallery-tap-zones">
          <div id="tap-prev-photo"></div>
          <div id="tap-next-photo"></div>
        </div>
        <div class="swipe-stamp like" id="stamp-like">LIKE</div>
        <div class="swipe-stamp skip" id="stamp-skip">SKIP</div>
        <div class="swipe-stamp super" id="stamp-super">SUPER LIKE</div>
      ` : ''}
      <div class="card-overlay">
        <div class="card-title-row">
          <h2>${esc(p.displayName)}</h2>
          <span class="card-age">${p.age}</span>
          ${p.isVerified ? `<span class="verified-icon" title="Verified Profile">✓</span>` : ''}
          ${p.online ? `<span class="online-dot" title="Online now"></span>` : ''}
        </div>
        <div class="card-loc">
          📍 ${esc(p.city)}, ${esc(p.country)} ${distText}
        </div>
        <p class="card-bio">${esc(p.bio)}</p>
        <div class="chip-row">
          ${(p.interests || []).slice(0, 4).map(i => `<span class="card-chip">${esc(i)}</span>`).join('')}
          ${(p.languages || []).slice(0, 2).map(l => `<span class="card-chip">🗣 ${esc(l)}</span>`).join('')}
        </div>
      </div>
    </article>
  `;
}

function bindSwipeGestures(profile) {
  const card = document.getElementById('active-card');
  if (!card) return;
  const photos = profile.photos || [];

  document.getElementById('tap-prev-photo')?.addEventListener('click', e => {
    e.stopPropagation();
    if (photos.length <= 1) return;
    state.cardPhotoIdx = (state.cardPhotoIdx - 1 + photos.length) % photos.length;
    renderDiscoverView();
  });
  document.getElementById('tap-next-photo')?.addEventListener('click', e => {
    e.stopPropagation();
    if (photos.length <= 1) return;
    state.cardPhotoIdx = (state.cardPhotoIdx + 1) % photos.length;
    renderDiscoverView();
  });
  document.getElementById('card-detail-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    openProfileDetailModal(profile);
  });

  let startX = 0, startY = 0, dx = 0, dy = 0, dragging = false;
  card.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0; dy = 0;
    card.classList.add('dragging');
  });

  const onMove = e => {
    if (!dragging) return;
    dx = e.clientX - startX;
    dy = e.clientY - startY;
    card.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx * 0.045}deg)`;
    const likeStamp = document.getElementById('stamp-like');
    const skipStamp = document.getElementById('stamp-skip');
    const superStamp = document.getElementById('stamp-super');
    if (likeStamp) likeStamp.style.opacity = Math.max(0, Math.min(1, dx / 110));
    if (skipStamp) skipStamp.style.opacity = Math.max(0, Math.min(1, -dx / 110));
    if (superStamp) superStamp.style.opacity = Math.max(0, Math.min(1, -dy / 100));
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    card.classList.remove('dragging');
    if (dx > 105) performSwipe('like');
    else if (dx < -105) performSwipe('skip');
    else if (dy < -100) performSwipe('superlike');
    else {
      card.style.transform = '';
      ['stamp-like', 'stamp-skip', 'stamp-super'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.opacity = 0;
      });
    }
  };
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerup', onUp, { passive: true });
  card.addEventListener('pointercancel', onUp);
}

async function performSwipe(action) {
  const target = state.deck[0];
  if (!target) return;

  const card = document.getElementById('active-card');
  if (card) {
    if (action === 'like') card.style.transform = 'translate(520px, -40px) rotate(22deg)';
    if (action === 'skip') card.style.transform = 'translate(-520px, -40px) rotate(-22deg)';
    if (action === 'superlike') card.style.transform = 'translate(0px, -540px) rotate(0deg)';
    card.style.opacity = '0';
  }

  try {
    const res = await api('/api/swipe', { method: 'POST', body: { targetId: target.id, action } });
    state.user.superLikesRemaining = res.superLikesRemaining;
    if (res.matched) {
      api('/api/matches').then(d => { state.matches = d.matches || []; }).catch(() => {});
    }
    setTimeout(() => {
      state.deck.shift();
      state.cardPhotoIdx = 0;
      renderDiscoverView();
      if (res.matched) showMatchModal(res.match.partner, res.match.matchId);
      refreshCounts();
    }, 210);
  } catch (err) {
    toast(err.message, 'error');
    renderDiscoverView();
  }
}

async function handleUndo() {
  try {
    const res = await api('/api/swipe/undo', { method: 'POST' });
    if (res.restoredProfile) {
      state.deck.unshift(res.restoredProfile);
      state.cardPhotoIdx = 0;
      renderDiscoverView();
      toast(`Rewound ${res.restoredProfile.displayName}!`, 'success');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleBoost() {
  try {
    await api('/api/profile/boost', { method: 'POST' });
    toast('⚡ Profile Boost active for 30 minutes!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function showMatchModal(partner, matchId) {
  openModal(`
    <div class="match-celebration">
      <h2>It's a Match!</h2>
      <p style="color:var(--ink-secondary);font-size:14.5px;">You and <strong>${esc(partner.displayName)}</strong> liked each other.</p>
      <div class="match-avatars">
        <img src="${esc(state.user.photos[0]?.url || '/images/card_tokyo.svg')}" alt="You" />
        <img src="${esc(partner.photos[0]?.url || '/images/card_lisbon.svg')}" alt="${esc(partner.displayName)}" />
      </div>
      <div style="display:grid;gap:10px;">
        <button class="btn-primary" id="match-chat-now">Send a message</button>
        <button class="btn-secondary" id="match-keep-swiping">Keep Discovering</button>
      </div>
    </div>
  `);
  document.getElementById('match-chat-now').onclick = () => {
    closeModal();
    state.activeMatchId = matchId;
    switchTab('matches');
  };
  document.getElementById('match-keep-swiping').onclick = closeModal;
}

function openFiltersModal() {
  openModal(`
    <h3 style="font-size:21px;font-weight:800;margin-bottom:6px;">Global Discovery Filters</h3>
    <p style="font-size:13px;color:var(--ink-secondary);margin-bottom:16px;">Only shows eligible users in your ${state.user.ageCohort === 'minor' ? '16–17 safe space' : '18+ community'}.</p>
    <div class="form-group">
      <label class="form-label">Discovery Mode</label>
      <select id="flt-global" class="form-select">
        <option value="true" ${state.filters.global === 'true' ? 'selected' : ''}>Global Mode (Worldwide)</option>
        <option value="false" ${state.filters.global === 'false' ? 'selected' : ''}>Distance Preference Only</option>
      </select>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Country</label>
        <select id="flt-country" class="form-select">
          <option value="">All countries</option>
          ${Array.from(new Set([...(state.filterMeta.countries || []), ...GLOBAL_COUNTRIES])).map(c => `<option value="${esc(c)}" ${state.filters.country === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Language</label>
        <select id="flt-lang" class="form-select">
          <option value="">Any language</option>
          ${state.filterMeta.languages.map(l => `<option value="${esc(l)}" ${state.filters.language === l ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Interest / Hobby</label>
        <select id="flt-interest" class="form-select">
          <option value="">Any interest</option>
          ${state.filterMeta.interests.map(i => `<option value="${esc(i)}" ${state.filters.interest === i ? 'selected' : ''}>${esc(i)}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Max approx distance (km)</label>
        <input id="flt-dist" class="form-input" type="number" placeholder="e.g. 5000" value="${esc(state.filters.maxDistance)}" />
      </div>
    </div>
    <label style="display:flex;align-items:center;gap:8px;font-size:13.5px;margin:10px 0 18px;">
      <input type="checkbox" id="flt-verified" ${state.filters.verifiedOnly === 'true' ? 'checked' : ''} />
      Show verified profiles only
    </label>
    <div style="display:flex;gap:10px;">
      <button class="btn-secondary" id="flt-clear" style="flex:1;">Clear</button>
      <button class="btn-primary" id="flt-apply" style="flex:1.6;">Apply Filters</button>
    </div>
  `);
  document.getElementById('flt-clear').onclick = () => {
    state.filters = { country: '', city: '', language: '', interest: '', maxDistance: '', global: 'true', verifiedOnly: 'false' };
    closeModal();
    loadDiscover();
  };
  document.getElementById('flt-apply').onclick = () => {
    state.filters = {
      global: document.getElementById('flt-global').value,
      country: document.getElementById('flt-country').value,
      city: '',
      language: document.getElementById('flt-lang').value,
      interest: document.getElementById('flt-interest').value,
      maxDistance: document.getElementById('flt-dist').value,
      verifiedOnly: document.getElementById('flt-verified').checked ? 'true' : 'false',
    };
    closeModal();
    loadDiscover();
  };
}

function openProfileDetailModal(p) {
  openModal(`
    <img src="${esc(p.photos[0]?.url || '/images/card_lisbon.svg')}" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:16px;margin-bottom:14px;" />
    <div style="display:flex;align-items:center;gap:8px;">
      <h2 style="font-size:24px;">${esc(p.displayName)}, ${p.age}</h2>
      ${p.isVerified ? '<span class="verified-icon">✓</span>' : ''}
    </div>
    <p style="font-size:13.5px;color:var(--ink-secondary);margin:4px 0 12px;">📍 ${esc(p.city)}, ${esc(p.country)} · ${esc(p.relationshipIntent)}</p>
    <p style="font-size:14.5px;line-height:1.5;margin-bottom:14px;">${esc(p.bio)}</p>
    <div class="chip-row" style="margin-bottom:14px;">
      ${(p.interests || []).map(i => `<span class="toggle-chip selected" style="font-size:11.5px;padding:4px 10px;">${esc(i)}</span>`).join('')}
    </div>
    <p style="font-size:12.5px;color:var(--ink-secondary);margin-bottom:16px;">🗣 Languages: ${esc((p.languages || []).join(', '))}</p>
    <div style="display:flex;gap:10px;border-top:1px solid var(--border);padding-top:14px;">
      <button class="btn-danger" id="modal-report-btn" style="flex:1;">🚩 Report</button>
      <button class="btn-secondary" id="modal-block-btn" style="flex:1;">Block User</button>
    </div>
  `);
  document.getElementById('modal-report-btn').onclick = () => openReportModal(p.id, 'profile', p.displayName);
  document.getElementById('modal-block-btn').onclick = async () => {
    await api('/api/safety/block', { method: 'POST', body: { targetUserId: p.id } });
    toast(`${p.displayName} blocked.`);
    closeModal();
    loadDiscover();
  };
}

// ---------- 2. LIKES ----------
async function loadLikes() {
  state.likesData = await api('/api/likes');
  renderLikesView();
}

function renderLikesView() {
  const main = document.getElementById('app-main');
  const { likesReceived, likesSent, totalReceived } = state.likesData;

  main.innerHTML = `
    <div class="section-head">
      <div>
        <h1>Likes</h1>
        <p>${totalReceived} ${totalReceived === 1 ? 'person has' : 'people have'} already liked your profile · All unlocked free.</p>
      </div>
    </div>

    <div class="likes-grid">
      ${likesReceived.length ? likesReceived.map(p => `
        <div class="like-card">
          <img src="${esc(p.photos?.[0]?.url || p.previewPhoto || '/images/card_lisbon.svg')}" alt="${esc(p.displayName || 'Member')}" />
          <span class="like-tag ${p.likeAction === 'superlike' ? 'super' : ''}">${p.likeAction === 'superlike' ? '★ Super Like' : 'Liked You'}</span>
          <div class="like-card-info">
            <strong style="font-size:16px;">${esc(p.displayName || 'Orbit Member')}${p.age ? `, ${p.age}` : ''}</strong>
            <div style="font-size:12px;opacity:0.85;">${p.city ? `${esc(p.city)}, ` : ''}${esc(p.country)}</div>
            <div class="like-card-actions" style="display:flex;gap:6px;">
              <button class="btn-primary" style="padding:7px 10px;font-size:12px;flex:1;" data-like-back="${p.id}">Match Now ❤️</button>
              <button class="btn-secondary" style="padding:7px 10px;font-size:12px;" data-skip-like="${p.id}">Skip ✕</button>
            </div>
          </div>
        </div>
      `).join('') : `<div class="empty-state" style="grid-column:1/-1;"><div style="font-size:38px;">💫</div><h3>No pending likes yet</h3><p style="font-size:13.5px;color:var(--ink-secondary);">Keep swiping or try Live Video to meet more people globally!</p></div>`}
    </div>

    <h3 style="font-size:18px;margin:28px 0 12px;">Likes you sent (${likesSent.length})</h3>
    <div class="chip-row">
      ${likesSent.map(s => `<span class="toggle-chip" style="color:var(--ink);">${esc(s.displayName)} · ${esc(s.country)} ${s.likeAction === 'superlike' ? '★' : ''}</span>`).join('') || '<span style="font-size:13px;color:var(--ink-muted);">You haven’t liked anyone yet.</span>'}
    </div>
  `;

  main.querySelectorAll('[data-like-back]').forEach(btn => {
    btn.onclick = async () => {
      try {
        const res = await api('/api/swipe', { method: 'POST', body: { targetId: Number(btn.dataset.likeBack), action: 'like' } });
        if (res.matched) showMatchModal(res.match.partner, res.match.matchId);
        await Promise.all([
          refreshCounts(),
          api('/api/matches').then(d => { state.matches = d.matches || []; }).catch(() => {}),
          loadLikes(),
        ]);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  main.querySelectorAll('[data-skip-like]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await api('/api/swipe', { method: 'POST', body: { targetId: Number(btn.dataset.skipLike), action: 'skip' } });
        await Promise.all([refreshCounts(), loadLikes()]);
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
}

// ---------- 3. MATCHES & MESSAGING ----------
async function loadMatches() {
  const data = await api('/api/matches');
  state.matches = data.matches || [];
  if (!state.matches.some(m => m.id === state.activeMatchId)) {
    state.activeMatchId = state.matches[0]?.id || null;
    state.activePartner = null;
    state.activeMessages = [];
  }
  if (state.activeMatchId) {
    await loadChatMessages(state.activeMatchId);
  }
  renderMatchesView();
}

async function loadChatMessages(matchId) {
  try {
    const data = await api(`/api/matches/${matchId}/messages`);
    state.activeMessages = data.messages || [];
    state.activePartner = data.partner;
    await api(`/api/matches/${matchId}/read`, { method: 'POST' });
    refreshCounts();
  } catch {
    state.activeMessages = [];
  }
}

function renderMatchesView() {
  const main = document.getElementById('app-main');
  const partner = state.activePartner;

  main.innerHTML = `
    <div class="matches-layout">
      <aside class="matches-sidebar">
        <div class="matches-sidebar-head">
          <h2>Matches (${state.matches.length})</h2>
        </div>
        <div class="new-matches-rail">
          ${state.matches.map(m => `
            <button class="match-avatar-pill" data-open-match="${m.id}">
              <div class="match-avatar-wrap">
                <img src="${esc(m.partner.photos[0]?.url || '/images/card_lisbon.svg')}" alt="${esc(m.partner.displayName)}" />
              </div>
              <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.partner.displayName.split(' ')[0])}</div>
            </button>
          `).join('')}
        </div>
        <div class="thread-list">
          ${state.matches.length ? state.matches.map(m => `
            <button class="thread-item ${m.id === state.activeMatchId ? 'active' : ''}" data-open-match="${m.id}">
              <img src="${esc(m.partner.photos[0]?.url || '/images/card_lisbon.svg')}" alt="${esc(m.partner.displayName)}" />
              <div class="thread-meta">
                <div class="thread-meta-top">
                  <strong>${esc(m.partner.displayName)}</strong>
                  <span style="font-size:11px;color:var(--ink-muted);">${m.partner.online ? '● Online' : formatTime(m.lastMessage?.created_at)}</span>
                </div>
                <div class="thread-preview">${esc(m.lastMessage?.body || 'Say hello! 👋')}</div>
              </div>
            </button>
          `).join('') : `<div style="padding:32px 18px;text-align:center;color:var(--ink-muted);font-size:13.5px;">No matches yet. Swipe right in Discover to start chatting!</div>`}
        </div>
      </aside>

      <section class="chat-window">
        ${partner ? `
          <div class="chat-header">
            <div class="chat-peer">
              <img src="${esc(partner.photos[0]?.url || '/images/card_lisbon.svg')}" alt="${esc(partner.displayName)}" />
              <div>
                <strong>${esc(partner.displayName)} ${partner.isVerified ? '<span class="verified-icon" style="width:16px;height:16px;font-size:10px;">✓</span>' : ''}</strong>
                <span>${partner.online ? 'Online now' : `Last active recently`} · ${esc(partner.city)}, ${esc(partner.country)}</span>
              </div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="icon-btn" id="chat-video-btn" title="Start video chat">🎥</button>
              <button class="icon-btn" id="chat-safety-btn" title="Unmatch, block, or report">⋯</button>
            </div>
          </div>

          <div class="chat-messages" id="chat-messages"></div>
          <div class="typing-indicator hidden" id="typing-el">${esc(partner.displayName.split(' ')[0])} is typing…</div>

          <form class="chat-composer" id="chat-form">
            <label class="icon-btn" title="Share moderated image" style="cursor:pointer;">
              📷
              <input type="file" id="chat-img-input" accept="image/*" class="hidden" />
            </label>
            <button type="button" class="icon-btn" id="chat-voice-btn" title="Record voice message">🎙️</button>
            <input type="text" id="chat-text-input" placeholder="Message ${esc(partner.displayName.split(' ')[0])}…" autocomplete="off" />
            <button type="submit" class="btn-primary" style="width:auto;padding:10px 18px;">Send</button>
          </form>
        ` : `<div class="empty-state" style="border:none;"><div style="font-size:40px;">💬</div><h3>Select a match to chat</h3></div>`}
      </section>
    </div>
  `;

  main.querySelectorAll('[data-open-match]').forEach(btn => {
    btn.onclick = async () => {
      state.activeMatchId = Number(btn.dataset.openMatch);
      await loadChatMessages(state.activeMatchId);
      renderMatchesView();
    };
  });

  if (partner) {
    renderChatMessages();
    const input = document.getElementById('chat-text-input');
    input.oninput = () => {
      if (state.ws?.readyState === 1) {
        state.ws.send(JSON.stringify({ type: 'typing', matchId: state.activeMatchId, isTyping: true }));
        clearTimeout(state.typingTimer);
        state.typingTimer = setTimeout(() => {
          state.ws?.send(JSON.stringify({ type: 'typing', matchId: state.activeMatchId, isTyping: false }));
        }, 1200);
      }
    };

    document.getElementById('chat-form').onsubmit = async e => {
      e.preventDefault();
      const body = input.value.trim();
      if (!body) return;
      try {
        const res = await api(`/api/matches/${state.activeMatchId}/messages`, { method: 'POST', body: { body } });
        state.activeMessages.push(res.message);
        input.value = '';
        renderChatMessages();
        if (res.moderationWarning) toast(res.moderationWarning, 'error');
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    document.getElementById('chat-img-input').onchange = async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const localUrl = URL.createObjectURL(file);
      const tempId = `temp_img_${Date.now()}`;
      state.activeMessages.push({
        id: tempId,
        sender_id: state.user.id,
        type: 'image',
        body: 'Uploading photo…',
        media_url: localUrl,
        created_at: new Date().toISOString(),
        is_read: 0,
      });
      renderChatMessages();

      const fd = new FormData();
      fd.append('image', file);
      e.target.value = '';
      try {
        const res = await api(`/api/matches/${state.activeMatchId}/image`, { method: 'POST', body: fd });
        const idx = state.activeMessages.findIndex(m => m.id === tempId);
        if (idx !== -1) state.activeMessages[idx] = res.message;
        else state.activeMessages.push(res.message);
        URL.revokeObjectURL(localUrl);
        renderChatMessages();
      } catch (err) {
        state.activeMessages = state.activeMessages.filter(m => m.id !== tempId);
        URL.revokeObjectURL(localUrl);
        renderChatMessages();
        toast(err.message, 'error');
      }
    };

    document.getElementById('chat-voice-btn').onclick = toggleVoiceRecording;
    document.getElementById('chat-video-btn').onclick = () => startDirectMatchVideo(partner);
    document.getElementById('chat-safety-btn').onclick = () => openChatSafetyModal(partner, state.activeMatchId);
  }
}

function renderChatMessages() {
  const box = document.getElementById('chat-messages');
  if (!box) return;
  box.innerHTML = state.activeMessages.map(m => {
    const out = m.sender_id === state.user.id;
    let content = esc(m.body);
    if (m.type === 'image' && m.media_url) {
      content = `<img class="msg-photo" src="${esc(m.media_url)}" alt="Shared photo" />`;
    } else if (m.type === 'voice' && m.media_url) {
      const dur = formatDuration(m.duration_sec || m.durationSec || 1);
      content = `<div style="display:flex;align-items:center;gap:8px;">🎙️ <audio controls preload="metadata" src="${esc(m.media_url)}" style="height:30px;max-width:180px;"></audio><span class="voice-duration" style="font-size:11.5px;opacity:0.8;font-variant-numeric:tabular-nums;">${dur}</span></div>`;
    }
    const ticks = out ? (m.is_read ? '✓✓' : '✓') : '';
    return `
      <div class="msg-bubble ${out ? 'out' : 'in'}">
        ${content}
        <div class="msg-meta">${formatTime(m.created_at)} ${ticks}</div>
      </div>
    `;
  }).join('');
  box.scrollTop = box.scrollHeight;
}

async function toggleVoiceRecording() {
  const btn = document.getElementById('chat-voice-btn');
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.mediaRecorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.recChunks = [];
    state.recStartedAt = Date.now();
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    state.mediaRecorder = rec;
    rec.ondataavailable = e => { if (e.data && e.data.size > 0) state.recChunks.push(e.data); };
    rec.onstop = async () => {
      clearInterval(state.recTimerInterval);
      state.recTimerInterval = null;
      if (btn) {
        btn.classList.remove('rec-active');
        btn.textContent = '🎙️';
      }
      stream.getTracks().forEach(t => t.stop());
      const durationSec = Math.max(1, Math.round((Date.now() - state.recStartedAt) / 1000));
      const blobType = mimeType || rec.mimeType || 'audio/webm';
      const blob = new Blob(state.recChunks, { type: blobType });
      if (blob.size === 0) {
        toast('Voice recording was empty — please try again.', 'error');
        return;
      }
      const ext = blobType.includes('mp4') ? 'm4a' : 'webm';
      const fd = new FormData();
      fd.append('audio', blob, `voice.${ext}`);
      fd.append('durationSec', String(durationSec));
      try {
        const res = await api(`/api/matches/${state.activeMatchId}/voice`, { method: 'POST', body: fd });
        state.activeMessages.push(res.message);
        renderChatMessages();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    rec.start(250);
    if (btn) {
      btn.classList.add('rec-active');
      btn.textContent = '⏹️ 0:00';
      state.recTimerInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - state.recStartedAt) / 1000);
        btn.textContent = `⏹️ ${formatDuration(elapsed)}`;
      }, 250);
    }
    toast('Recording voice message… tap again to send.');
  } catch {
    toast('Microphone unavailable in this environment — upload audio or use text chat.', 'error');
  }
}

function openChatSafetyModal(partner, matchId) {
  openModal(`
    <h3 style="font-size:20px;margin-bottom:8px;">Chat & Safety — ${esc(partner.displayName)}</h3>
    <p style="font-size:13.5px;color:var(--ink-secondary);margin-bottom:18px;">Your safety always comes first. Unmatching or blocking takes effect immediately.</p>
    <div style="display:grid;gap:10px;">
      <button class="btn-secondary" id="cs-unmatch">Unmatch ${esc(partner.displayName)}</button>
      <button class="btn-danger" id="cs-block">Block User</button>
      <button class="btn-danger" id="cs-report">🚩 Report Conversation</button>
    </div>
  `);
  document.getElementById('cs-unmatch').onclick = async () => {
    await api(`/api/matches/${matchId}/unmatch`, { method: 'POST' });
    state.activeMatchId = null;
    closeModal();
    loadMatches();
  };
  document.getElementById('cs-block').onclick = async () => {
    await api('/api/safety/block', { method: 'POST', body: { targetUserId: partner.id } });
    state.activeMatchId = null;
    closeModal();
    loadMatches();
    toast('User blocked.');
  };
  document.getElementById('cs-report').onclick = () => openReportModal(partner.id, 'chat', partner.displayName);
}

// ---------- 4. LIVE VIDEO (OMETV-INSPIRED + WEBRTC) ----------
function renderVideoView() {
  const main = document.getElementById('app-main');
  const v = state.video;
  const peer = v.revealed && v.peerFull ? v.peerFull : v.peerMinimal;

  main.innerHTML = `
    <div class="video-layout">
      <section class="video-stage">
        <div class="video-top-overlay">
          <div class="video-peer-chip">
            ${v.active && peer ? `
              <span class="online-dot"></span>
              ${esc(v.revealed ? peer.displayName : peer.firstName)} · ${esc(peer.country)}
              ${peer.isVerified ? '✓' : ''}
              ${v.isLivePeer ? '<span style="opacity:0.7;font-size:11px;">(WebRTC Live)</span>' : '<span style="opacity:0.7;font-size:11px;">(Preview Peer)</span>'}
            ` : `<span>${state.user.ageCohort === 'minor' ? '🛡️ 16–17 Protected Live Video' : '🌍 Global 18+ Live Video'}</span>`}
          </div>
          ${v.active ? `
            <div style="display:flex;gap:8px;">
              <button class="btn-secondary" id="vid-consent-btn" style="padding:6px 12px;font-size:12px;background:rgba(0,0,0,0.58);color:#fff;border-color:rgba(255,255,255,0.2);">
                ${v.revealed ? '✓ Profiles Revealed' : v.myConsent ? 'Waiting for consent…' : '🤝 Reveal Profile'}
              </button>
              <button class="btn-danger" id="vid-report-btn" style="padding:6px 12px;font-size:12px;">🚩 Report</button>
            </div>
          ` : ''}
        </div>

        <div class="video-remote-wrap" id="video-remote-wrap">
          ${v.active && v.isLivePeer ? `
            <video id="remote-video" autoplay playsinline></video>
          ` : v.active && peer ? `
            <img class="peer-feed" src="${esc(peer.avatar || peer.photos?.[0]?.url || '/images/card_lisbon.svg')}" alt="Video peer" />
            ${v.revealed && v.peerFull ? `
              <div style="position:absolute;left:18px;bottom:84px;max-width:340px;padding:14px 16px;border-radius:16px;background:rgba(0,0,0,0.68);backdrop-filter:blur(12px);color:#fff;font-size:13px;">
                <strong>${esc(v.peerFull.displayName)}, ${v.peerFull.age} · ${esc(v.peerFull.city)}</strong>
                <p style="margin-top:4px;opacity:0.88;">${esc(v.peerFull.bio)}</p>
                <div class="chip-row" style="margin-top:8px;">
                  ${(v.peerFull.interests || []).slice(0, 4).map(i => `<span class="card-chip">${esc(i)}</span>`).join('')}
                </div>
              </div>
            ` : ''}
          ` : v.waiting ? `
            <div style="text-align:center;color:#fff;padding:24px;">
              <div style="font-size:44px;margin-bottom:12px;">🔎</div>
              <h2 style="font-size:24px;margin-bottom:8px;">Finding someone in your age group…</h2>
              <p style="opacity:0.75;font-size:14px;margin-bottom:18px;">Searching ${esc(v.country)} · ${esc(v.language)}</p>
              <button class="btn-primary" style="width:auto;padding:11px 22px;" id="vid-preview-btn">Connect Preview Peer Now</button>
            </div>
          ` : `
            <div style="text-align:center;color:#fff;padding:28px;max-width:440px;">
              <div style="font-size:48px;margin-bottom:14px;">🎥</div>
              <h2 style="font-size:28px;font-weight:800;margin-bottom:10px;">Live Random Video Chat</h2>
              <p style="opacity:0.8;font-size:14.5px;line-height:1.5;margin-bottom:22px;">
                Meet new people face-to-face with real WebRTC video, live chat, and strict ${state.user.ageCohort === 'minor' ? '16–17 minor-only' : '18+ adult-only'} cohort isolation.
              </p>
              <button class="btn-primary" style="width:auto;padding:14px 32px;font-size:15px;" id="vid-start-btn">Start Video Match</button>
            </div>
          `}
        </div>

        <div class="video-local-pip">
          <video id="local-video" autoplay muted playsinline></video>
        </div>

        <div class="video-controls-bar">
          <button class="v-btn ${v.micOn ? '' : 'off'}" id="vid-mic-btn" title="Toggle microphone">${v.micOn ? '🎙️' : '🔇'}</button>
          <button class="v-btn ${v.camOn ? '' : 'off'}" id="vid-cam-btn" title="Toggle camera">${v.camOn ? '📹' : '🚫'}</button>
          <button class="v-btn next" id="vid-next-btn">Next →</button>
          ${v.active || v.waiting ? `<button class="v-btn end" id="vid-end-btn" title="End call">✕</button>` : ''}
        </div>
      </section>

      <aside class="video-side-panel">
        <div class="video-filters">
          <h3 style="font-size:16px;">Match Filters</h3>
          <div class="form-row">
            <select id="vid-country-sel" class="form-select">
              <option value="Global" ${v.country === 'Global' ? 'selected' : ''}>Global</option>
              ${GLOBAL_COUNTRIES.map(c => `<option value="${esc(c)}" ${v.country === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
            <select id="vid-lang-sel" class="form-select">
              <option value="Any" ${v.language === 'Any' ? 'selected' : ''}>Any Language</option>
              ${ALL_LANGUAGES.map(l => `<option value="${l}" ${v.language === l ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </div>
          <p style="font-size:11.5px;color:var(--ink-muted);">
            🔒 Full profile details stay hidden until both users consent. All live text is moderated.
          </p>
        </div>

        <div class="video-chat-log" id="video-chat-log"></div>

        <form class="chat-composer" id="video-chat-form">
          <input type="text" id="video-chat-input" placeholder="Say hi during call…" ${v.active ? '' : 'disabled'} />
          <button type="submit" class="btn-primary" style="width:auto;padding:9px 14px;" ${v.active ? '' : 'disabled'}>Send</button>
        </form>
      </aside>
    </div>
  `;

  attachLocalPreview();
  renderVideoChatLog();

  document.getElementById('vid-country-sel').onchange = e => { state.video.country = e.target.value; };
  document.getElementById('vid-lang-sel').onchange = e => { state.video.language = e.target.value; };
  document.getElementById('vid-start-btn')?.addEventListener('click', startRandomVideo);
  document.getElementById('vid-preview-btn')?.addEventListener('click', connectPreviewPeer);
  document.getElementById('vid-next-btn').onclick = () => {
    if (state.video.active && !state.video.isLivePeer) connectPreviewPeer();
    else startRandomVideo();
  };
  document.getElementById('vid-end-btn')?.addEventListener('click', () => endVideoSession(true));
  document.getElementById('vid-mic-btn').onclick = () => {
    state.video.micOn = !state.video.micOn;
    state.video.localStream?.getAudioTracks().forEach(t => { t.enabled = state.video.micOn; });
    renderVideoView();
  };
  document.getElementById('vid-cam-btn').onclick = () => {
    state.video.camOn = !state.video.camOn;
    state.video.localStream?.getVideoTracks().forEach(t => { t.enabled = state.video.camOn; });
    renderVideoView();
  };
  document.getElementById('vid-consent-btn')?.addEventListener('click', () => {
    if (state.video.isLivePeer && state.ws?.readyState === 1) {
      state.video.myConsent = true;
      state.ws.send(JSON.stringify({ type: 'video_consent', roomId: state.video.roomId }));
    } else {
      state.video.myConsent = true;
      state.video.revealed = true;
      toast('Mutual consent demo: full profile revealed!', 'success');
    }
    renderVideoView();
  });
  document.getElementById('vid-report-btn')?.addEventListener('click', () => {
    if (state.video.peerMinimal) openReportModal(state.video.peerMinimal.id, 'video', state.video.peerMinimal.firstName, state.video.roomId);
  });
  document.getElementById('video-chat-form').onsubmit = async e => {
    e.preventDefault();
    const inp = document.getElementById('video-chat-input');
    const body = inp.value.trim();
    if (!body || !state.video.active) return;
    inp.value = '';
    if (state.video.isLivePeer) {
      state.ws?.send(JSON.stringify({ type: 'video_chat_msg', roomId: state.video.roomId, body }));
      state.video.messages.push({ from: 'You', body });
      renderVideoChatLog();
    } else {
      try {
        const res = await api('/api/video/moderate-message', { method: 'POST', body: { sessionId: state.video.sessionId, body } });
        state.video.messages.push({ from: 'You', body: res.body });
        renderVideoChatLog();
        setTimeout(() => {
          if (!state.video.active) return;
          state.video.messages.push({
            from: state.video.peerMinimal.firstName,
            body: `Hey from ${state.video.peerMinimal.country}! Great meeting you on Orbit — want to mutually reveal profiles?`,
          });
          renderVideoChatLog();
        }, 700);
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  };
}

function renderVideoChatLog() {
  const box = document.getElementById('video-chat-log');
  if (!box) return;
  box.innerHTML = state.video.messages.map(m => `
    <div style="font-size:13px;line-height:1.4;padding:8px 11px;border-radius:12px;background:${m.from === 'You' ? 'var(--gradient-soft)' : 'var(--bg-subtle)'};">
      <strong>${esc(m.from)}:</strong> ${esc(m.body)}
    </div>
  `).join('') || `<div style="color:var(--ink-muted);font-size:12.5px;text-align:center;margin-top:24px;">Text messages during your live video call will appear here.</div>`;
  box.scrollTop = box.scrollHeight;
}

async function attachLocalPreview() {
  const el = document.getElementById('local-video');
  if (!el) return;
  if (!state.video.localStream) {
    try {
      state.video.localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    } catch {
      return; // gracefully no camera in headless environment
    }
  }
  el.srcObject = state.video.localStream;
}

async function startRandomVideo() {
  clearTimeout(state.video.fallbackTimer);
  await attachLocalPreview();
  state.video.messages = [];
  state.video.active = false;
  if (state.ws?.readyState !== 1) {
    await connectPreviewPeer();
    return;
  }
  state.video.waiting = true;
  renderVideoView();
  state.ws.send(JSON.stringify({ type: 'video_find', country: state.video.country, language: state.video.language }));
  state.video.fallbackTimer = setTimeout(() => {
    if (state.video.waiting && !state.video.active) {
      connectPreviewPeer();
    }
  }, 1500);
}

async function startDirectMatchVideo(partner) {
  if (!partner) return;
  clearTimeout(state.video.fallbackTimer);
  state.activeTab = 'video';
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.tab === 'video'));
  await attachLocalPreview();
  try {
    const data = await api(`/api/video/preview-peer?country=${encodeURIComponent(partner.country || 'Global')}&language=Any`);
    state.video.waiting = false;
    state.video.active = true;
    state.video.isLivePeer = false;
    state.video.roomId = data.roomId;
    state.video.sessionId = data.sessionId;
    state.video.peerMinimal = {
      id: partner.id,
      firstName: partner.displayName.split(' ')[0],
      country: partner.country,
      isVerified: partner.isVerified,
      avatar: partner.photos?.[0]?.url || '/images/card_lisbon.svg',
      photos: partner.photos || [],
    };
    state.video.peerFull = partner;
    state.video.myConsent = true;
    state.video.peerConsent = true;
    state.video.revealed = true;
    state.video.messages = [
      { from: 'Orbit Safety', body: `1-on-1 match video call started with ${partner.displayName} (${partner.country}).` },
    ];
    if (state.ws?.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'video_call_match', targetUserId: partner.id, roomId: data.roomId }));
    }
    renderVideoView();
  } catch (err) {
    toast(err.message, 'error');
    renderVideoView();
  }
}

async function connectPreviewPeer() {
  clearTimeout(state.video.fallbackTimer);
  try {
    const exclude = state.video.peerMinimal?.id || '';
    const data = await api(`/api/video/preview-peer?country=${encodeURIComponent(state.video.country)}&language=${encodeURIComponent(state.video.language)}&excludeId=${exclude}`);
    state.video.waiting = false;
    state.video.active = true;
    state.video.isLivePeer = false;
    state.video.roomId = data.roomId;
    state.video.sessionId = data.sessionId;
    state.video.peerMinimal = data.peerMinimal;
    state.video.peerFull = data.peerFull;
    state.video.myConsent = false;
    state.video.revealed = false;
    state.video.messages = [
      { from: 'Orbit Safety', body: `Cohort verified (${data.cohort === 'minor' ? '16–17' : '18+'}). Say hello to ${data.peerMinimal.firstName}!` },
    ];
    renderVideoView();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function setupWebRTCPeer(initiator, targetUserId) {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  state.video.pc = pc;
  state.video.localStream?.getTracks().forEach(t => pc.addTrack(t, state.video.localStream));
  pc.onicecandidate = e => {
    if (e.candidate) state.ws?.send(JSON.stringify({ type: 'webrtc_ice', targetUserId, candidate: e.candidate }));
  };
  pc.ontrack = e => {
    const rv = document.getElementById('remote-video');
    if (rv) rv.srcObject = e.streams[0];
  };
  if (initiator) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    state.ws?.send(JSON.stringify({ type: 'webrtc_offer', targetUserId, sdp: offer }));
  }
}

async function handleWebRTCOffer(msg) {
  if (!state.video.pc) await setupWebRTCPeer(false, msg.fromUserId);
  await state.video.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
  const answer = await state.video.pc.createAnswer();
  await state.video.pc.setLocalDescription(answer);
  state.ws?.send(JSON.stringify({ type: 'webrtc_answer', targetUserId: msg.fromUserId, sdp: answer }));
}

function endVideoSession(notifyServer) {
  if (notifyServer && state.video.roomId) {
    state.ws?.send(JSON.stringify({ type: 'video_leave', roomId: state.video.roomId }));
    api(`/api/video/session/${state.video.roomId}/end`, { method: 'POST' }).catch(() => {});
  }
  state.video.pc?.close();
  state.video.pc = null;
  state.video.active = false;
  state.video.waiting = false;
  state.video.roomId = null;
  state.video.peerMinimal = null;
  state.video.peerFull = null;
  state.video.revealed = false;
  renderVideoView();
}

// ---------- 5. MY PROFILE ----------
function renderProfileView() {
  const u = state.user;
  const main = document.getElementById('app-main');

  main.innerHTML = `
    <div class="section-head">
      <div>
        <h1>My Profile</h1>
        <p>${u.ageCohort === 'minor' ? 'Protected 16–17 Account · Guardian safeguards active' : 'Global 18+ Account'} · @${esc(u.username)}</p>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn-secondary" id="prof-export-btn">Export My Data (GDPR)</button>
        <button class="btn-danger" id="prof-logout-btn">Sign Out</button>
      </div>
    </div>

    <div class="profile-layout">
      <div>
        <div class="panel-card">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <h3>Photo Gallery (${u.photos.length}/5)</h3>
            ${u.photos.length < 5 ? `<label class="btn-secondary" style="padding:6px 12px;font-size:12px;cursor:pointer;">+ Upload<input type="file" id="prof-photo-upload" accept="image/*" class="hidden" /></label>` : ''}
          </div>
          <div class="photo-grid-editor">
            ${u.photos.map((p, idx) => `
              <div class="photo-slot">
                <img src="${esc(p.url)}" alt="Photo ${idx + 1}" />
                <div class="photo-slot-actions">
                  ${idx === 0 ? `<span class="photo-slot-btn">Main</span>` : `<button class="photo-slot-btn" data-set-primary="${p.id}">Main</button>`}
                  <button class="photo-slot-btn" data-del-photo="${p.id}">✕</button>
                </div>
              </div>
            `).join('')}
            ${u.photos.length < 5 ? `<div class="photo-slot" style="color:var(--ink-muted);font-size:12px;">Add up to 5</div>` : ''}
          </div>
        </div>

        <div class="panel-card">
          <h3>Verification &amp; Access</h3>
          <div class="stat-mini"><span>Verification badge</span><strong>${u.isVerified ? 'Verified ✓' : 'Not verified'}</strong></div>
          <div class="stat-mini"><span>Access</span><strong>Orbit Free Global Access (All Features Unlocked)</strong></div>
          <div class="stat-mini"><span>Cohort isolation</span><strong>${u.ageCohort === 'minor' ? '16–17 Only' : '18+ Only'}</strong></div>
          <div style="display:grid;gap:8px;margin-top:14px;">
            ${!u.isVerified ? `<button class="btn-secondary" id="prof-verify-btn">Request Verified Badge</button>` : ''}
          </div>
        </div>

        <div class="panel-card">
          <h3>Privacy & Safety</h3>
          <p style="font-size:12.5px;color:var(--ink-secondary);line-height:1.5;margin-bottom:12px;">
            Your exact live GPS location is never revealed. Contact info is encrypted at rest with AES-256-GCM.
          </p>
          ${u.ageCohort === 'minor' ? `
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-bottom:12px;">
              <input type="checkbox" id="prof-hide-city" ${u.hideCityMinor ? 'checked' : ''} />
              Hide my city name from other 16–17 users
            </label>
          ` : ''}
          <button class="btn-danger" id="prof-delete-btn" style="width:100%;">Delete My Account & Data</button>
        </div>
      </div>

      <form class="panel-card" id="prof-edit-form">
        <h3>Profile Details</h3>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">Profile name</label>
            <input class="form-input" id="pe-name" value="${esc(u.displayName)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">City</label>
            <input class="form-input" id="pe-city" list="global-cities-list" value="${esc(u.city)}" required />
            <datalist id="global-cities-list">
              ${GLOBAL_CITIES.map(c => `<option value="${esc(c)}"></option>`).join('')}
            </datalist>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">Country</label>
            <input class="form-input" id="pe-country" list="global-countries-list" value="${esc(u.country)}" required />
            <datalist id="global-countries-list">
              ${GLOBAL_COUNTRIES.map(c => `<option value="${esc(c)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="form-group">
            <label class="form-label">Relationship Intention</label>
            <select class="form-select" id="pe-intent">
              ${['New friends & dating', 'Serious relationship', 'Long-term relationship', 'Dating & cultural exchange', 'Safe friendships & study exchange'].map(i => `<option value="${esc(i)}" ${u.relationshipIntent === i ? 'selected' : ''}>${esc(i)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Biography</label>
          <textarea class="form-textarea" id="pe-bio">${esc(u.bio)}</textarea>
        </div>

        <div class="form-group">
          <label class="form-label">Interests & Hobbies</label>
          <div class="chip-select-row" id="pe-interests">
            ${ALL_INTERESTS.map(i => `<button type="button" class="toggle-chip ${u.interests.includes(i) ? 'selected' : ''}" data-interest="${i}">${i}</button>`).join('')}
          </div>
        </div>

        <div class="form-group">
          <label class="form-label">Languages Spoken</label>
          <div class="chip-select-row" id="pe-languages">
            ${ALL_LANGUAGES.map(l => `<button type="button" class="toggle-chip ${u.languages.includes(l) ? 'selected' : ''}" data-lang="${l}">${l}</button>`).join('')}
          </div>
        </div>

        <button type="submit" class="btn-primary" style="margin-top:8px;">Save Profile Changes</button>
      </form>
    </div>
  `;

  main.querySelectorAll('[data-interest], [data-lang]').forEach(c => {
    c.onclick = () => c.classList.toggle('selected');
  });

  document.getElementById('prof-photo-upload')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const localUrl = URL.createObjectURL(file);
    const tempId = `temp_prof_${Date.now()}`;
    state.user.photos = [...(state.user.photos || []), { id: tempId, url: localUrl }];
    renderProfileView();
    toast('Uploading photo…');

    const fd = new FormData();
    fd.append('photo', file);
    try {
      const res = await api('/api/profile/photos', { method: 'POST', body: fd });
      state.user = res.user;
      URL.revokeObjectURL(localUrl);
      renderProfileView();
      toast('Photo uploaded!', 'success');
    } catch (err) {
      state.user.photos = (state.user.photos || []).filter(p => p.id !== tempId);
      URL.revokeObjectURL(localUrl);
      renderProfileView();
      toast(err.message, 'error');
    }
  });

  main.querySelectorAll('[data-del-photo]').forEach(btn => {
    btn.onclick = async () => {
      const res = await api(`/api/profile/photos/${btn.dataset.delPhoto}`, { method: 'DELETE' });
      state.user = res.user;
      renderProfileView();
    };
  });
  main.querySelectorAll('[data-set-primary]').forEach(btn => {
    btn.onclick = async () => {
      const res = await api(`/api/profile/photos/${btn.dataset.setPrimary}/primary`, { method: 'PUT' });
      state.user = res.user;
      renderProfileView();
    };
  });

  document.getElementById('prof-verify-btn')?.addEventListener('click', async () => {
    const res = await api('/api/profile/verify', { method: 'POST', body: {} });
    toast(res.message, 'success');
  });
  document.getElementById('prof-logout-btn').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    localStorage.removeItem('orbit_token');
    state.token = '';
    state.user = null;
    state.ws?.close();
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
  };
  document.getElementById('prof-export-btn').onclick = async () => {
    const data = await api('/api/privacy/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `orbit-gdpr-export-${state.user.username}.json`;
    a.click();
    toast('GDPR archive downloaded.', 'success');
  };
  document.getElementById('prof-delete-btn').onclick = async () => {
    if (!confirm('Permanently delete your Orbit account and all data? This cannot be undone.')) return;
    await api('/api/privacy/account', { method: 'DELETE' });
    localStorage.removeItem('orbit_token');
    location.reload();
  };

  document.getElementById('prof-edit-form').onsubmit = async e => {
    e.preventDefault();
    const interests = [...main.querySelectorAll('#pe-interests .toggle-chip.selected')].map(x => x.dataset.interest);
    const languages = [...main.querySelectorAll('#pe-languages .toggle-chip.selected')].map(x => x.dataset.lang);
    try {
      const res = await api('/api/profile', {
        method: 'PUT',
        body: {
          displayName: document.getElementById('pe-name').value,
          city: document.getElementById('pe-city').value,
          country: document.getElementById('pe-country').value,
          relationshipIntent: document.getElementById('pe-intent').value,
          bio: document.getElementById('pe-bio').value,
          interests,
          languages,
          hideCityMinor: document.getElementById('prof-hide-city')?.checked,
        },
      });
      state.user = res.user;
      renderProfileView();
      toast('Profile updated!', 'success');
    } catch (err) { toast(err.message, 'error'); }
  };
}

// ---------- SHARED MODALS ----------
function openReportModal(targetUserId, source, label, videoRoomId = '') {
  openModal(`
    <h3 style="font-size:20px;margin-bottom:6px;">Report ${esc(label)}</h3>
    <p style="font-size:13px;color:var(--ink-secondary);margin-bottom:14px;">Sent directly to Orbit Trust & Safety moderators.</p>
    <div class="form-group">
      <label class="form-label">Reason</label>
      <select id="rep-reason" class="form-select">
        <option>Inappropriate or explicit content</option>
        <option>Spam or scam / external link</option>
        <option>Suspected underage or age mismatch</option>
        <option>Harassment or hate speech</option>
        <option>Impersonation / fake profile</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">Details (optional)</label>
      <textarea id="rep-details" class="form-textarea" placeholder="Add context for our moderation team…"></textarea>
    </div>
    <button class="btn-primary" id="rep-submit">Submit Report</button>
  `);
  document.getElementById('rep-submit').onclick = async () => {
    try {
      const res = await api('/api/safety/report', {
        method: 'POST',
        body: {
          targetUserId,
          source,
          reason: document.getElementById('rep-reason').value,
          details: document.getElementById('rep-details').value,
          videoRoomId,
        },
      });
      toast(res.message, 'success');
      closeModal();
    } catch (err) { toast(err.message, 'error'); }
  };
}

function openNotificationsModal() {
  openModal(`
    <h3 style="font-size:20px;margin-bottom:14px;">Notifications</h3>
    <div style="display:grid;gap:10px;">
      ${state.notifications.length ? state.notifications.map(n => `
        <div style="padding:12px;border-radius:14px;background:var(--bg-subtle);">
          <strong style="font-size:14px;">${esc(n.title)}</strong>
          <p style="font-size:13px;color:var(--ink-secondary);margin-top:2px;">${esc(n.body)}</p>
        </div>
      `).join('') : '<p style="color:var(--ink-muted);font-size:13.5px;">No notifications yet.</p>'}
    </div>
  `);
}

// Keyboard shortcuts on Discover deck
window.addEventListener('keydown', e => {
  if (state.activeTab !== 'discover' || !state.user || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (e.key === 'ArrowRight') performSwipe('like');
  if (e.key === 'ArrowLeft') performSwipe('skip');
  if (e.key === 'ArrowUp') performSwipe('superlike');
  if (e.key.toLowerCase() === 'z') handleUndo();
});

// Boot sequence
(async function init() {
  setTheme(state.theme);
  bindAuthEvents();
  if (state.token) {
    try {
      const me = await api('/api/auth/me');
      state.user = me.user;
      state.unreadMessages = me.unreadMessages;
      state.likesReceivedCount = me.likesReceivedCount;
      state.notifications = me.notifications || [];
      document.getElementById('auth-screen').classList.add('hidden');
      document.getElementById('app-shell').classList.remove('hidden');
      updateHeaderUI();
      connectWebSocket();
      switchTab('discover');
    } catch {
      localStorage.removeItem('orbit_token');
      state.token = '';
    }
  }
})();
