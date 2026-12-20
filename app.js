'use strict';

const STORAGE_CONFIG_KEY = 'steps_pwa_config_v1';
const STORAGE_SNAPSHOT_KEY = 'steps_pwa_snapshot_v2';
const STORAGE_QUEUE_KEY = 'steps_pwa_queue_v2';

const MIN_TOKEN_LENGTH = 32;
const AUTO_REFRESH_MS = 60000;
const REQUEST_TIMEOUT_MS = 20000;
const UNDO_WINDOW_MS = 6000;
const TIMEZONE = 'Europe/Bratislava';

const DAYS_SK = ['', 'Pondelok', 'Utorok', 'Streda', 'Štvrtok', 'Piatok', 'Sobota', 'Nedeľa'];
const DAYS_SHORT_SK = ['', 'Po', 'Ut', 'St', 'Št', 'Pi', 'So', 'Ne'];

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

class PermanentApiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'PermanentApiError';
    this.code = code || 'BAD_REQUEST';
  }
}

const state = {
  config: null,
  goal: 10000,
  maxSteps: 100000,
  todayKey: null,
  yesterdayKey: null,
  recentKeys: [],
  activeKey: null,
  activeTab: 'steps',
  serverDays: {},
  defaults: { weight: null, sleepDuration: '8:00', sleepQuality: null, restingHr: null },
  queue: [],
  inFlightOpId: null,
  processing: false,
  retryTimer: null,
  retryAttempt: 0,
  hasSnapshot: false,
  lastLoadedAt: 0,
  syncText: 'Načítavam…',
  syncKind: 'idle',
  dayDraft: null,
  dayDirtyKeys: new Set(),
  modalMode: null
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

  dateSegmented: document.getElementById('dateSegmented'),
  tabToday: document.getElementById('tabToday'),
  tabYesterday: document.getElementById('tabYesterday'),
  yesterdayDot: document.getElementById('yesterdayDot'),
  tabOther: document.getElementById('tabOther'),

  missingBanner: document.getElementById('missingBanner'),
  missingBannerText: document.getElementById('missingBannerText'),

  panelSteps: document.getElementById('panelSteps'),
  dateLabel: document.getElementById('dateLabel'),
  stepCountBtn: document.getElementById('stepCountBtn'),
  stepCount: document.getElementById('stepCount'),
  progressFill: document.getElementById('progressFill'),
  progressStatus: document.getElementById('progressStatus'),
  progressPct: document.getElementById('progressPct'),
  recentGrid: document.getElementById('recentGrid'),
  chartGoalLabel: document.getElementById('chartGoalLabel'),
  stepButtons: Array.from(document.querySelectorAll('.step-btn')),

  panelDay: document.getElementById('panelDay'),
  dayDateLabel: document.getElementById('dayDateLabel'),
  dayStatusPill: document.getElementById('dayStatusPill'),
  dayStripGrid: document.getElementById('dayStripGrid'),
  weightHint: document.getElementById('weightHint'),
  weightValueBtn: document.getElementById('weightValueBtn'),
  weightValue: document.getElementById('weightValue'),
  sleepHint: document.getElementById('sleepHint'),
  sleepValueBtn: document.getElementById('sleepValueBtn'),
  sleepValue: document.getElementById('sleepValue'),
  qualityHint: document.getElementById('qualityHint'),
  ratingBtns: Array.from(document.querySelectorAll('.rating-btn')),
  hrHint: document.getElementById('hrHint'),
  hrValueBtn: document.getElementById('hrValueBtn'),
  hrValue: document.getElementById('hrValue'),
  activityBtns: Array.from(document.querySelectorAll('#activityRow .seg-btn')),
  workoutRow: document.getElementById('workoutRow'),
  workoutBtns: Array.from(document.querySelectorAll('.chip-btn')),
  saveDayBtn: document.getElementById('saveDayBtn'),

  bottomNav: document.getElementById('bottomNav'),
  navSteps: document.getElementById('navSteps'),
  navDay: document.getElementById('navDay'),
  navDayDot: document.getElementById('navDayDot'),

  modalBackdrop: document.getElementById('modalBackdrop'),
  modalTitle: document.getElementById('modalTitle'),
  modalForm: document.getElementById('modalForm'),
  modalInput: document.getElementById('modalInput'),
  modalHint: document.getElementById('modalHint'),
  modalClearBtn: document.getElementById('modalClearBtn'),
  modalCancelBtn: document.getElementById('modalCancelBtn'),
  modalConfirmBtn: document.getElementById('modalConfirmBtn'),

  toast: document.getElementById('toast'),
  toastText: document.getElementById('toastText'),
  toastUndoBtn: document.getElementById('toastUndoBtn')
};

let toastTimer = null;
let lastUndo = null;

function vibrate(pattern) {
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch (_) {}
}

function genOpId() {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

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

function formatWeight(val) {
  if (val === null || val === undefined || !isFinite(val)) return '—';
  return Number(val).toFixed(1).replace('.', ',');
}

function getLocalTodayKey() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch (_) {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
}

function shiftDateKey(dateKey, offsetDays) {
  const p = dateKey.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + offsetDays, 12, 0, 0));
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

function getIsoWeekday(dateKey) {
  const p = dateKey.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12, 0, 0));
  const jsDay = d.getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

function formatDisplayDate(dateKey) {
  const p = dateKey.split('-').map(Number);
  return DAYS_SK[getIsoWeekday(dateKey)] + ', ' + p[2] + '. ' + p[1] + '. ' + p[0];
}

function formatShortDate(dateKey) {
  const p = dateKey.split('-').map(Number);
  return p[2] + '. ' + p[1] + '.';
}

