'use strict';

const STORAGE_KEY = 'flightPrepTimer.v1';
const MILESTONES = [
  { id: 'presentation', name: 'Présentation', offset: 105 },
  { id: 'pnc', name: 'Fin briefing PNC', offset: 82 },
  { id: 'shuttle', name: 'Départ navette', offset: 75 },
  { id: 'aircraft', name: 'Arrivée avion', offset: 65 },
  { id: 'boarding', name: 'Top embarquement', offset: 50 },
  { id: 'preliminaryEcd', name: 'ECD Préliminaire', offset: 50 },
  { id: 'kusa', name: 'Logon KUSA', offset: 35 },
  { id: 'departureBrief', name: 'Briefing départ', offset: 20 },
  { id: 'departureClearance', name: 'Departure Clearance', offset: 15 },
  { id: 'apu', name: 'APU', offset: 15 },
  { id: 'finalEcd', name: 'ECD Final', offset: 6 },
  { id: 'door', name: 'Fermeture porte', offset: 3 },
];

const $ = (id) => document.getElementById(id);
const outInput = $('blockOut');
let state = loadState();
let wakeLock = null;
let toastTimer = null;
let tickTimer = null;

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      blockOut: saved.blockOut ?? '14:30',
      hidden: Array.isArray(saved.hidden) ? saved.hidden : [],
      customMilestones: Array.isArray(saved.customMilestones)
        ? saved.customMilestones.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && Number.isSafeInteger(item.offset) && item.offset > 0)
        : [],
      flightKey: saved.flightKey || '',
      flightOutAt: Number.isFinite(saved.flightOutAt) ? saved.flightOutAt : null,
      flightOutValue: saved.flightOutValue || '',
      wakeWanted: Boolean(saved.wakeWanted),
    };
  } catch { return { blockOut: '14:30', hidden: [], customMilestones: [], flightKey: '', flightOutAt: null, flightOutValue: '', wakeWanted: false }; }
}

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* storage may be unavailable */ }
}

function parseTime(value) {
  if (!/^\d{2}:\d{2}$/.test(value || '')) return null;
  const [h, m] = value.split(':').map(Number);
  return h < 24 && m < 60 ? h * 60 + m : null;
}

function utcParts(now = new Date()) {
  return { year: now.getUTCFullYear(), month: now.getUTCMonth(), day: now.getUTCDate(), minutes: now.getUTCHours() * 60 + now.getUTCMinutes() };
}

function utcMidnight(now = new Date()) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

// A Block Out entered at or before the current UTC clock time is interpreted as tomorrow.
function getBlockOutTimestamp(now = new Date()) {
  const outMins = parseTime(state.blockOut);
  if (outMins === null) return null;
  const todayStart = utcMidnight(now);
  let out;
  if (Number.isFinite(state.flightOutAt) && state.flightOutValue === state.blockOut) {
    out = state.flightOutAt;
  } else {
    out = todayStart + outMins * 60000;
    if (out <= now.getTime()) out += 86400000;
    state.flightOutAt = out;
    state.flightOutValue = state.blockOut;
    saveState();
  }
  return out;
}

