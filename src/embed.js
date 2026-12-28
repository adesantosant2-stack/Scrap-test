/**
 * Skrip halaman pemutar iframe (/embed).
 *
 * Lapisan pertama: deteksi konteks bingkai. Bila halaman dibuka mandiri
 * (window.self === window.top), pemutar tidak dirakit sama sekali.
 * Lapisan kedua: ID embed dari server dipakai untuk seluruh alur gateway.
 */
import { initStreamPlayer } from './stream.js';

const config = window.__AYUN_EMBED__ && typeof window.__AYUN_EMBED__ === 'object'
  ? window.__AYUN_EMBED__
  : {};

const isStandalone = () => {
  try {
    return window.self === window.top;
  } catch {
    return true;
  }
};

function showStandaloneNotice() {
  document.documentElement.classList.add('is-standalone');
  const box = document.getElementById('standaloneBox');
  if (box) box.hidden = false;
}

function showBlockMessage(message) {
  const root = document.documentElement;
  if (root) root.classList.add('is-standalone');
  const box = document.getElementById('standaloneBox');
  if (!box) return;
  const title = box.querySelector('h1');
  const text = box.querySelector('p');
  if (title) title.textContent = 'Pemutar tidak dapat dibuka.';
  if (text) text.textContent = message;
  box.hidden = false;
}

if (isStandalone()) {
  // Halaman sudah mencoba mengalihkan lewat skrip di <head>; bila masih tampil, tunjukkan pemberitahuan.
  showStandaloneNotice();
} else if (typeof config.id !== 'string' || !config.id) {
  showBlockMessage('ID pemutar tidak ditemukan. Buka film lewat halaman yang menanamnya.');
} else {
  const instance = initStreamPlayer({ embedId: config.id });
  if (!instance) {
    showBlockMessage('Pemutar gagal dirakit di browser ini.');
  }
}