function defaultWorkoutForDate(dateKey) {
  const wd = getIsoWeekday(dateKey);
  if (wd === 3) return 'Full Body A';
  if (wd === 6) return 'Full Body B';
  if (wd === 7) return 'Full Body C';
  return 'Full Body A';
}

function makeEmptyDay(key, todayKey) {
  const p = key.split('-').map(Number);
  return {
    key: key,
    label: formatDisplayDate(key),
    shortDate: formatShortDate(key),
    dayNum: p[2],
    dayShort: DAYS_SHORT_SK[getIsoWeekday(key)],
    isToday: key === todayKey,
    isYesterday: key === shiftDateKey(todayKey, -1),
    row: null,
    exists: false,
    steps: 0,
    weight: null,
    sleepDuration: null,
    sleepQuality: null,
    restingHr: null,
    training: false,
    activity: null,
    workoutLabel: null
  };
}

function minutesToSleep(mins) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(mins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return h + ':' + String(m).padStart(2, '0');
}

function sleepToMinutes(str) {
  if (typeof str !== 'string') return null;
  const m = str.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const mins = parseInt(m[2], 10);
  if (h < 0 || h > 23) return null;
  return h * 60 + mins;
}

function getMissingFields(day) {
  if (!day) return [];
  const missing = [];
  if (!day.steps || day.steps <= 0) missing.push('kroky');
  if (day.weight === null || day.weight === undefined) missing.push('váha');
  if (!day.sleepDuration) missing.push('spánok');
  if (day.sleepQuality === null || day.sleepQuality === undefined) missing.push('kvalita');
  if (!day.activity) missing.push('aktivita');
  return missing;
}

function showToast(msg, undoInfo) {
  el.toastText.textContent = msg;
  if (undoInfo) {
    lastUndo = undoInfo;
    el.toastUndoBtn.hidden = false;
  } else {
    lastUndo = null;
    el.toastUndoBtn.hidden = true;
  }
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.remove('show');
    lastUndo = null;
  }, undoInfo ? UNDO_WINDOW_MS : 2400);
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
    const raw = localStorage.getItem(STORAGE_CONFIG_KEY);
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
  localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify({
    apiUrl: cfg.apiUrl,
    token: cfg.token
  }));
}

function loadQueue() {
  try {
    const raw = localStorage.getItem(STORAGE_QUEUE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(op => op && op.opId && op.action && op.dateKey) : [];
  } catch (_) {
    return [];
  }
}

function saveQueue() {
  try {
    localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(state.queue));
  } catch (_) {}
}

function loadSnapshot() {
  try {
    const raw = localStorage.getItem(STORAGE_SNAPSHOT_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw);
    if (!snap || !snap.days || !snap.todayKey) return null;
    return snap;
  } catch (_) {
    return null;
  }
}

function saveSnapshot() {
  try {
    localStorage.setItem(STORAGE_SNAPSHOT_KEY, JSON.stringify({
      goal: state.goal,
      maxSteps: state.maxSteps,
      todayKey: state.todayKey,
      yesterdayKey: state.yesterdayKey,
      recentKeys: state.recentKeys,
      days: state.serverDays,
      defaults: state.defaults,
      savedAt: state.lastLoadedAt
    }));
  } catch (_) {}
}

function clearConfig() {
  localStorage.removeItem(STORAGE_CONFIG_KEY);
  state.config = null;
  el.apiUrlInput.value = '';
  el.tokenInput.value = '';
}

function rebuildDateWindow(serverTodayKey) {
  const localToday = getLocalTodayKey();
  const baseToday = serverTodayKey && serverTodayKey >= localToday ? serverTodayKey : localToday;
  state.todayKey = baseToday;
  state.yesterdayKey = shiftDateKey(baseToday, -1);
  state.recentKeys = [];
  for (let i = -6; i <= 0; i++) {
    const k = shiftDateKey(baseToday, i);
    state.recentKeys.push(k);
    if (!state.serverDays[k]) {
      state.serverDays[k] = makeEmptyDay(k, baseToday);
    } else {
      state.serverDays[k].isToday = (k === baseToday);
      state.serverDays[k].isYesterday = (k === state.yesterdayKey);
      state.serverDays[k].label = formatDisplayDate(k);
      state.serverDays[k].shortDate = formatShortDate(k);
      state.serverDays[k].dayShort = DAYS_SHORT_SK[getIsoWeekday(k)];
      state.serverDays[k].dayNum = parseInt(k.split('-')[2], 10);
    }
  }
  if (!state.activeKey || state.recentKeys.indexOf(state.activeKey) === -1) {
    state.activeKey = baseToday;
  }
}

function getEffectiveDay(dateKey) {
  const base = state.serverDays[dateKey]
    ? Object.assign({}, state.serverDays[dateKey])
    : makeEmptyDay(dateKey, state.todayKey || getLocalTodayKey());

  for (let i = 0; i < state.queue.length; i++) {
    const op = state.queue[i];
    if (op.dateKey !== dateKey) continue;
    if (op.action === 'add') {
      base.steps = Math.max(0, Math.min(state.maxSteps, (base.steps || 0) + op.delta));
      base.exists = true;
    } else if (op.action === 'set') {
      base.steps = Math.max(0, Math.min(state.maxSteps, op.steps));
      base.exists = true;
    } else if (op.action === 'setDay' && op.day) {
      Object.assign(base, op.day);
      base.exists = true;
    }
  }
  return base;
}

function loadDayDraft(forceReset) {
  if (!state.activeKey) return;
  if (!forceReset && state.dayDraft && state.dayDraft._key === state.activeKey && state.dayDirtyKeys.size > 0) {
    return;
  }
  const day = getEffectiveDay(state.activeKey);
  state.dayDraft = {
    _key: state.activeKey,
    weight: day.weight,
    sleepDuration: day.sleepDuration,
    sleepQuality: day.sleepQuality,
    restingHr: day.restingHr,
    activity: day.activity,
    training: day.training,
    workoutLabel: day.workoutLabel
  };
  state.dayDirtyKeys.clear();
}