function formatDuration(ms, signed = false) {
  const total = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const hoursMinutes = `${signed && ms < 0 ? '+' : ''}${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
  return Math.abs(ms) < 60000 ? `${hoursMinutes}:${String(s).padStart(2,'0')}` : hoursMinutes;
}

function formatUtcTime(timestamp) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp));
}

function flightIdentity(blockOutTimestamp) { return `${blockOutTimestamp}`; }

function syncInputs() {
  if (outInput.value !== state.blockOut) outInput.value = state.blockOut;
}

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1900);
}

function updateClock(now) {
  $('utcDate').textContent = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
  }).format(now).toUpperCase();
  $('utcHoursMinutes').textContent = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(now);
  $('utcSeconds').textContent = `:${String(now.getUTCSeconds()).padStart(2, '0')}`;
}

function render(now = new Date()) {
  updateClock(now);
  $('blockOutDisplay').textContent = state.blockOut || '--:--';
  const blockOutTimestamp = getBlockOutTimestamp(now);
  $('addMilestoneBtn').disabled = blockOutTimestamp === null;
  if (blockOutTimestamp === null) {
    $('mainCountdown').textContent = '--:--';
    $('mainCountdown').classList.remove('past');
    $('events').innerHTML = '<div class="empty">Renseigne l’heure du Block Out.</div>';
    $('restoreBtn').classList.remove('visible');
    $('restoreBtn').disabled = true;
    return;
  }

  const key = flightIdentity(blockOutTimestamp);
  if (state.flightKey !== key) {
    state.flightKey = key;
    state.hidden = [];
    saveState();
  }

  $('mainCountdown').textContent = `${blockOutTimestamp > now.getTime() ? '-' : '+'}${formatDuration(blockOutTimestamp - now.getTime())}`;
  $('mainCountdown').classList.toggle('past', blockOutTimestamp <= now.getTime());

  const hiddenSet = new Set(state.hidden);
  const visible = [];
  let hasRestorable = false;
  const milestones = [...MILESTONES, ...state.customMilestones]
    .sort((a, b) => b.offset - a.offset);
  for (const item of milestones) {
    const at = blockOutTimestamp - item.offset * 60000;
    const delta = at - now.getTime();
    const overdue = delta <= 0;
    if (hiddenSet.has(item.id)) {
      hasRestorable = true;
      continue;
    }
    visible.push({ ...item, at, delta, overdue });
  }

  $('restoreBtn').classList.toggle('visible', hasRestorable);
  $('restoreBtn').disabled = !hasRestorable;
  const container = $('events');
  container.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Toutes les échéances sont masquées.';
    container.appendChild(empty);
    return;
  }

  for (const item of visible) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `event${item.overdue ? ' overdue' : ''}`;
    row.dataset.id = item.id;
    row.setAttribute('aria-label', `Masquer ${item.name}, ${formatUtcTime(item.at)} UTC`);

    const info = document.createElement('div');
    info.className = 'event-info';
    const name = document.createElement('div');
    name.className = 'event-name';
    name.textContent = item.name;
    const time = document.createElement('div');
    time.className = 'event-time';
    time.textContent = `${formatUtcTime(item.at)} UTC`;
    info.append(name, time);

    const count = document.createElement('div');
    count.className = 'event-count';
    count.textContent = item.overdue ? `+${formatDuration(item.delta)}` : `-${formatDuration(item.delta)}`;
    row.append(info, count);
    let pointerStart = null;
    let suppressPointerClick = false;
    row.addEventListener('pointerdown', (event) => {
      pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
      suppressPointerClick = false;
    });
    row.addEventListener('pointermove', (event) => {
      if (!pointerStart || event.pointerId !== pointerStart.id) return;
      if (Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 10) {
        suppressPointerClick = true;
      }
    });
    row.addEventListener('pointerup', (event) => {
      if (pointerStart?.id === event.pointerId) pointerStart = null;
    });
    row.addEventListener('pointercancel', (event) => {
      if (pointerStart?.id !== event.pointerId) return;
      pointerStart = null;
      suppressPointerClick = true;
    });
    row.addEventListener('click', (event) => {
      if (suppressPointerClick) {
        event.preventDefault();
        suppressPointerClick = false;
        return;
      }
      hideMilestone(item.id);
    });
    container.appendChild(row);
  }
}

function hideMilestone(id) {
  if (!state.hidden.includes(id)) state.hidden.push(id);
  saveState();
  render();
  showToast('Échéance masquée');
}

function updateFlightInputs() {
  const newOut = outInput.value;
  if (newOut !== '' && parseTime(newOut) === null) return;
  state.blockOut = newOut;
  state.hidden = [];
  state.flightKey = '';
  state.flightOutAt = null;
  state.flightOutValue = '';
  saveState();
  render();
}

outInput.addEventListener('change', updateFlightInputs);
outInput.addEventListener('input', updateFlightInputs);
outInput.addEventListener('click', () => {
  if (typeof outInput.showPicker === 'function') outInput.showPicker();
});

$('restoreBtn').addEventListener('click', () => {
  if (getBlockOutTimestamp() === null) return;
  state.hidden = [];
  saveState();
  render();
  showToast('Échéances restaurées');
});

$('resetBtn').addEventListener('click', () => {
  const confirmed = window.confirm('Effacer l’horaire et les jalons personnalisés pour préparer un nouveau vol ?');
  if (!confirmed) return;
  state.blockOut = ''; state.hidden = []; state.customMilestones = []; state.flightKey = '';
  state.flightOutAt = null; state.flightOutValue = '';
  syncInputs(); saveState(); render(); showToast('Nouveau vol prêt à configurer');
});

const milestoneDialog = $('milestoneDialog');

function closeMilestoneDialog() {
  if (typeof milestoneDialog.close === 'function' && milestoneDialog.open) milestoneDialog.close();
  else milestoneDialog.removeAttribute('open');
}

$('addMilestoneBtn').addEventListener('click', () => {
  if (parseTime(state.blockOut) === null) return;
  $('milestoneForm').reset();
  if (typeof milestoneDialog.showModal === 'function') milestoneDialog.showModal();
  else milestoneDialog.setAttribute('open', '');
  $('milestoneName').focus();
});

$('cancelMilestoneBtn').addEventListener('click', closeMilestoneDialog);

$('milestoneForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('milestoneName').value.trim();
  const offset = Number($('milestoneOffset').value);
  if (!name || !Number.isSafeInteger(offset) || offset < 1 || parseTime(state.blockOut) === null) return;

  state.customMilestones.push({
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
    name,
    offset,
  });
  saveState();
  closeMilestoneDialog();
  render();
  showToast('Jalon ajouté');
});

async function setWakeLock(enabled) {
  if (enabled) {
    if (!('wakeLock' in navigator)) {
      showToast('Maintien écran non disponible dans ce navigateur');
      state.wakeWanted = false; saveState(); updateWakeButton(); return;
    }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; updateWakeButton(); });
      state.wakeWanted = true; saveState(); updateWakeButton();
      showToast('Écran maintenu allumé');
    } catch {
      state.wakeWanted = false; saveState(); updateWakeButton();
      showToast('Impossible de maintenir l’écran allumé');
    }
  } else {
    if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
    state.wakeWanted = false; saveState(); updateWakeButton();
    showToast('Maintien de l’écran désactivé');
  }
}

function updateWakeButton() {
  const active = Boolean(wakeLock && !wakeLock.released);
  $('wakeBtn').classList.toggle('active', active);
  $('wakeBtn').setAttribute('aria-pressed', String(active));
}

$('wakeBtn').addEventListener('click', () => setWakeLock(!(wakeLock && !wakeLock.released)));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.wakeWanted && !wakeLock) setWakeLock(true);
  if (document.visibilityState === 'visible') render();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

syncInputs();
render();
tickTimer = setInterval(() => render(), 250);
