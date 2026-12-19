'use strict';

const STORAGE_KEY = 'steps_pwa_config_v1';
const MIN_TOKEN_LENGTH = 32;
const AUTO_REFRESH_MS = 60000;

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

const state = {
  config: null,
  goal: 10000,
  maxSteps: 100000,
  todayKey: null,
  yesterdayKey: null,
  activeKey: null,
  days: {},
  recent: [],
  queue: [],
  processing: false,
  ready: false,
  lastLoadedAt: 0,
  syncText: 'Načítavam tabuľku…',
  syncKind: 'idle'
};

const el = {
  setupView: document.getElementById('setupView'),
  setupForm: document.getElementById('setupForm'),
  apiUrlInput: document.getElementById('apiUrlInput'),
  tokenInput: document.getElementById('tokenInput'),
  setupError: document.getElementById('setupError'),
  setupSaveBtn: document.getElementById('setupSaveBtn'),
  setupCancelBtn: document.getElementById('setupCancelBtn'),
  setupClearBtn: document.getElementById('setupClearBtn'),

  appView: document.getElementById('appView'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  settingsBtn: document.getElementById('settingsBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  tabToday: document.getElementById('tabToday'),
  tabYesterday: document.getElementById('tabYesterday'),
  dateLabel: document.getElementById('dateLabel'),
  rowPill: document.getElementById('rowPill'),
  stepCount: document.getElementById('stepCount'),
  progressFill: document.getElementById('progressFill'),
  progressStatus: document.getElementById('progressStatus'),
  progressPct: document.getElementById('progressPct'),
  manualForm: document.getElementById('manualForm'),
  manualInput: document.getElementById('manualInput'),
  saveManualBtn: document.getElementById('saveManualBtn'),
  recentGrid: document.getElementById('recentGrid'),
  toast: document.getElementById('toast'),
  stepButtons: Array.from(document.querySelectorAll('.step-btn'))
};

let toastTimer = null;

function formatNum(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
}

function formatCompact(n) {
  if (n <= 0) return '0';
  if (n >= 1000) {
    return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  }
  return String(n);
}

function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2400);
}

function normalizeApiUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    if (u.hostname !== 'script.google.com') return null;
    if (!u.pathname.startsWith('/macros/s/') || !u.pathname.endsWith('/exec')) return null;
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch (_) {
    return null;
  }
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const apiUrl = normalizeApiUrl(parsed && parsed.apiUrl);
    const token = parsed && typeof parsed.token === 'string' ? parsed.token.trim() : '';
    if (!apiUrl || token.length < MIN_TOKEN_LENGTH) return null;
    return { apiUrl: apiUrl, token: token };
  } catch (_) {
    return null;
  }
}

function saveConfig(cfg) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    apiUrl: cfg.apiUrl,
    token: cfg.token
  }));
}

function clearConfig() {
  localStorage.removeItem(STORAGE_KEY);
  state.config = null;
  state.ready = false;
  state.queue = [];
  state.days = {};
  state.recent = [];
  state.todayKey = null;
  state.yesterdayKey = null;
  state.activeKey = null;
  el.apiUrlInput.value = '';
  el.tokenInput.value = '';
}

function showSetup(errorMessage, canCancel) {
  el.appView.hidden = true;
  el.setupView.hidden = false;

  el.apiUrlInput.value = state.config ? state.config.apiUrl : el.apiUrlInput.value;
  el.tokenInput.value = '';

  const hasSaved = Boolean(state.config);
  el.setupCancelBtn.hidden = !(canCancel && hasSaved);
  el.setupClearBtn.hidden = !hasSaved;

  if (errorMessage) {
    el.setupError.textContent = errorMessage;
    el.setupError.hidden = false;
  } else {
    el.setupError.hidden = true;
    el.setupError.textContent = '';
  }
}

function showApp() {
  el.setupView.hidden = true;
  el.appView.hidden = false;
}

function setControlsEnabled(enabled) {
  el.stepButtons.forEach(b => { b.disabled = !enabled; });
  el.saveManualBtn.disabled = !enabled;
  el.manualInput.disabled = !enabled;
}

function setSync(text, kind) {
  state.syncText = text;
  state.syncKind = kind;
  el.statusText.textContent = text;
  el.statusDot.className = 'dot ' + (kind === 'idle' ? '' : kind);
}

function updateRecentLocal(dateKey, steps) {
  const item = state.recent.find(r => r.key === dateKey);
  if (item) {
    item.steps = steps;
    item.exists = true;
  }
}