function getPreviousValue(field) {
  if (!state.activeKey) return state.defaults[field] ?? null;
  const idx = state.recentKeys.indexOf(state.activeKey);
  if (idx > 0) {
    for (let i = idx - 1; i >= 0; i--) {
      const d = getEffectiveDay(state.recentKeys[i]);
      if (d[field] !== null && d[field] !== undefined && d[field] !== '') {
        return d[field];
      }
    }
  }
  return state.defaults[field] ?? null;
}

function showSetup(errorMessage, canCancel) {
  el.appView.hidden = true;
  el.bottomNav.hidden = true;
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
  el.bottomNav.hidden = false;
}

function setSync(text, kind) {
  state.syncText = text;
  state.syncKind = kind;
  el.statusText.textContent = text;
  el.statusDot.className = 'dot ' + (kind === 'idle' ? '' : kind);
}

function updateSyncIndicator() {
  if (state.queue.length > 0) {
    if (!navigator.onLine) {
      setSync('Offline · ' + state.queue.length + ' čaká', 'saving');
    } else if (state.processing) {
      setSync('Ukladám (' + state.queue.length + ')…', 'saving');
    } else {
      setSync('Čaká na signál (' + state.queue.length + ')', 'saving');
    }
    return;
  }
  if (!navigator.onLine) {
    setSync('Offline režim', 'saving');
    return;
  }
  if (state.syncKind === 'error') return;
  if (state.hasSnapshot) {
    setSync('Uložené', 'ok');
  }
}

function render() {
  if (!state.activeKey) return;

  el.panelSteps.hidden = (state.activeTab !== 'steps');
  el.panelDay.hidden = (state.activeTab !== 'day');
  el.navSteps.classList.toggle('active', state.activeTab === 'steps');
  el.navDay.classList.toggle('active', state.activeTab === 'day');

  const isToday = state.activeKey === state.todayKey;
  const isYesterday = state.activeKey === state.yesterdayKey;
  const isOther = !isToday && !isYesterday;

  el.tabToday.classList.toggle('active', isToday);
  el.tabYesterday.classList.toggle('active', isYesterday);
  el.dateSegmented.classList.toggle('has-other', isOther);
  el.tabOther.hidden = !isOther;

  const activeDay = getEffectiveDay(state.activeKey);
  if (isOther) {
    el.tabOther.classList.add('active');
    el.tabOther.textContent = activeDay.dayShort + ' ' + activeDay.shortDate;
  }

  const yesterdayDay = state.yesterdayKey ? getEffectiveDay(state.yesterdayKey) : null;
  const yMissing = yesterdayDay ? getMissingFields(yesterdayDay) : [];
  const hasYesterdayMissing = yMissing.length > 0;
  el.yesterdayDot.hidden = !hasYesterdayMissing;
  el.navDayDot.hidden = !hasYesterdayMissing;

  if (hasYesterdayMissing && state.activeKey === state.todayKey && state.activeTab === 'steps') {
    el.missingBanner.hidden = false;
    el.missingBannerText.textContent = 'Včera chýba: ' + yMissing.join(', ');
  } else if (hasYesterdayMissing && isYesterday && state.activeTab === 'steps' && yMissing.some(f => f !== 'kroky')) {
    el.missingBanner.hidden = false;
    el.missingBannerText.textContent = 'Včera chýba: ' + yMissing.join(', ');
  } else {
    el.missingBanner.hidden = true;
  }

  updateSyncIndicator();

  if (state.activeTab === 'steps') {
    renderStepsPanel(activeDay);
  } else {
    renderDayPanel(activeDay);
  }
}

function renderStepsPanel(day) {
  el.dateLabel.textContent = day.label;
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
    const missing = state.goal - day.steps;
    el.progressStatus.className = '';
    el.progressStatus.textContent = 'z cieľa ' + formatNum(state.goal) + ' · chýba ' + formatNum(missing);
  }

  const controlsReady = state.hasSnapshot;
  el.stepButtons.forEach(b => { b.disabled = !controlsReady; });
  el.stepCountBtn.disabled = !controlsReady;

  renderRecentChart();
}

