/**
 * Halaman pemutar yang hanya boleh berjalan di dalam iframe.
 *
 * - URL wajib membawa parameter `?id=` berisi token embed tersegel (berbatas waktu,
 *   terikat ke origin induk).
 * - Respons membawa CSP `frame-ancestors` yang hanya mengizinkan origin induk dari
 *   token, sehingga halaman tidak bisa di-hotlink dari domain lain.
 * - Skrip di halaman memeriksa `window.self !== window.top`; bila dibuka mandiri,
 *   pemutar tidak dirakit dan halaman dialihkan.
 */
import { verifyEmbedToken, embedParentAllowed } from './gateway.js';

const PUBLIC_ORIGIN = String(process.env.AYUN_PUBLIC_ORIGIN || '').trim();
const DEFAULT_REDIRECT = PUBLIC_ORIGIN || '/';

const htmlHeaders = (frameAncestors) => ({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store, no-cache, must-revalidate, private',
  pragma: 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  vary: 'Origin',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; '),
});

function normalizeHeaders(input) {
  const headers = {};
  for (const [key, value] of Object.entries(input || {})) {
    headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  }
  return headers;
}

function readId(request) {
  if (request.query && typeof request.query.id === 'string') return request.query.id;
  try {
    const url = new URL(String(request.url || ''), 'https://embed.local');
    return url.searchParams.get('id') || '';
  } catch {
    return '';
  }
}

function safeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function errorPage(title, message) {
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title} — Ayun</title>
<style>
  *{box-sizing:border-box}
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:#12150f;color:#f4eddf;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px;text-align:center}
  .box{max-width:320px}
  .mark{font:600 13px/1 system-ui,sans-serif;letter-spacing:.22em;color:#e7b75c;margin:0 0 18px}
  h1{font:600 24px/1.2 Georgia,"Times New Roman",serif;margin:0 0 10px}
  p{margin:0;color:#c9c2b2;font-size:14px}
</style>
</head>
<body>
  <div class="box">
    <p class="mark">AYUN ORIGINAL</p>
    <h1>${title}</h1>
    <p>${message}</p>
  </div>
</body>
</html>`;
}

function playerPage({ id, origin, scriptSrc }) {
  const config = safeJson({ id, a: origin });
  const redirect = safeJson(DEFAULT_REDIRECT);
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Mas Otot — Pemutar Ayun</title>
<script>
(function () {
  if (window.self === window.top) {
    document.documentElement.classList.add('is-standalone');
    var target = ${redirect};
    if (target) {
      try { window.location.replace(target); } catch (error) {}
    }
  }
})();
</script>
<style>
  *{box-sizing:border-box}
  html,body{height:100%;margin:0;background:#0d100b;color:#f4eddf}
  body{font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden}
  [hidden]{display:none !important}
  .ewrap{position:relative;height:100%;width:100%;display:flex;align-items:center;justify-content:center;background:#0d100b}
  .player{position:relative;width:100%;height:100%;max-width:100%;max-height:100%;overflow:hidden;background:#1c2117;outline:none;-webkit-tap-highlight-color:transparent;cursor:pointer}
  .player:focus-visible{box-shadow:inset 0 0 0 2px #e7b75c}
  .poster,.video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
  .video{background:#000}
  .shade{position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,rgba(10,12,8,.55),rgba(10,12,8,0) 24%,rgba(10,12,8,0) 62%,rgba(10,12,8,.78))}
  .top{position:absolute;top:0;left:0;right:0;display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 14px;pointer-events:none}
  .brand{font-size:10px;font-weight:700;letter-spacing:.2em;color:#f4eddf;text-shadow:0 1px 4px rgba(0,0,0,.5)}
  .babak{font-size:10px;font-weight:600;letter-spacing:.04em;color:#12150f;background:#e7b75c;border-radius:999px;padding:4px 9px;white-space:nowrap;opacity:0;transition:opacity .25s ease}
  .player.is-active .babak{opacity:1}
  .cover{position:absolute;inset:0;z-index:3;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;padding:26px 20px 34px;text-align:center;background:linear-gradient(180deg,rgba(12,15,9,.18) 0%,rgba(12,15,9,.08) 42%,rgba(12,15,9,.82) 100%);transition:opacity .25s ease,visibility .25s ease}
  .cover[aria-hidden="true"]{opacity:0;visibility:hidden;pointer-events:none}
  .cover-kicker{margin:0;font-size:10px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:#e7b75c}
  .cover-title{margin:0;font:600 clamp(34px,9vw,58px)/.98 Georgia,"Times New Roman",serif;letter-spacing:-.01em;text-shadow:0 2px 18px rgba(0,0,0,.45)}
  .cover-title em{font-style:italic;color:#f0c878}
  .cover-sub{margin:4px 0 10px;max-width:250px;font-size:12px;line-height:1.45;color:#e4ddcd;text-shadow:0 1px 6px rgba(0,0,0,.5)}
  .bigplay{display:grid;place-items:center;width:62px;height:62px;border:0;border-radius:50%;background:#e7b75c;color:#12150f;cursor:pointer;box-shadow:0 12px 28px rgba(0,0,0,.4);transition:transform .18s ease,background .18s ease}
  .bigplay:hover{transform:scale(1.06);background:#f3cd82}
  .bigplay:focus-visible{outline:2px solid #f4eddf;outline-offset:3px}
  .bigplay:disabled{opacity:.55;cursor:progress}
  .cover.is-loading .bigplay svg{display:none}
  .bigplay svg{width:26px;height:26px;margin-left:3px}
  .loading{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:rgba(12,15,9,.7);padding:20px;text-align:center}
  .loading p{margin:0;font-size:12px;letter-spacing:.02em;color:#f4eddf}
  .spin{width:26px;height:26px;border-radius:50%;border:2px solid rgba(244,237,223,.25);border-top-color:#e7b75c;animation:spin .8s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  .buffering{position:absolute;inset:0;z-index:4;display:grid;place-items:center;pointer-events:none}
  .buffering .spin{width:34px;height:34px;border-width:3px}
  .errbox,.endbox{position:absolute;inset:0;z-index:6;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px;text-align:center;background:rgba(12,15,9,.84)}
  .errbox p,.endbox p{margin:0}
  .err-kicker,.end-kicker{font-size:10px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:#e7b75c}
  .err-text{font-size:13px;max-width:250px;color:#e9e2d2}
  .end-title{font:600 24px/1.15 Georgia,"Times New Roman",serif}
  .mini-btn{margin-top:8px;border:0;border-radius:999px;background:#e7b75c;color:#12150f;font:700 12px/1 system-ui,sans-serif;padding:11px 18px;cursor:pointer}
  .mini-btn:hover{background:#f3cd82}
  .mini-btn:focus-visible{outline:2px solid #f4eddf;outline-offset:3px}
  .chrome{position:absolute;left:0;right:0;bottom:0;z-index:4;display:flex;align-items:center;gap:8px;padding:10px 12px 12px;background:linear-gradient(180deg,rgba(10,12,8,0),rgba(10,12,8,.82) 55%);opacity:0;pointer-events:none;transition:opacity .25s ease}
  .player.is-active .chrome{opacity:1;pointer-events:auto}
  .player.is-active.is-idle .chrome{opacity:0;pointer-events:none}
  .player.is-error .chrome,.player.is-ended .chrome{opacity:0;pointer-events:none}
  .cbtn{flex:none;display:grid;place-items:center;width:32px;height:32px;border:0;border-radius:50%;background:transparent;color:#f4eddf;cursor:pointer;padding:0}
  .cbtn:hover{background:rgba(244,237,223,.14)}
  .cbtn:focus-visible{outline:2px solid #e7b75c;outline-offset:1px}
  .cbtn svg{width:20px;height:20px}
  .icon-pause,.icon-volume-off{display:none}
  .player.is-playing .icon-play{display:none}
  .player.is-playing .icon-pause{display:block}
  .player.is-muted .icon-volume-on{display:none}
  .player.is-muted .icon-volume-off{display:block}
  .time{flex:none;font-size:11px;font-variant-numeric:tabular-nums;color:#f4eddf;white-space:nowrap}
  .time-sep{margin:0 3px;opacity:.55}
  .tlwrap{position:relative;flex:1;min-width:40px;display:flex;align-items:center}
  .tl{-webkit-appearance:none;appearance:none;width:100%;height:4px;border-radius:99px;margin:0;cursor:pointer;background:linear-gradient(90deg,#e7b75c 0 var(--played,0%),rgba(244,237,223,.5) var(--played,0%) var(--buffered,0%),rgba(244,237,223,.22) var(--buffered,0%) 100%)}
  .tl::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;border-radius:50%;background:#f4eddf;border:0;box-shadow:0 1px 4px rgba(0,0,0,.5)}
  .tl::-moz-range-thumb{width:12px;height:12px;border:0;border-radius:50%;background:#f4eddf}
  .tl:focus-visible{outline:2px solid #e7b75c;outline-offset:4px}
  .marks{position:absolute;left:0;right:0;top:50%;height:8px;transform:translateY(-50%);pointer-events:none}
  .marks i{position:absolute;top:0;width:2px;height:8px;border-radius:2px;background:rgba(18,21,15,.7);transform:translateX(-1px)}
  .vol{flex:none;width:52px;height:4px;-webkit-appearance:none;appearance:none;border-radius:99px;background:rgba(244,237,223,.3);cursor:pointer;margin:0}
  .vol::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;border-radius:50%;background:#f4eddf}
  .vol::-moz-range-thumb{width:10px;height:10px;border:0;border-radius:50%;background:#f4eddf}
  .standalone{display:none;position:absolute;inset:0;z-index:9;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;background:#12150f}
  html.is-standalone .player{display:none}
  html.is-standalone .standalone{display:flex}
  .standalone .mark{font-size:11px;font-weight:700;letter-spacing:.22em;color:#e7b75c}
  .standalone h1{margin:0;font:600 24px/1.2 Georgia,"Times New Roman",serif}
  .standalone p{margin:0;max-width:260px;font-size:13px;color:#c9c2b2}
  .standalone a{color:#f3cd82}
  @media (max-width:380px){
    .vol{display:none}
    .top{padding:10px 12px}
  }
</style>
</head>
<body>
  <div class="ewrap" id="embedRoot">
    <div class="player" id="player" data-phase="idle" role="region" aria-label="Pemutar film Mas Otot" tabindex="0">
      <img class="poster" id="playerPoster" src="/images/poster.jpg" alt="Bayi berbaring di ayunan, menatap mainan berotot yang menggantung di atasnya." width="720" height="1280" />
      <video id="film" class="video" playsinline preload="none" aria-label="Film pendek Mas Otot"></video>
      <div class="shade" aria-hidden="true"></div>

      <div class="top">
        <span class="brand">AYUN ORIGINAL</span>
        <span class="babak" id="chapterBadge">Babak 1 · Si Kecil</span>
      </div>

      <div class="cover" id="cover">
        <p class="cover-kicker">Film pendek · 19 detik</p>
        <p class="cover-title">Mas <em>Otot</em></p>
        <p class="cover-sub" id="coverText">Tekan untuk memutar. Video dibuka per potongan dengan token pendek.</p>
        <button class="bigplay" id="playMain" type="button" aria-label="Putar film Mas Otot">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L10 4.64a1 1 0 0 0-1.5.86Z" fill="currentColor" /></svg>
        </button>
      </div>

      <div class="loading" id="loading" hidden>
        <span class="spin" aria-hidden="true"></span>
        <p id="loadingText" role="status" aria-live="polite">Menyiapkan sesi aman…</p>
      </div>

      <div class="buffering" id="bufferSpin" hidden>
        <span class="spin" aria-hidden="true"></span>
      </div>

      <div class="errbox" id="errorBox" hidden>
        <p class="err-kicker">Gangguan sinyal</p>
        <p class="err-text" id="errorText"></p>
        <button class="mini-btn" id="retryBtn" type="button">Coba lagi</button>
      </div>

      <div class="endbox" id="endBox" hidden>
        <p class="end-kicker">Selesai</p>
        <p class="end-title">Satu bayi.<br />Satu penjaga.</p>
        <button class="mini-btn" id="replayBtn" type="button">Putar lagi</button>
      </div>

      <div class="chrome" id="playerChrome">
        <button class="cbtn" id="playToggle" type="button" aria-label="Putar">
          <svg class="icon-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" fill="currentColor" /></svg>
          <svg class="icon-pause" viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" /><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" /></svg>
        </button>
        <span class="time"><span id="timeNow">0:00</span><span class="time-sep">/</span><span id="timeTotal">0:20</span></span>
        <div class="tlwrap">
          <div class="marks" id="timelineMarks" aria-hidden="true"></div>
          <input class="tl" id="timeline" type="range" min="0" max="1000" step="1" value="0" aria-label="Posisi pemutaran film" />
        </div>
        <button class="cbtn" id="muteBtn" type="button" aria-label="Bisukan suara" aria-pressed="false">
          <svg class="icon-volume-on" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.4l4.6 3.7V5.8L7.4 9.5H4Z" fill="currentColor" /><path d="M15.5 9a4.4 4.4 0 0 1 0 6m2.5-8.5a7.7 7.7 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
          <svg class="icon-volume-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.4l4.6 3.7V5.8L7.4 9.5H4Z" fill="currentColor" /><path d="m16 9.5 5 5m0-5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
        </button>
        <input class="vol" id="volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume suara" />
        <button class="cbtn" id="fullscreenBtn" type="button" aria-label="Layar penuh">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
    </div>

    <div class="standalone" id="standaloneBox" role="alert">
      <span class="mark">AYUN ORIGINAL</span>
      <h1>Pemutar ini hanya berjalan di dalam iframe.</h1>
      <p>Buka film lewat halaman resmi yang menanamnya, atau kunjungi <a href="/" target="_top" rel="noopener">halaman utama</a>.</p>
    </div>
  </div>

  <script>window.__AYUN_EMBED__ = ${config};</script>
  <script type="module" src="${scriptSrc}"></script>
</body>
</html>`;
}

/**
 * Titik masuk halaman /embed untuk Vercel Function dan middleware Vite.
 * @param {{method?: string, headers?: Record<string, unknown>, url?: string, query?: Record<string, unknown>}} request
 * @param {{scriptSrc?: string}} [options]
 */
export function handleEmbed(request = {}, options = {}) {
  const method = String(request.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return {
      status: 405,
      headers: { ...htmlHeaders("'none'"), allow: 'GET' },
      body: errorPage('Metode tidak diizinkan', 'Halaman pemutar hanya bisa diminta dengan GET.'),
    };
  }

  const headers = normalizeHeaders(request.headers);
  const scriptSrc = options.scriptSrc || '/embed-player.js';

  const fallbackParents = [];
  for (const part of String(process.env.AYUN_ALLOWED_PARENTS || '').split(',')) {
    const value = part.trim();
    if (!value) continue;
    try {
      const origin = new URL(value.includes('://') ? value : `https://${value}`).origin;
      if (origin.startsWith('http')) fallbackParents.push(origin);
    } catch {
      // Abaikan entri tidak valid.
    }
  }
  const errorCsp = ["'self'", ...fallbackParents].join(' ');

  const id = readId(request);
  if (!id) {
    return {
      status: 403,
      headers: htmlHeaders(errorCsp),
      body: errorPage('Tautan tidak lengkap', 'Parameter ID pemutar tidak ada. Buka film lewat halaman yang menanamnya.'),
    };
  }

  const embed = verifyEmbedToken(id);
  if (!embed.ok) {
    return {
      status: 403,
      headers: htmlHeaders(errorCsp),
      body: errorPage('Tautan kedaluwarsa', 'ID pemutar tidak sah atau sudah lewat masa berlakunya. Muat ulang halaman induk.'),
    };
  }
  if (!embedParentAllowed(headers, embed.origin)) {
    return {
      status: 403,
      headers: htmlHeaders(errorCsp),
      body: errorPage('Domain tidak diizinkan', 'Situs ini tidak terdaftar sebagai induk yang boleh menanam pemutar.'),
    };
  }

  return {
    status: 200,
    headers: htmlHeaders(`'self' ${embed.origin}`),
    body: playerPage({ id, origin: embed.origin, scriptSrc }),
  };
}