function render() {
  setControlsEnabled(state.ready);
  el.statusText.textContent = state.syncText;
  el.statusDot.className = 'dot ' + (state.syncKind === 'idle' ? '' : state.syncKind);

  el.tabToday.classList.toggle('active', state.activeKey === state.todayKey);
  el.tabYesterday.classList.toggle('active', state.activeKey === state.yesterdayKey);

  const day = state.activeKey ? state.days[state.activeKey] : null;
  if (!day) return;

  el.dateLabel.textContent = day.label;
  el.rowPill.textContent = day.row ? 'riadok ' + day.row : 'nový riadok';
  el.stepCount.textContent = formatNum(day.steps);

  const pct = Math.round((day.steps / state.goal) * 100);
  const clampedPct = Math.min(100, Math.max(0, pct));
  const isDone = day.steps >= state.goal;

  el.progressFill.style.width = clampedPct + '%';
  el.progressFill.classList.toggle('done', isDone);
  el.progressPct.textContent = pct + ' %';

  if (isDone) {
    const extra = day.steps - state.goal;
    el.progressStatus.className = 'done-text';
    el.progressStatus.textContent = extra > 0
      ? 'Cieľ splnený (+' + formatNum(extra) + ')'
      : 'Cieľ splnený';
  } else {
    el.progressStatus.className = '';
    el.progressStatus.textContent = 'Chýba ' + formatNum(state.goal - day.steps) + ' krokov';
  }

  renderRecent();
}

function renderRecent() {
  el.recentGrid.innerHTML = '';
  if (!state.recent.length) return;

  const maxVal = Math.max(state.goal, ...state.recent.map(r => r.steps), 1);

  state.recent.forEach(item => {
    const col = document.createElement('div');
    col.className = 'bar-col';

    const valEl = document.createElement('div');
    valEl.className = 'bar-val';
    valEl.textContent = formatCompact(item.steps);

    const slot = document.createElement('div');
    slot.className = 'bar-slot';

    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    if (item.steps >= state.goal) fill.classList.add('goal-met');
    if (item.key === state.activeKey) fill.classList.add('selected');
    const hPct = item.steps > 0 ? Math.max(8, Math.round((item.steps / maxVal) * 100)) : 5;
    fill.style.height = hPct + '%';

    const dayEl = document.createElement('div');
    dayEl.className = 'bar-day' + (item.isToday ? ' today' : '');
    dayEl.textContent = item.dayShort;

    slot.appendChild(fill);
    col.appendChild(valEl);
    col.appendChild(slot);
    col.appendChild(dayEl);
    el.recentGrid.appendChild(col);
  });
}

async function apiCall(cfg, payload) {
  let res;
  try {
    res = await fetch(cfg.apiUrl, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(Object.assign({}, payload, { token: cfg.token }))
    });
  } catch (_) {
    throw new Error('Sieťová chyba alebo blokované spojenie. Skontroluj pripojenie a prístup „Ktokoľvek“.');
  }

  if (!res.ok) {
    throw new Error('Server vrátil HTTP ' + res.status + '.');
  }

  let json;
  try {
    json = await res.json();
  } catch (_) {
    throw new Error('Neplatná odpoveď. Over, či má nasadenie nastavenie „Ktokoľvek“.');
  }

  if (!json || json.ok !== true) {
    const msg = json && json.error ? String(json.error) : 'Chyba komunikácie s API.';
    if (json && json.code === 'UNAUTHORIZED') {
      throw new AuthError(msg);
    }
    throw new Error(msg);
  }

  return json.data;
}

function applyServerState(data, preserveActive) {
  state.goal = data.goal;
  state.maxSteps = data.maxSteps || 100000;
  state.todayKey = data.todayKey;
  state.yesterdayKey = data.yesterdayKey;
  state.days = data.days;
  state.recent = data.recent;
  state.lastLoadedAt = Date.now();

  el.manualInput.max = String(state.maxSteps);

  if (!preserveActive || !state.activeKey || !state.days[state.activeKey]) {
    state.activeKey = data.todayKey;
  }

  state.ready = true;
  const active = state.days[state.activeKey];
  setSync(active && active.row ? 'Pripojené · riadok ' + active.row : 'Pripojené', 'ok');
  render();
}

async function loadData(preserveActive) {
  if (!state.config) {
    showSetup('', false);
    return;
  }

  if (state.processing || state.queue.length > 0) {
    showToast('Počkaj, ukladajú sa zmeny…');
    return;
  }

  showApp();
  setSync('Načítavam tabuľku…', 'saving');

  try {
    const data = await apiCall(state.config, { action: 'get' });
    applyServerState(data, preserveActive);
  } catch (err) {
    state.ready = false;
    render();
    if (err instanceof AuthError) {
      showSetup('Neplatný alebo zmenený token. Zadaj aktuálny token.', false);
    } else {
      setSync('Chyba načítania', 'error');
      showToast(err && err.message ? err.message : 'Nepodarilo sa načítať dáta.');
    }
  }
}