function renderRecentChart() {
  el.recentGrid.innerHTML = '';
  const goalVal = Math.max(1, state.goal || 10000);
  if (el.chartGoalLabel) {
    el.chartGoalLabel.textContent = formatNum(goalVal);
  }
  if (!state.recentKeys.length) return;

  const items = state.recentKeys.map(k => getEffectiveDay(k));

  const bgRow = document.createElement('div');
  bgRow.className = 'recent-bg-row';
  bgRow.setAttribute('aria-hidden', 'true');

  const valsRow = document.createElement('div');
  valsRow.className = 'recent-vals-row';
  valsRow.setAttribute('aria-hidden', 'true');

  const barsBand = document.createElement('div');
  barsBand.className = 'recent-bars-band';
  barsBand.setAttribute('aria-hidden', 'true');

  const goalLine = document.createElement('div');
  goalLine.className = 'chart-goal-line';
  barsBand.appendChild(goalLine);

  const daysRow = document.createElement('div');
  daysRow.className = 'recent-days-row';
  daysRow.setAttribute('aria-hidden', 'true');

  const hitRow = document.createElement('div');
  hitRow.className = 'recent-hit-row';

  items.forEach(item => {
    const isSelected = item.key === state.activeKey;
    const isGoalMet = item.steps >= goalVal;

    const bgCell = document.createElement('div');
    bgCell.className = 'bar-col-bg' + (isSelected ? ' selected' : '');
    bgRow.appendChild(bgCell);

    const valEl = document.createElement('div');
    valEl.className = 'bar-val' + (isSelected ? ' selected' : '');
    valEl.textContent = formatCompact(item.steps);
    valsRow.appendChild(valEl);

    const slot = document.createElement('div');
    slot.className = 'bar-slot';

    const track = document.createElement('div');
    track.className = 'bar-track' + (isSelected ? ' selected' : '');

    const fill = document.createElement('div');
    let fillCls = 'bar-fill';
    if (item.steps > 0) fillCls += ' has-steps';
    if (isGoalMet) fillCls += ' goal-met';
    fill.className = fillCls;

    let hPct = 0;
    if (item.steps > 0) {
      if (isGoalMet) {
        hPct = 100;
      } else {
        // Strop je cieľ (napr. 10 000): 6 500 -> presne 65 %, pod cieľom max 99 %
        hPct = Math.min(99, Math.round((item.steps / goalVal) * 100));
      }
    }
    fill.style.height = hPct + '%';

    track.appendChild(fill);
    slot.appendChild(track);
    barsBand.appendChild(slot);

    const dayEl = document.createElement('div');
    dayEl.className = 'bar-day' + (item.isToday ? ' today' : '');
    dayEl.textContent = item.dayShort;
    daysRow.appendChild(dayEl);

    const hitBtn = document.createElement('button');
    hitBtn.type = 'button';
    hitBtn.className = 'bar-hit';
    hitBtn.setAttribute('aria-label', item.label + ': ' + formatNum(item.steps) + ' krokov');
    hitBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    hitBtn.addEventListener('click', () => {
      switchActiveDate(item.key);
      vibrate(8);
    });
    hitRow.appendChild(hitBtn);
  });

  el.recentGrid.appendChild(bgRow);
  el.recentGrid.appendChild(valsRow);
  el.recentGrid.appendChild(barsBand);
  el.recentGrid.appendChild(daysRow);
  el.recentGrid.appendChild(hitRow);
}

function renderDayPanel(activeDay) {
  if (!state.dayDraft || state.dayDraft._key !== state.activeKey) {
    loadDayDraft(true);
  }
  const draft = state.dayDraft;
  const currentDay = activeDay || getEffectiveDay(state.activeKey);

  if (el.dayDateLabel) {
    el.dayDateLabel.textContent = currentDay.label;
  }
  if (el.dayStatusPill) {
    const missing = getMissingFields(currentDay);
    if (missing.length === 0) {
      el.dayStatusPill.textContent = 'Kompletné';
      el.dayStatusPill.className = 'day-status-pill complete';
    } else {
      el.dayStatusPill.textContent = 'Chýba: ' + missing.join(', ');
      el.dayStatusPill.className = 'day-status-pill incomplete';
    }
  }

  // 7-day chip strip
  el.dayStripGrid.innerHTML = '';
  state.recentKeys.forEach(k => {
    const d = getEffectiveDay(k);
    const missing = getMissingFields(d);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'strip-btn' + (k === state.activeKey ? ' active' : '');

    const daySpan = document.createElement('span');
    daySpan.className = 'strip-day';
    daySpan.textContent = d.dayShort;

    const numSpan = document.createElement('span');
    numSpan.className = 'strip-num';
    numSpan.textContent = String(d.dayNum);

    const dotSpan = document.createElement('span');
    dotSpan.className = 'strip-dot ' + (missing.length === 0 ? 'complete' : 'incomplete');

    btn.appendChild(daySpan);
    btn.appendChild(numSpan);
    btn.appendChild(dotSpan);
    btn.addEventListener('click', () => {
      switchActiveDate(k);
      vibrate(8);
    });
    el.dayStripGrid.appendChild(btn);
  });

  // Weight
  const wPrev = getPreviousValue('weight');
  const wShown = draft.weight !== null && draft.weight !== undefined ? draft.weight : wPrev;
  const wIsSug = (draft.weight === null || draft.weight === undefined) && wPrev !== null;
  el.weightValue.textContent = formatWeight(wShown);
  el.weightValueBtn.classList.toggle('is-suggestion', wIsSug);
  el.weightHint.hidden = !wIsSug;
  if (wIsSug) el.weightHint.textContent = 'návrh · ' + formatWeight(wPrev) + ' kg';

  // Sleep duration
  const sPrev = getPreviousValue('sleepDuration') || '8:00';
  const sShown = draft.sleepDuration || sPrev;
  const sIsSug = !draft.sleepDuration;
  el.sleepValue.textContent = sShown;
  el.sleepValueBtn.classList.toggle('is-suggestion', sIsSug);
  el.sleepHint.hidden = !sIsSug;
  if (sIsSug) el.sleepHint.textContent = 'návrh · ' + sPrev;

  // Sleep quality
  el.ratingBtns.forEach(btn => {
    const r = parseInt(btn.dataset.rating, 10);
    btn.classList.toggle('active', draft.sleepQuality === r);
  });
  el.qualityHint.textContent = draft.sleepQuality ? draft.sleepQuality + '/5' : 'nevyplnené';

  // Resting HR
  const hrPrev = getPreviousValue('restingHr');
  const hrShown = draft.restingHr !== null && draft.restingHr !== undefined ? draft.restingHr : hrPrev;
  const hrIsSug = (draft.restingHr === null || draft.restingHr === undefined) && hrPrev !== null;
  el.hrValue.textContent = hrShown !== null && hrShown !== undefined ? String(hrShown) : '—';
  el.hrValueBtn.classList.toggle('is-suggestion', hrIsSug);
  el.hrHint.hidden = !hrIsSug;
  if (hrIsSug) el.hrHint.textContent = 'návrh · ' + hrPrev + ' bpm';

  // Activity & Workout
  el.activityBtns.forEach(btn => {
    btn.classList.toggle('active', draft.activity === btn.dataset.activity);
  });
  const isStrength = draft.activity === 'Silový trening';
  el.workoutRow.hidden = !isStrength;
  el.workoutBtns.forEach(btn => {
    btn.classList.toggle('active', draft.workoutLabel === btn.dataset.workout);
  });

  // Save button state
  const count = state.dayDirtyKeys.size;
  el.saveDayBtn.disabled = count === 0 || !state.hasSnapshot;
  el.saveDayBtn.classList.toggle('is-dirty', count > 0);
  if (count === 0) {
    el.saveDayBtn.textContent = 'Všetko uložené';
  } else if (count === 1) {
    el.saveDayBtn.textContent = 'Uložiť deň (1 zmena)';
  } else if (count < 5) {
    el.saveDayBtn.textContent = 'Uložiť deň (' + count + ' zmeny)';
  } else {
    el.saveDayBtn.textContent = 'Uložiť deň (' + count + ' zmien)';
  }
}

