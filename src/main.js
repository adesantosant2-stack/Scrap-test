import '@fontsource-variable/fraunces/wght.css';
import '@fontsource-variable/fraunces/wght-italic.css';
import '@fontsource-variable/dm-sans/wght.css';
import '@fontsource/caveat/600.css';
import './style.css';

const byId = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- Modul pemutar dimuat terpisah dan dirakit di memori ---------- */
let player = null;
const playerPromise = import('./stream.js')
  .then(({ initStreamPlayer }) => {
    player = initStreamPlayer();
    return player;
  })
  .catch(() => null);

function whenPlayer(action) {
  if (player) {
    action(player);
    return;
  }
  playerPromise.then((instance) => {
    if (instance) action(instance);
  });
}

/* ---------- Header, menu seluler, tautan aktif ---------- */
const header = byId('siteHeader');
const menuToggle = byId('menuToggle');
const mobileMenu = byId('mobileMenu');
const navLinks = Array.from(document.querySelectorAll('.primary-nav a'));
const sectionIds = ['tonton', 'cerita', 'pemain', 'balik-layar', 'tanya'];
const sections = sectionIds.map((id) => byId(id)).filter(Boolean);

function closeMenu() {
  if (!menuToggle || !mobileMenu) return;
  menuToggle.setAttribute('aria-expanded', 'false');
  menuToggle.setAttribute('aria-label', 'Buka menu');
  mobileMenu.hidden = true;
}

if (menuToggle && mobileMenu) {
  menuToggle.addEventListener('click', () => {
    const open = menuToggle.getAttribute('aria-expanded') === 'true';
    menuToggle.setAttribute('aria-expanded', String(!open));
    menuToggle.setAttribute('aria-label', open ? 'Buka menu' : 'Tutup menu');
    mobileMenu.hidden = open;
  });

  mobileMenu.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeMenu();
  });

  document.addEventListener('click', (event) => {
    if (mobileMenu.hidden) return;
    if (!header.contains(event.target)) closeMenu();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !mobileMenu.hidden) {
      closeMenu();
      menuToggle.focus();
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 940) closeMenu();
  });
}

let scrollTicking = false;

function onScroll() {
  scrollTicking = false;
  const y = window.scrollY || 0;
  header?.classList.toggle('is-scrolled', y > 12);
  let currentId = sections[0]?.id || '';
  for (const section of sections) {
    if (section.getBoundingClientRect().top <= 160) currentId = section.id;
  }
  for (const link of navLinks) {
    link.classList.toggle('is-current', link.getAttribute('href') === `#${currentId}`);
  }
}