function enqueueJob(job) {
  if (!state.ready || !state.config || !state.activeKey) return;
  const day = state.days[job.dateKey];
  if (!day) return;

  if (job.action === 'add') {
    if (job.delta < 0 && day.steps <= 0) return;
    if (job.delta > 0 && day.steps + job.delta > state.maxSteps) {
      showToast('Prekročený denný strop ' + formatNum(state.maxSteps) + ' krokov.');
      return;
    }
    day.steps = Math.max(0, day.steps + job.delta);
  } else if (job.action === 'set') {
    day.steps = job.steps;
  }

  updateRecentLocal(job.dateKey, day.steps);
  state.queue.push(job);
  setSync('Ukladám…', 'saving');
  render();
  processQueue();
}

async function processQueue() {
  if (state.processing || state.queue.length === 0 || !state.config) return;
  state.processing = true;
  const job = state.queue.shift();

  try {
    const res = await apiCall(state.config, job);
    const day = state.days[res.dateKey];
    if (day) {
      day.row = res.row;
      day.exists = true;
      const hasMoreForDay = state.queue.some(q => q.dateKey === res.dateKey);
      if (!hasMoreForDay) {
        day.steps = res.steps;
        updateRecentLocal(res.dateKey, res.steps);
      }
    }
    state.processing = false;

    if (state.queue.length === 0) {
      state.lastLoadedAt = Date.now();
      setSync('Uložené · riadok ' + res.row, 'ok');
    }
    render();
    processQueue();
  } catch (err) {
    state.queue = [];
    state.processing = false;
    if (err instanceof AuthError) {
      state.ready = false;
      showSetup('Token bol zamietnutý. Zadaj aktuálny token.', false);
      return;
    }
    setSync('Chyba synchronizácie', 'error');
    showToast(err && err.message ? err.message : 'Chyba pri zápise.');
    render();
    loadData(true);
  }
}

el.setupForm.addEventListener('submit', async e => {
  e.preventDefault();
  el.setupError.hidden = true;

  const normalizedUrl = normalizeApiUrl(el.apiUrlInput.value);
  if (!normalizedUrl) {
    el.setupError.textContent = 'Zadaj platnú adresu https://script.google.com/macros/s/.../exec.';
    el.setupError.hidden = false;
    return;
  }

  const token = el.tokenInput.value.trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    el.setupError.textContent = 'Token musí mať aspoň ' + MIN_TOKEN_LENGTH + ' znakov.';
    el.setupError.hidden = false;
    return;
  }

  const candidate = { apiUrl: normalizedUrl, token: token };
  el.setupSaveBtn.disabled = true;
  el.setupSaveBtn.textContent = 'Overujem…';

  try {
    const data = await apiCall(candidate, { action: 'get' });
    saveConfig(candidate);
    state.config = candidate;
    el.tokenInput.value = '';
    showApp();
    applyServerState(data, false);
    showToast('Pripojené');
  } catch (err) {
    el.setupError.textContent = err && err.message ? err.message : 'Overenie zlyhalo.';
    el.setupError.hidden = false;
  } finally {
    el.setupSaveBtn.disabled = false;
    el.setupSaveBtn.textContent = 'Uložiť a pripojiť';
  }
});

el.setupCancelBtn.addEventListener('click', () => {
  if (state.config) {
    showApp();
  }
});

el.setupClearBtn.addEventListener('click', () => {
  clearConfig();
  showSetup('', false);
  showToast('Token vymazaný z mobilu');
});

el.settingsBtn.addEventListener('click', () => {
  if (state.processing || state.queue.length > 0) {
    showToast('Počkaj, ukladajú sa zmeny…');
    return;
  }
  showSetup('', true);
});

el.refreshBtn.addEventListener('click', () => loadData(true));

el.tabToday.addEventListener('click', () => {
  if (!state.todayKey) return;
  state.activeKey = state.todayKey;
  render();
});

el.tabYesterday.addEventListener('click', () => {
  if (!state.yesterdayKey) return;
  state.activeKey = state.yesterdayKey;
  render();
});

el.stepButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const delta = parseInt(btn.dataset.delta, 10);
    enqueueJob({ action: 'add', dateKey: state.activeKey, delta: delta });
  });
});

el.manualForm.addEventListener('submit', e => {
  e.preventDefault();
  const raw = el.manualInput.value.trim();
  if (!/^\d+$/.test(raw)) {
    showToast('Zadaj celé nezáporné číslo.');
    return;
  }
  const val = parseInt(raw, 10);
  if (val > state.maxSteps) {
    showToast('Maximum je ' + formatNum(state.maxSteps) + ' krokov.');
    return;
  }
  el.manualInput.value = '';
  el.manualInput.blur();
  enqueueJob({ action: 'set', dateKey: state.activeKey, steps: val });
  showToast('Nastavené na ' + formatNum(val));
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.config && !el.appView.hidden) {
    if (!state.processing && state.queue.length === 0 && Date.now() - state.lastLoadedAt > AUTO_REFRESH_MS) {
      loadData(true);
    }
  }
});

window.addEventListener('beforeunload', e => {
  if (state.processing || state.queue.length > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

state.config = loadConfig();
if (state.config) {
  loadData(false);
} else {
  showSetup('', false);
}