function switchActiveDate(dateKey) {
  if (!dateKey || state.activeKey === dateKey) return;
  if (state.dayDirtyKeys.size > 0) {
    showToast('Neuložené zmeny dňa zahodené');
  }
  state.activeKey = dateKey;
  loadDayDraft(true);
  render();
}

function switchTab(tab) {
  state.activeTab = tab;
  if (tab === 'day') {
    loadDayDraft(false);
  }
  render();
}

function markDirty(keys) {
  keys.forEach(k => state.dayDirtyKeys.add(k));
}

async function apiCall(cfg, payload) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let res;
  try {
    res = await fetch(cfg.apiUrl, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(Object.assign({}, payload, { token: cfg.token }))
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Vypršal čas spojenia.');
    }
    throw new Error('Sieťová chyba alebo chýba signál.');
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    throw new Error('Server vrátil HTTP ' + res.status + '.');
  }

  let json;
  try {
    json = await res.json();
  } catch (_) {
    throw new Error('Neplatná odpoveď servera.');
  }

  if (!json || json.ok !== true) {
    const code = json && json.code ? String(json.code) : 'ERROR';
    const msg = json && json.error ? String(json.error) : 'Chyba komunikácie s API.';
    if (code === 'UNAUTHORIZED') {
      throw new AuthError(msg);
    }
    if (
      code === 'INVALID_DELTA' ||
      code === 'INVALID_STEPS' ||
      code === 'INVALID_DAY' ||
      code === 'DATE_NOT_ALLOWED' ||
      code === 'OUT_OF_RANGE' ||
      code === 'BAD_JSON' ||
      code === 'BAD_REQUEST' ||
      code === 'UNKNOWN_ACTION' ||
      code === 'PAYLOAD_TOO_LARGE'
    ) {
      throw new PermanentApiError(msg, code);
    }
    throw new Error(msg);
  }

  return json.data;
}

function applyServerSnapshot(data) {
  state.goal = data.goal || 10000;
  state.maxSteps = data.maxSteps || 100000;
  if (data.defaults) {
    state.defaults = data.defaults;
  }
  state.serverDays = data.days || {};
  state.lastLoadedAt = Date.now();
  state.hasSnapshot = true;
  rebuildDateWindow(data.todayKey);
  saveSnapshot();
  loadDayDraft(false);
  render();
}

function applyDayResult(dayObj) {
  if (!dayObj || !dayObj.key) return;
  state.serverDays[dayObj.key] = dayObj;
  state.lastLoadedAt = Date.now();
  saveSnapshot();
  if (state.dayDirtyKeys.size === 0 && dayObj.key === state.activeKey) {
    loadDayDraft(true);
  }
}

async function loadData(silent) {
  if (!state.config) {
    showSetup('', false);
    return;
  }

  if (state.queue.length > 0 && navigator.onLine) {
    flushQueue();
    return;
  }

  showApp();
  if (!silent && !state.hasSnapshot) {
    setSync('Načítavam…', 'saving');
  } else if (!silent && navigator.onLine) {
    setSync('Obnovujem…', 'saving');
  }

  if (!navigator.onLine) {
    if (state.hasSnapshot) {
      rebuildDateWindow(state.todayKey);
      render();
    } else {
      setSync('Offline · bez dát', 'saving');
    }
    return;
  }

  try {
    const data = await apiCall(state.config, { action: 'get' });
    applyServerSnapshot(data);
    setSync('Uložené', 'ok');
    render();
  } catch (err) {
    if (err instanceof AuthError) {
      showSetup('Neplatný alebo zmenený token. Lokálna fronta ostala zachovaná.', false);
      return;
    }
    if (state.hasSnapshot) {
      setSync('Offline režim', 'saving');
      if (!silent) showToast(err && err.message ? err.message : 'Nepodarilo sa obnoviť.');
      render();
    } else {
      setSync('Chyba načítania', 'error');
      showToast(err && err.message ? err.message : 'Nepodarilo sa načítať dáta.');
    }
  }
}

function scheduleRetry() {
  clearTimeout(state.retryTimer);
  if (state.queue.length === 0 || !navigator.onLine || !state.config) return;
  const delays = [3000, 6000, 12000, 30000, 60000];
  const waitMs = delays[Math.min(state.retryAttempt, delays.length - 1)];
  state.retryAttempt += 1;
  state.retryTimer = setTimeout(() => flushQueue(), waitMs);
}

function enqueueOp(op, undoMeta, toastMessage) {
  op.opId = genOpId();
  op.createdAt = Date.now();
  state.queue.push(op);
  saveQueue();
  state.retryAttempt = 0;

  if (toastMessage) {
    showToast(toastMessage, undoMeta ? Object.assign({ opId: op.opId }, undoMeta) : null);
  }
  render();
  flushQueue();
}