window.addEventListener('scroll', () => {
  if (scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(onScroll);
}, { passive: true });
onScroll();

/* ---------- Animasi masuk saat digulir ---------- */
const revealElements = Array.from(document.querySelectorAll('.reveal'));
if ('IntersectionObserver' in window && !reduceMotion) {
  const revealObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-visible');
      revealObserver.unobserve(entry.target);
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -7% 0px' });
  for (const element of revealElements) revealObserver.observe(element);
} else {
  for (const element of revealElements) element.classList.add('is-visible');
}

/* ---------- Pemicu pemutaran ---------- */
const playerElement = byId('player');

function bringPlayerIntoView() {
  if (!playerElement) return;
  const rect = playerElement.getBoundingClientRect();
  if (rect.top < 76 || rect.bottom > window.innerHeight - 12) {
    playerElement.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }
}

byId('heroPlay')?.addEventListener('click', () => {
  bringPlayerIntoView();
  whenPlayer((instance) => instance.play());
});

for (const trigger of document.querySelectorAll('.js-play')) {
  trigger.addEventListener('click', () => {
    const time = Number(trigger.dataset.time) || 0;
    bringPlayerIntoView();
    whenPlayer((instance) => instance.playAt(time));
  });
}

document.querySelector('.header-cta')?.addEventListener('click', (event) => {
  event.preventDefault();
  closeMenu();
  bringPlayerIntoView();
  whenPlayer((instance) => instance.play());
});

/* ---------- Monitor aliran ---------- */
const monitor = document.querySelector('.monitor');
const monStatus = byId('monStatus');
const monPhase = byId('monPhase');
const monPart = byId('monPart');
const monToken = byId('monToken');
const monBar = byId('monBar');

const PHASE_COPY = {
  idle: ['STANDBY', 'menunggu film diputar'],
  challenge: ['MENYUSUN TEKA-TEKI', 'proof-of-work SHA-256'],
  session: ['MEMVERIFIKASI', 'membuka sesi dan metadata'],
  init: ['MEMBUKA KEPALA', 'segmen init · AES-GCM'],
  segment: ['MENGUNDUH POTONGAN', 'potongan terenkripsi'],
  ready: ['SIAP DIPUTAR', 'pemutar menunggu perintah'],
  playing: ['MEMUTAR', 'segmen digabung di memori'],
  paused: ['DIJEDA', 'pemutar berhenti sementara'],
  ended: ['SELESAI', 'semua potongan sudah diputar'],
  error: ['GANGGUAN', 'aliran terhenti'],
};

const monitorState = {
  phase: 'idle',
  part: null,
  total: null,
  tokenExp: 0,
  tokenTtl: 12000,
  error: null,
  bar: 0,
};

function pad2(value) {
  return String(value).padStart(2, '0');
}

function refreshTokenLabels() {
  const seconds = Math.max(10, Math.min(15, Math.round(monitorState.tokenTtl / 1000)));
  for (const label of document.querySelectorAll('[data-ttl]')) {
    if (label.textContent !== String(seconds)) label.textContent = String(seconds);
  }
}

function updateMonitor() {
  const [status, detail] = PHASE_COPY[monitorState.phase] || PHASE_COPY.idle;
  if (monStatus) monStatus.textContent = status;
  if (monPhase) {
    if (monitorState.phase === 'segment' && monitorState.part && monitorState.total) {
      monPhase.textContent = `potongan ${monitorState.part} dari ${monitorState.total} · terenkripsi`;
    } else if (monitorState.phase === 'error' && monitorState.error) {
      monPhase.textContent = monitorState.error;
    } else {
      monPhase.textContent = detail;
    }
  }
  if (monPart) {
    monPart.textContent = monitorState.part && monitorState.total
      ? `${pad2(monitorState.part)} / ${pad2(monitorState.total)}`
      : '— / —';
  }
  if (monitor) {
    const active = ['challenge', 'session', 'init', 'segment', 'ready', 'playing'].includes(monitorState.phase);
    monitor.classList.toggle('is-active', active);
  }
  if (monBar) monBar.style.width = `${Math.max(0, Math.min(100, monitorState.bar))}%`;
  refreshTokenLabels();
  updateTokenText();
}

function updateTokenText() {
  if (!monToken) return;
  if (!monitorState.tokenExp) {
    monToken.textContent = 'belum terbit';
    return;
  }
  const remaining = monitorState.tokenExp - Date.now();
  if (remaining <= 0) {
    monToken.textContent = 'kedaluwarsa';
  } else {
    monToken.textContent = `aktif · ${Math.max(1, Math.ceil(remaining / 1000))} dtk`;
  }
}

document.addEventListener('ayun:stream', (event) => {
  const data = event.detail || {};
  const phase = typeof data.phase === 'string' ? data.phase : 'idle';
  monitorState.phase = phase;
  monitorState.error = data.error || null;
  if (data.tokenTtl) monitorState.tokenTtl = Number(data.tokenTtl) || 12000;
  if (data.tokenExp) monitorState.tokenExp = Number(data.tokenExp) || 0;
  if (data.part !== null && data.part !== undefined) monitorState.part = Number(data.part);
  if (data.total) monitorState.total = Number(data.total);

  if (phase === 'idle') {
    monitorState.bar = 0;
    monitorState.part = null;
  } else if (phase === 'challenge') {
    monitorState.bar = 8;
  } else if (phase === 'session') {
    monitorState.bar = 18;
  } else if (phase === 'init') {
    monitorState.bar = 28;
  } else if (phase === 'segment' && monitorState.part && monitorState.total) {
    monitorState.bar = 30 + (monitorState.part / monitorState.total) * 66;
  } else if (phase === 'ended') {
    monitorState.bar = 100;
  }
  updateMonitor();
});

window.setInterval(updateTokenText, 200);
updateMonitor();

/* ---------- Tahun di footer ---------- */
const year = byId('year');
if (year) year.textContent = String(new Date().getFullYear());