async function flushQueue() {
  if (state.processing || state.queue.length === 0 || !state.config) return;
  if (!navigator.onLine) {
    render();
    return;
  }

  state.processing = true;
  const op = state.queue[0];
  state.inFlightOpId = op.opId;
  render();

  try {
    const payload = { action: op.action, dateKey: op.dateKey, opId: op.opId };
    if (op.action === 'add') payload.delta = op.delta;
    if (op.action === 'set') payload.steps = op.steps;
    if (op.action === 'setDay') payload.day = op.day;

    const res = await apiCall(state.config, payload);
    state.queue.shift();
    saveQueue();
    state.retryAttempt = 0;
    state.inFlightOpId = null;
    state.processing = false;

    if (res && res.day) {
      applyDayResult(res.day);
    }

    if (state.queue.length > 0) {
      render();
      flushQueue();
    } else {
      setSync('Uložené', 'ok');
      render();
    }
  } catch (err) {
    state.inFlightOpId = null;
    state.processing = false;

    if (err instanceof AuthError) {
      showSetup('Token bol zamietnutý. Zadaj aktuálny token — čakajúce zápisy sa odošlú po prihlásení.', false);
      return;
    }

    if (err instanceof PermanentApiError) {
      state.queue.shift();
      saveQueue();
      showToast('Zápis zamietnutý: ' + err.message);
      render();
      if (state.queue.length > 0) flushQueue();
      return;
    }

    setSync('Čaká na signál (' + state.queue.length + ')', 'saving');
    render();
    scheduleRetry();
  }
}

function handleAddDelta(delta, dateKeyOverride) {
  if (!state.hasSnapshot) return;
  const targetKey = dateKeyOverride || state.activeKey;
  const current = getEffectiveDay(targetKey);

  if (delta < 0 && current.steps <= 0) return;
  if (delta > 0 && current.steps + delta > state.maxSteps) {
    showToast('Prekročený denný strop ' + formatNum(state.maxSteps) + ' krokov.');
    return;
  }

  const prevSteps = current.steps;
  const rawNext = prevSteps + delta;
  const wasClamped = rawNext < 0;
  const nextSteps = Math.max(0, rawNext);

  if (prevSteps < state.goal && nextSteps >= state.goal) {
    vibrate([12, 40, 18]);
  } else {
    vibrate(12);
  }

  const label = delta > 0 ? '+' + formatNum(delta) + ' krokov' : '−' + formatNum(Math.abs(delta)) + ' krokov';
  enqueueOp(
    { action: 'add', dateKey: targetKey, delta: delta },
    { kind: 'add', dateKey: targetKey, prevSteps: prevSteps, delta: delta, wasClamped: wasClamped },
    label
  );
}

function handleSetSteps(value, customMsg) {
  if (!state.hasSnapshot) return;
  const targetKey = state.activeKey;
  const current = getEffectiveDay(targetKey);
  const prevSteps = current.steps;
  if (value === prevSteps) return;

  if (prevSteps < state.goal && value >= state.goal) {
    vibrate([12, 40, 18]);
  } else {
    vibrate(14);
  }

  enqueueOp(
    { action: 'set', dateKey: targetKey, steps: value },
    { kind: 'set', dateKey: targetKey, prevSteps: prevSteps },
    customMsg || ('Nastavené na ' + formatNum(value))
  );
}

function handleUndo() {
  if (!lastUndo) return;
  const u = lastUndo;
  lastUndo = null;
  clearTimeout(toastTimer);
  el.toast.classList.remove('show');
  vibrate(18);

  const idx = state.queue.findIndex(q => q.opId === u.opId);
  if (idx !== -1 && state.inFlightOpId !== u.opId) {
    state.queue.splice(idx, 1);
    saveQueue();
    if (u.kind === 'setDay') loadDayDraft(true);
    render();
    showToast('Vrátené späť');
    return;
  }

  if (u.kind === 'add' && !u.wasClamped) {
    enqueueOp({ action: 'add', dateKey: u.dateKey, delta: -u.delta }, null, 'Vrátené späť');
  } else if (u.kind === 'add' || u.kind === 'set') {
    enqueueOp({ action: 'set', dateKey: u.dateKey, steps: u.prevSteps }, null, 'Vrátené späť');
  } else if (u.kind === 'setDay') {
    enqueueOp({ action: 'setDay', dateKey: u.dateKey, day: u.prevFields }, null, 'Vrátené späť');
    loadDayDraft(true);
  }
}

function handleSaveDay() {
  if (!state.dayDraft || state.dayDirtyKeys.size === 0) return;
  const targetKey = state.activeKey;
  const current = getEffectiveDay(targetKey);
  const patch = {};
  const prevFields = {};

  state.dayDirtyKeys.forEach(k => {
    patch[k] = state.dayDraft[k];
    prevFields[k] = current[k] !== undefined ? current[k] : null;
  });

  state.dayDirtyKeys.clear();
  vibrate(16);

  enqueueOp(
    { action: 'setDay', dateKey: targetKey, day: patch },
    { kind: 'setDay', dateKey: targetKey, prevFields: prevFields },
    'Deň uložený'
  );
}

// Modal helpers
function openModal(mode) {
  state.modalMode = mode;
  el.modalBackdrop.hidden = false;
  el.modalClearBtn.hidden = true;
  el.modalHint.hidden = true;

  if (mode === 'steps') {
    const day = getEffectiveDay(state.activeKey);
    el.modalTitle.textContent = 'Presný počet krokov';
    el.modalInput.inputMode = 'numeric';
    el.modalInput.placeholder = 'Napr. 10450';
    el.modalInput.value = day.steps > 0 ? String(day.steps) : '';
    el.modalHint.textContent = 'Celé číslo od 0 do ' + formatNum(state.maxSteps);
    el.modalHint.hidden = false;
  } else if (mode === 'weight') {
    const w = state.dayDraft.weight !== null ? state.dayDraft.weight : getPreviousValue('weight');
    el.modalTitle.textContent = 'Hmotnosť (kg)';
    el.modalInput.inputMode = 'decimal';
    el.modalInput.placeholder = 'Napr. 103,1';
    el.modalInput.value = w !== null ? Number(w).toFixed(1).replace('.', ',') : '';
    el.modalClearBtn.hidden = (state.dayDraft.weight === null);
  } else if (mode === 'sleep') {
    const s = state.dayDraft.sleepDuration || getPreviousValue('sleepDuration') || '8:00';
    el.modalTitle.textContent = 'Dĺžka spánku (H:MM)';
    el.modalInput.inputMode = 'text';
    el.modalInput.placeholder = 'Napr. 7:45';
    el.modalInput.value = s;
    el.modalHint.textContent = 'Zadaj napr. 7:30 alebo 8:15';
    el.modalHint.hidden = false;
    el.modalClearBtn.hidden = (!state.dayDraft.sleepDuration);
  } else if (mode === 'hr') {
    const h = state.dayDraft.restingHr !== null ? state.dayDraft.restingHr : getPreviousValue('restingHr');
    el.modalTitle.textContent = 'Pokojový tep (bpm)';
    el.modalInput.inputMode = 'numeric';
    el.modalInput.placeholder = 'Napr. 54';
    el.modalInput.value = h !== null ? String(h) : '';
    el.modalHint.textContent = 'Celé číslo od 30 do 160';
    el.modalHint.hidden = false;
    el.modalClearBtn.hidden = (state.dayDraft.restingHr === null);
  }

  setTimeout(() => {
    el.modalInput.focus();
    if (el.modalInput.select) el.modalInput.select();
  }, 40);
}

function closeModal() {
  state.modalMode = null;
  el.modalBackdrop.hidden = true;
  el.modalInput.blur();
}

function handleShortcuts() {
  try {
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    const quickParam = params.get('quick');
    if (!tabParam && !quickParam) return;

    // Okamžite vyčisti URL, aby refresh nezopakoval akciu
    window.history.replaceState({}, document.title, window.location.pathname);

    if (tabParam === 'day') {
      state.activeTab = 'day';
      state.activeKey = state.todayKey;
      loadDayDraft(true);
    }

    if (quickParam === 'add1000' && state.hasSnapshot) {
      state.activeTab = 'steps';
      state.activeKey = state.todayKey;
      handleAddDelta(1000, state.todayKey);
    }
  } catch (_) {}
}

// Event bindings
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
    applyServerSnapshot(data);
    setSync('Uložené', 'ok');
    render();
    showToast('Pripojené');
    if (state.queue.length > 0) flushQueue();
  } catch (err) {
    el.setupError.textContent = err && err.message ? err.message : 'Overenie zlyhalo.';
    el.setupError.hidden = false;
  } finally {
    el.setupSaveBtn.disabled = false;
    el.setupSaveBtn.textContent = 'Uložiť a pripojiť';
  }
});

el.setupCancelBtn.addEventListener('click', () => {
  if (state.config) showApp();
});

el.setupClearBtn.addEventListener('click', () => {
  clearConfig();
  showSetup('', false);
  showToast('Token vymazaný z mobilu');
});

el.settingsBtn.addEventListener('click', () => showSetup('', true));
el.refreshBtn.addEventListener('click', () => {
  vibrate(8);
  loadData(false);
});

el.tabToday.addEventListener('click', () => switchActiveDate(state.todayKey));
el.tabYesterday.addEventListener('click', () => switchActiveDate(state.yesterdayKey));

el.missingBanner.addEventListener('click', () => {
  if (!state.yesterdayKey) return;
  const yDay = getEffectiveDay(state.yesterdayKey);
  const yMiss = getMissingFields(yDay);
  state.activeKey = state.yesterdayKey;
  if (yMiss.length === 1 && yMiss[0] === 'kroky') {
    state.activeTab = 'steps';
  } else {
    state.activeTab = 'day';
    loadDayDraft(true);
  }
  render();
});

el.navSteps.addEventListener('click', () => switchTab('steps'));
el.navDay.addEventListener('click', () => switchTab('day'));

el.stepCountBtn.addEventListener('click', () => {
  if (!state.hasSnapshot) return;
  openModal('steps');
});

el.stepButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const delta = parseInt(btn.dataset.delta, 10);
    handleAddDelta(delta);
  });
});

// Deň controls
document.querySelectorAll('[data-weight-delta]').forEach(btn => {
  btn.addEventListener('click', () => {
    const delta = parseFloat(btn.dataset.weightDelta);
    const base = state.dayDraft.weight !== null ? state.dayDraft.weight : (getPreviousValue('weight') ?? 100);
    const next = Math.max(30, Math.min(250, Math.round((base + delta) * 10) / 10));
    state.dayDraft.weight = next;
    markDirty(['weight']);
    vibrate(8);
    renderDayPanel();
  });
});

el.weightValueBtn.addEventListener('click', () => openModal('weight'));

document.querySelectorAll('[data-sleep-delta]').forEach(btn => {
  btn.addEventListener('click', () => {
    const delta = parseInt(btn.dataset.sleepDelta, 10);
    const baseStr = state.dayDraft.sleepDuration || getPreviousValue('sleepDuration') || '8:00';
    const baseMins = sleepToMinutes(baseStr) ?? 480;
    state.dayDraft.sleepDuration = minutesToSleep(baseMins + delta);
    markDirty(['sleepDuration']);
    vibrate(8);
    renderDayPanel();
  });
});

el.sleepValueBtn.addEventListener('click', () => openModal('sleep'));

el.ratingBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const r = parseInt(btn.dataset.rating, 10);
    state.dayDraft.sleepQuality = (state.dayDraft.sleepQuality === r) ? null : r;
    markDirty(['sleepQuality']);
    vibrate(8);
    renderDayPanel();
  });
});

document.querySelectorAll('[data-hr-delta]').forEach(btn => {
  btn.addEventListener('click', () => {
    const delta = parseInt(btn.dataset.hrDelta, 10);
    const base = state.dayDraft.restingHr !== null ? state.dayDraft.restingHr : (getPreviousValue('restingHr') ?? 55);
    state.dayDraft.restingHr = Math.max(30, Math.min(160, base + delta));
    markDirty(['restingHr']);
    vibrate(8);
    renderDayPanel();
  });
});

el.hrValueBtn.addEventListener('click', () => openModal('hr'));

el.activityBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const act = btn.dataset.activity;
    state.dayDraft.activity = act;
    if (act === 'Silový trening') {
      state.dayDraft.training = true;
      if (!state.dayDraft.workoutLabel) {
        state.dayDraft.workoutLabel = defaultWorkoutForDate(state.activeKey);
      }
    } else if (act === 'Kardio') {
      state.dayDraft.training = true;
      state.dayDraft.workoutLabel = null;
    } else {
      state.dayDraft.training = false;
      state.dayDraft.workoutLabel = null;
    }
    markDirty(['activity', 'training', 'workoutLabel']);
    vibrate(10);
    renderDayPanel();
  });
});

el.workoutBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    state.dayDraft.workoutLabel = btn.dataset.workout;
    state.dayDraft.activity = 'Silový trening';
    state.dayDraft.training = true;
    markDirty(['activity', 'training', 'workoutLabel']);
    vibrate(8);
    renderDayPanel();
  });
});

el.saveDayBtn.addEventListener('click', handleSaveDay);

// Modal events
el.modalCancelBtn.addEventListener('click', closeModal);
el.modalBackdrop.addEventListener('click', e => {
  if (e.target === el.modalBackdrop) closeModal();
});

el.modalClearBtn.addEventListener('click', () => {
  if (state.modalMode === 'weight') {
    state.dayDraft.weight = null;
    markDirty(['weight']);
  } else if (state.modalMode === 'sleep') {
    state.dayDraft.sleepDuration = null;
    markDirty(['sleepDuration']);
  } else if (state.modalMode === 'hr') {
    state.dayDraft.restingHr = null;
    markDirty(['restingHr']);
  }
  closeModal();
  renderDayPanel();
});

el.modalForm.addEventListener('submit', e => {
  e.preventDefault();
  const raw = el.modalInput.value.trim();

  if (state.modalMode === 'steps') {
    if (!/^\d+$/.test(raw)) {
      showToast('Zadaj celé nezáporné číslo.');
      return;
    }
    const val = parseInt(raw, 10);
    if (val > state.maxSteps) {
      showToast('Maximum je ' + formatNum(state.maxSteps) + ' krokov.');
      return;
    }
    closeModal();
    handleSetSteps(val);
    return;
  }

  if (state.modalMode === 'weight') {
    const num = parseFloat(raw.replace(',', '.'));
    if (!isFinite(num) || num < 30 || num > 250) {
      showToast('Zadaj hmotnosť medzi 30 a 250 kg.');
      return;
    }
    state.dayDraft.weight = Math.round(num * 10) / 10;
    markDirty(['weight']);
    closeModal();
    renderDayPanel();
    return;
  }

  if (state.modalMode === 'sleep') {
    const norm = raw.replace('.', ':');
    const mins = sleepToMinutes(norm);
    if (mins === null) {
      showToast('Zadaj čas vo formáte napr. 7:45.');
      return;
    }
    state.dayDraft.sleepDuration = minutesToSleep(mins);
    markDirty(['sleepDuration']);
    closeModal();
    renderDayPanel();
    return;
  }

  if (state.modalMode === 'hr') {
    if (!/^\d+$/.test(raw)) {
      showToast('Zadaj celé číslo.');
      return;
    }
    const hr = parseInt(raw, 10);
    if (hr < 30 || hr > 160) {
      showToast('Tep musí byť medzi 30 a 160 bpm.');
      return;
    }
    state.dayDraft.restingHr = hr;
    markDirty(['restingHr']);
    closeModal();
    renderDayPanel();
  }
});

el.toastUndoBtn.addEventListener('click', handleUndo);

window.addEventListener('online', () => {
  state.retryAttempt = 0;
  if (state.queue.length > 0) {
    flushQueue();
  } else {
    loadData(true);
  }
});

window.addEventListener('offline', () => {
  clearTimeout(state.retryTimer);
  render();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.config && !el.appView.hidden) {
    if (state.queue.length > 0 && navigator.onLine) {
      flushQueue();
    } else if (navigator.onLine && Date.now() - state.lastLoadedAt > AUTO_REFRESH_MS) {
      loadData(true);
    }
  }
});

window.addEventListener('beforeunload', e => {
  if (state.dayDirtyKeys.size > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Init
state.config = loadConfig();
state.queue = loadQueue();

const cached = loadSnapshot();
if (cached) {
  state.goal = cached.goal || 10000;
  state.maxSteps = cached.maxSteps || 100000;
  state.defaults = cached.defaults || state.defaults;
  state.serverDays = cached.days || {};
  state.lastLoadedAt = cached.savedAt || 0;
  state.hasSnapshot = true;
  rebuildDateWindow(cached.todayKey);
}

if (state.config) {
  showApp();
  if (state.hasSnapshot) {
    handleShortcuts();
    loadDayDraft(true);
    render();
  } else {
    rebuildDateWindow(null);
    loadDayDraft(true);
  }
  loadData(state.hasSnapshot);
} else {
  showSetup('', false);
}
