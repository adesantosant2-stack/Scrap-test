/**
 * Pemutar film Ayun.
 * Tidak pernah meminta berkas video utuh. Setiap bagian dibuka lewat
 * sewa tiket berumur pendek, diunduh sebagai ciphertext, didekripsi
 * AES-256-GCM di memori, lalu ditempel ke MediaSource Extensions.
 */
const GATEWAY = '/api/gateway';
const encoder = new TextEncoder();

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const formatTime = (seconds) => {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const whole = Math.floor(safe);
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
};

const fromBase64Url = (value) => {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
};

const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

const sha256Hex = async (text) => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return toHex(new Uint8Array(digest));
};

const throwIfAborted = (signal) => {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
};

const friendlyError = (error) => {
  if (error?.friendly && error.message) return error.message;
  if (error?.code === 'E_EMB') return 'ID pemutar tidak sah atau sudah kedaluwarsa. Muat ulang halaman induk.';
  if (error?.code === 'E_REF') return 'Permintaan ditolak: halaman induk atau Referer tidak diizinkan.';
  if (error?.code === 'E_RATE' || error?.status === 429) return 'Terlalu banyak permintaan. Tunggu sebentar, lalu coba lagi.';
  if (error?.status === 401 || error?.status === 403) return 'Izin streaming ditolak atau sudah kedaluwarsa. Coba lagi.';
  if (error?.name === 'TypeError') return 'Koneksi ke server terputus. Periksa jaringan, lalu coba lagi.';
  return 'Film belum bisa dimuat. Coba lagi sebentar lagi.';
};

function fail(message) {
  const error = new Error(message);
  error.friendly = true;
  return error;
}

async function computeFingerprint() {
  const parts = [
    navigator.userAgent || '',
    navigator.language || '',
    (navigator.languages || []).slice(0, 3).join(','),
    Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    `${window.screen?.width || 0}x${window.screen?.height || 0}x${window.screen?.colorDepth || 0}`,
    String(navigator.hardwareConcurrency || ''),
    navigator.platform || '',
    String(new Date().getTimezoneOffset()),
    'ayun-v1',
  ];
  return (await sha256Hex(parts.join('|'))).slice(0, 32);
}

async function solvePuzzle(seed, difficulty, signal) {
  const prefix = '0'.repeat(clamp(Number(difficulty) || 3, 1, 5));
  for (let nonce = 0; nonce < 50_000_000; nonce += 1) {
    if ((nonce & 63) === 0) throwIfAborted(signal);
    const digest = await sha256Hex(`${seed}:${nonce}`);
    if (digest.startsWith(prefix)) return String(nonce);
    if ((nonce & 255) === 255) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw fail('Teka-teki keamanan tidak selesai. Coba lagi.');
}

export function initStreamPlayer(options = {}) {
  const byId = (id) => document.getElementById(id);
  const els = {
    player: byId('player'),
    video: byId('film'),
    poster: byId('playerPoster'),
    cover: byId('cover'),
    playMain: byId('playMain'),
    coverText: byId('coverText'),
    loading: byId('loading'),
    loadingText: byId('loadingText'),
    errorBox: byId('errorBox'),
    errorText: byId('errorText'),
    retryBtn: byId('retryBtn'),
    endBox: byId('endBox'),
    replayBtn: byId('replayBtn'),
    chrome: byId('playerChrome'),
    playToggle: byId('playToggle'),
    timeline: byId('timeline'),
    marks: byId('timelineMarks'),
    timeNow: byId('timeNow'),
    timeTotal: byId('timeTotal'),
    badge: byId('chapterBadge'),
    muteBtn: byId('muteBtn'),
    volume: byId('volume'),
    fullscreenBtn: byId('fullscreenBtn'),
    bufferSpin: byId('bufferSpin'),
  };

  if (!els.player || !els.video) return null;

  const state = {
    fid: null,
    session: null,
    sessionExp: 0,
    meta: null,
    runId: 0,
    abort: null,
    pipeline: false,
    flowDone: false,
    mediaSource: null,
    sourceBuffer: null,
    objectUrl: null,
    wantPlay: false,
    pendingTime: 0,
    scrubbing: false,
    lastTokenExp: 0,
    phase: 'idle',
    currentPart: null,
    chapterIndex: -1,
    inView: true,
    idleTimer: 0,
    fatal: false,
    embed: typeof options.embedId === 'string' && options.embedId ? options.embedId : null,
    embedFixed: Boolean(options.embedId),
    embedExp: Number(options.embedExp) || 0,
  };

  function emitStatus(phase, extra = {}) {
    document.dispatchEvent(new CustomEvent('ayun:stream', {
      detail: {
        phase,
        part: extra.part ?? state.currentPart,
        total: state.meta?.count ?? null,
        tokenExp: state.lastTokenExp || 0,
        tokenTtl: state.meta?.ttl || 12000,
        error: extra.error || null,
        at: Date.now(),
      },
    }));
  }

  function loadingLabel(phase, part) {
    if (phase === 'challenge') return 'Menyusun teka-teki ringan…';
    if (phase === 'session') return 'Memverifikasi sesi…';
    if (phase === 'init') return 'Membuka kepala film…';
    if (phase === 'segment') return `Membuka potongan ${part ?? 1} dari ${state.meta?.count ?? '…'}…`;
    return 'Menyiapkan sesi aman…';
  }

  function setPhase(phase, extra = {}) {
    state.phase = phase;
    if (extra.part !== undefined) state.currentPart = extra.part;
    if (!els.loading.hidden && ['challenge', 'session', 'init', 'segment'].includes(phase)) {
      els.loadingText.textContent = loadingLabel(phase, extra.part ?? state.currentPart);
    }
    emitStatus(phase, extra);
  }

  async function post(payload, headers = {}, signal) {
    return fetch(GATEWAY, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'origin',
      redirect: 'error',
      signal,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
  }

  async function readError(response) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    try {
      const payload = await response.json();
      if (payload && typeof payload.e === 'string') error.code = payload.e;
    } catch {
      // Respons bukan JSON; pakai status saja.
    }
    return error;
  }

  function normalizeMeta(raw) {
    const meta = {
      count: Number(raw.p) || 0,
      duration: Number(raw.d) || 0,
      durations: Array.isArray(raw.q) ? raw.q.map(Number) : [],
      mime: String(raw.m || ''),
      ttl: Number(raw.t) || 12000,
      g: Number(raw.g) || 3,
      chapters: Array.isArray(raw.c) ? raw.c : [],
    };
    if (!meta.count || !meta.duration || !meta.mime) throw fail('Metadata film dari server tidak lengkap.');
    return meta;
  }

  function setupMeta(meta) {
    state.meta = meta;
    els.timeTotal.textContent = formatTime(meta.duration);
    els.timeline.value = '0';
    els.timeline.style.setProperty('--played', '0%');
    els.timeline.style.setProperty('--buffered', '0%');
    if (els.marks) {
      els.marks.replaceChildren();
      for (const chapter of meta.chapters.slice(1)) {
        const mark = document.createElement('i');
        mark.style.left = `${clamp((Number(chapter.time) / meta.duration) * 100, 0, 100)}%`;
        mark.title = chapter.title;
        els.marks.append(mark);
      }
    }
    updateChapterUI(0);
  }

  async function ensureEmbed(signal) {
    if (state.embed && (state.embedFixed || Date.now() < state.embedExp - 4000)) return;
    const response = await post({ o: 'emb' }, {}, signal);
    if (!response.ok) throw await readError(response);
    const data = await response.json();
    if (!data?.i) throw fail('ID pemutar dari server tidak lengkap.');
    state.embed = String(data.i);
    state.embedExp = Number(data.e) || Date.now() + 240_000;
  }

  async function ensureSession(signal) {
    if (state.session && state.meta && Date.now() < state.sessionExp - 4000) return;
    if (!window.crypto?.subtle) throw fail('Halaman ini butuh HTTPS atau localhost agar Web Crypto aktif.');
    if (!state.fid) state.fid = await computeFingerprint();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await ensureEmbed(signal);
      throwIfAborted(signal);

      setPhase('challenge');
      const challengeResponse = await post({ o: 'ch', f: state.fid, i: state.embed }, {}, signal);
      if (!challengeResponse.ok) {
        const error = await readError(challengeResponse);
        if (challengeResponse.status === 401 && error.code === 'E_EMB' && !state.embedFixed && attempt === 0) {
          state.embed = null;
          state.embedExp = 0;
          state.session = null;
          continue;
        }
        throw error;
      }
      const challenge = await challengeResponse.json();
      if (!challenge?.c || !challenge?.s) throw fail('Respons tantangan tidak lengkap.');
      throwIfAborted(signal);
      const nonce = await solvePuzzle(challenge.s, challenge.d, signal);
      throwIfAborted(signal);

      setPhase('session');
      const sessionResponse = await post(
        { o: 'ses', c: challenge.c, n: nonce, f: state.fid, i: state.embed },
        {},
        signal,
      );
      if (!sessionResponse.ok) {
        const error = await readError(sessionResponse);
        if (sessionResponse.status === 401 && error.code === 'E_EMB' && !state.embedFixed && attempt === 0) {
          state.embed = null;
          state.embedExp = 0;
          state.session = null;
          continue;
        }
        throw error;
      }
      const session = await sessionResponse.json();
      if (!session?.t || !session?.m) throw fail('Respons sesi tidak lengkap.');
      state.session = session.t;
      state.sessionExp = Number(session.e) || Date.now() + 600_000;
      setupMeta(normalizeMeta(session.m));
      emitStatus(state.phase);
      return;
    }
    throw fail('Izin streaming ditolak. Coba lagi.');
  }

  async function leaseAndRead(part, signal) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      throwIfAborted(signal);
      await ensureSession(signal);
      throwIfAborted(signal);

      const leaseResponse = await post(
        { o: 'ls', p: part },
        { authorization: `Bearer ${state.session}`, 'x-ayun-fp': state.fid },
        signal,
      );
      if (leaseResponse.status === 401 && attempt === 0) {
        state.session = null;
        continue;
      }
      if (!leaseResponse.ok) throw await readError(leaseResponse);
      const lease = await leaseResponse.json();
      if (!lease?.t || !lease?.k || !lease?.v) throw fail('Tiket pemutar tidak lengkap.');

      state.lastTokenExp = Number(lease.e) || Date.now();
      emitStatus(state.phase, { part });

      const readResponse = await post(
        { o: 'rd', p: part },
        { 'x-ayun-ticket': lease.t, 'x-ayun-fp': state.fid },
        signal,
      );
      if ((readResponse.status === 401 || readResponse.status === 403) && attempt === 0) {
        state.session = null;
        continue;
      }
      if (!readResponse.ok) throw await readError(readResponse);

      const ciphertext = await readResponse.arrayBuffer();
      throwIfAborted(signal);
      let key;
      let plain;
      try {
        key = await crypto.subtle.importKey(
          'raw',
          fromBase64Url(lease.k),
          { name: 'AES-GCM' },
          false,
          ['decrypt'],
        );
        plain = await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: fromBase64Url(lease.v),
            additionalData: encoder.encode(lease.t),
          },
          key,
          ciphertext,
        );
      } catch {
        throw fail('Potongan film gagal didekripsi. Coba lagi.');
      }
      return plain;
    }
    throw fail('Izin streaming ditolak. Coba lagi.');
  }

  function appendBuffer(buffer) {
    return new Promise((resolve, reject) => {
      const sourceBuffer = state.sourceBuffer;
      if (!sourceBuffer) {
        reject(fail('Sumber media belum siap.'));
        return;
      }
      const onEnd = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(fail('Potongan film gagal digabungkan. Coba lagi.'));
      };
      const cleanup = () => {
        sourceBuffer.removeEventListener('updateend', onEnd);
        sourceBuffer.removeEventListener('error', onError);
      };
      sourceBuffer.addEventListener('updateend', onEnd);
      sourceBuffer.addEventListener('error', onError);
      try {
        sourceBuffer.appendBuffer(buffer);
      } catch (error) {
        cleanup();
        if (error?.name === 'QuotaExceededError') {
          reject(fail('Penyimpanan sementara browser penuh. Muat ulang halaman.'));
        } else {
          reject(fail('Potongan film tidak dapat ditempel ke pemutar.'));
        }
      }
    });
  }

  function isBuffered(time) {
    const target = Number(time);
    if (!Number.isFinite(target)) return false;
    const ranges = els.video.buffered;
    for (let index = 0; index < ranges.length; index += 1) {
      if (target >= ranges.start(index) - 0.06 && target <= ranges.end(index) - 0.04) return true;
    }
    return false;
  }

  function setLoading(text) {
    els.loadingText.textContent = text;
    els.loading.hidden = false;
    els.cover.classList.add('is-loading');
    els.playMain.disabled = true;
  }

  function hideLoading() {
    els.loading.hidden = true;
    els.cover.classList.remove('is-loading');
    els.playMain.disabled = false;
  }

  function showSpin() {
    if (state.pipeline && !els.video.paused) els.bufferSpin.hidden = false;
  }

  function hideSpin() {
    els.bufferSpin.hidden = true;
  }

  function showCoverAgain() {
    els.player.classList.remove('is-active', 'is-playing', 'is-idle');
    els.cover.removeAttribute('aria-hidden');
    els.cover.inert = false;
    hideSpin();
  }

  function activate() {
    state.pipeline = true;
    els.player.classList.remove('is-error', 'is-ended');
    els.player.classList.add('is-active');
    els.cover.setAttribute('aria-hidden', 'true');
    els.cover.inert = true;
    hideEnd();
    wake();
  }

  function clearError() {
    els.errorBox.hidden = true;
    els.player.classList.remove('is-error');
    if (state.pipeline) els.cover.inert = true;
  }

  function showError(message, { fatal = false } = {}) {
    hideLoading();
    hideSpin();
    stopIdle();
    els.player.classList.remove('is-playing', 'is-idle');
    els.player.classList.add('is-error');
    els.errorText.textContent = message;
    els.retryBtn.hidden = fatal;
    els.errorBox.hidden = false;
    els.cover.inert = true;
    state.fatal = fatal;
  }

  function showEnd() {
    els.endBox.hidden = false;
    els.player.classList.add('is-ended');
    els.player.classList.remove('is-idle');
    stopIdle();
  }

  function hideEnd() {
    els.endBox.hidden = true;
    els.player.classList.remove('is-ended');
  }

  function stopIdle() {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = 0;
    }
  }

  function wake() {
    els.player.classList.remove('is-idle');
    stopIdle();
    if (state.pipeline && !els.video.paused && !els.video.ended && !state.scrubbing) {
      state.idleTimer = window.setTimeout(() => {
        if (!els.video.paused && !els.video.ended) els.player.classList.add('is-idle');
      }, 2800);
    }
  }

  function updatePlayIcons() {
    const playing = !els.video.paused && !els.video.ended;
    els.player.classList.toggle('is-playing', playing);
    els.playToggle.setAttribute('aria-label', playing ? 'Jeda' : 'Putar');
  }

  function updateVolumeUI() {
    const muted = els.video.muted || els.video.volume === 0;
    els.player.classList.toggle('is-muted', muted);
    els.volume.value = muted ? '0' : String(els.video.volume);
    els.volume.setAttribute('aria-valuetext', muted ? 'Bisu' : `${Math.round(els.video.volume * 100)} persen`);
    els.muteBtn.setAttribute('aria-pressed', String(muted));
    els.muteBtn.setAttribute('aria-label', muted ? 'Nyalakan suara' : 'Bisukan suara');
  }

  function bufferedFraction() {
    const duration = state.meta?.duration || els.video.duration || 0;
    if (!duration || !Number.isFinite(duration)) return 0;
    let end = 0;
    for (let index = 0; index < els.video.buffered.length; index += 1) {
      end = Math.max(end, els.video.buffered.end(index));
    }
    return clamp(end / duration, 0, 1);
  }

  function updateProgressUI(time = els.video.currentTime) {
    const duration = state.meta?.duration || 0;
    if (!duration) return;
    const current = state.scrubbing ? clamp((Number(els.timeline.value) / 1000) * duration, 0, duration) : time;
    const played = clamp(current / duration, 0, 1);
    const buffered = Math.max(bufferedFraction(), played);
    if (!state.scrubbing) els.timeline.value = String(Math.round(played * 1000));
    els.timeline.style.setProperty('--played', `${(played * 100).toFixed(2)}%`);
    els.timeline.style.setProperty('--buffered', `${(buffered * 100).toFixed(2)}%`);
    els.timeNow.textContent = formatTime(current);
  }

  function chapterAt(time) {
    const chapters = state.meta?.chapters || [];
    let index = 0;
    for (let cursor = 0; cursor < chapters.length; cursor += 1) {
      if (time >= Number(chapters[cursor].time) - 0.03) index = cursor;
    }
    return index;
  }

  function updateChapterUI(time) {
    const chapters = state.meta?.chapters || [];
    if (!chapters.length) return;
    const index = chapterAt(time);
    if (index !== state.chapterIndex) {
      state.chapterIndex = index;
      const chapter = chapters[index];
      els.badge.textContent = `Babak ${index + 1} · ${chapter.title}`;
    }
    document.dispatchEvent(new CustomEvent('ayun:time', {
      detail: {
        current: time,
        duration: state.meta.duration,
        chapter: chapterAt(time),
        chapters: chapters.length,
      },
    }));
  }

  function onTimeUpdate() {
    if (state.scrubbing) return;
    updateProgressUI();
    updateChapterUI(els.video.currentTime);
  }

  async function attemptPlay() {
    if (!state.pipeline) return;
    state.wantPlay = true;
    try {
      await els.video.play();
    } catch (error) {
      if (error?.name === 'NotAllowedError') {
        state.wantPlay = false;
        showCoverAgain();
        els.coverText.textContent = 'Siap diputar. Tekan tombol untuk mulai.';
        setPhase('ready');
      }
    }
  }

  function teardownPipeline() {
    state.pipeline = false;
    state.flowDone = false;
    state.mediaSource = null;
    state.sourceBuffer = null;
    state.currentPart = null;
    els.player.classList.remove('is-active', 'is-playing', 'is-ended', 'is-idle');
    stopIdle();
    hideSpin();
    hideEnd();
    try {
      els.video.pause();
    } catch {
      // Abaikan.
    }
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }
    els.video.removeAttribute('src');
    try {
      els.video.load();
    } catch {
      // Abaikan.
    }
  }

  async function startAt(time = 0, { play = true } = {}) {
    if (state.fatal) return;
    const runId = state.runId + 1;
    state.runId = runId;
    if (state.abort) state.abort.abort();
    const abort = new AbortController();
    state.abort = abort;
    const { signal } = abort;

    teardownPipeline();
    clearError();
    state.wantPlay = Boolean(play);
    state.pendingTime = Math.max(0, Number(time) || 0);
    state.scrubbing = false;
    els.cover.removeAttribute('aria-hidden');
    els.cover.inert = false;
    els.coverText.textContent = 'Tekan untuk memutar. Video dibuka per potongan dengan token pendek.';
    setLoading('Menyiapkan sesi aman…');

    try {
      await ensureSession(signal);
      if (runId !== state.runId) return;
      const meta = state.meta;
      const MediaSourceClass = window.MediaSource;
      if (!MediaSourceClass?.isTypeSupported?.(meta.mime)) {
        throw fail('Format film tidak didukung browser ini. Coba Chrome, Edge, Firefox, atau Safari terbaru.');
      }

      const mediaSource = new MediaSourceClass();
      state.mediaSource = mediaSource;
      const objectUrl = URL.createObjectURL(mediaSource);
      state.objectUrl = objectUrl;

      const opened = new Promise((resolve, reject) => {
        mediaSource.addEventListener('sourceopen', resolve, { once: true });
        mediaSource.addEventListener('sourceclose', () => {
          if (runId === state.runId && !state.flowDone) reject(fail('Sumber media tertutup sebelum film selesai dimuat.'));
        }, { once: true });
      });
      els.video.src = objectUrl;
      await opened;
      if (runId !== state.runId) return;

      const sourceBuffer = mediaSource.addSourceBuffer(meta.mime);
      state.sourceBuffer = sourceBuffer;

      setPhase('init');
      const initBuffer = await leaseAndRead(0, signal);
      if (runId !== state.runId) return;
      await appendBuffer(initBuffer);
      if (runId !== state.runId) return;
      try {
        mediaSource.duration = meta.duration;
      } catch {
        // Durasi bisa sudah ditetapkan oleh segmen init.
      }

      let startPart = Math.floor(state.pendingTime / meta.g) + 1;
      startPart = clamp(startPart, 1, meta.count);
      let visible = false;

      for (let part = startPart; part <= meta.count; part += 1) {
        if (runId !== state.runId) return;
        setPhase('segment', { part });
        const chunk = await leaseAndRead(part, signal);
        if (runId !== state.runId) return;
        await appendBuffer(chunk);
        if (runId !== state.runId) return;

        if (!visible) {
          visible = true;
          activate();
          hideLoading();
          els.player.classList.remove('is-playing');
          if (state.pendingTime > 0.05) {
            try {
              els.video.currentTime = state.pendingTime;
            } catch {
              // Biarkan browser menentukan posisi.
            }
          }
          updateProgressUI(state.pendingTime);
          updateChapterUI(state.pendingTime);
          setPhase('ready');
          if (state.wantPlay) await attemptPlay();
          wake();
        }
        updateProgressUI();
      }

      if (runId !== state.runId) return;
      state.flowDone = true;
      try {
        if (mediaSource.readyState === 'open') mediaSource.endOfStream();
      } catch {
        // endOfStream bisa menolak jika buffer sudah ditutup.
      }
      updateProgressUI();
      if (state.wantPlay && els.video.paused && !els.video.ended) await attemptPlay();
      if (runId === state.runId && state.phase === 'ready' && !els.video.paused) setPhase('playing');
    } catch (error) {
      if (signal.aborted || runId !== state.runId || error?.name === 'AbortError') return;
      if (error?.name === 'QuotaExceededError') {
        showError('Penyimpanan sementara browser penuh. Muat ulang halaman.', { fatal: false });
      } else {
        showError(friendlyError(error));
      }
      setPhase('error', { error: friendlyError(error) });
    }
  }

  function seekTo(time, { autoplay = true } = {}) {
    if (state.fatal) return;
    const raw = Number(time);
    const target = Number.isFinite(raw) ? raw : 0;
    if (!state.meta) {
      startAt(Math.max(0, target), { play: autoplay });
      return;
    }
    const safeTarget = clamp(target, 0, Math.max(0, state.meta.duration - 0.12));
    hideEnd();
    if (state.pipeline && isBuffered(safeTarget)) {
      try {
        els.video.currentTime = safeTarget;
      } catch {
        // Abaikan.
      }
      updateProgressUI(safeTarget);
      updateChapterUI(safeTarget);
      wake();
      if (autoplay) {
        state.wantPlay = true;
        attemptPlay();
      }
      return;
    }
    startAt(safeTarget, { play: autoplay });
  }

  function playAt(time) {
    seekTo(time, { autoplay: true });
  }

  function playFromCover() {
    if (state.fatal) return;
    clearError();
    hideEnd();
    if (state.pipeline) {
      activate();
      attemptPlay();
      return;
    }
    startAt(state.pendingTime || 0, { play: true });
  }

  function replay() {
    hideEnd();
    if (state.pipeline && isBuffered(0)) {
      activate();
      try {
        els.video.currentTime = 0;
      } catch {
        // Abaikan.
      }
      updateProgressUI(0);
      attemptPlay();
      return;
    }
    startAt(0, { play: true });
  }

  function toggle() {
    if (state.fatal) return;
    if (!state.pipeline) {
      playFromCover();
      return;
    }
    if (els.video.ended) {
      replay();
      return;
    }
    if (els.video.paused) attemptPlay();
    else {
      state.wantPlay = false;
      els.video.pause();
    }
  }

  function toggleMute() {
    if (els.video.muted || els.video.volume < 0.01) {
      els.video.muted = false;
      if (els.video.volume < 0.01) els.video.volume = 0.7;
    } else {
      els.video.muted = true;
    }
    updateVolumeUI();
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (els.player.requestFullscreen) {
        await els.player.requestFullscreen();
      } else if (els.video.webkitEnterFullscreen) {
        els.video.webkitEnterFullscreen();
      }
    } catch {
      // Layar penuh bukan keharusan.
    }
  }

  // ---------- Lapisan UI ----------
  els.player.addEventListener('pointerdown', wake);
  els.player.addEventListener('pointermove', wake);

  els.cover.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    playFromCover();
  });
  els.playMain.addEventListener('click', playFromCover);
  els.retryBtn.addEventListener('click', () => startAt(state.pendingTime || 0, { play: true }));
  els.replayBtn.addEventListener('click', replay);
  els.playToggle.addEventListener('click', toggle);
  els.muteBtn.addEventListener('click', toggleMute);
  els.fullscreenBtn.addEventListener('click', toggleFullscreen);

  els.volume.addEventListener('input', () => {
    const value = clamp(Number(els.volume.value), 0, 1);
    els.video.volume = value;
    els.video.muted = value < 0.01;
    updateVolumeUI();
  });

  els.timeline.addEventListener('pointerdown', () => {
    state.scrubbing = true;
    wake();
  });
  els.timeline.addEventListener('input', () => {
    if (!state.meta) {
      els.timeline.value = '0';
      return;
    }
    state.scrubbing = true;
    const preview = (Number(els.timeline.value) / 1000) * state.meta.duration;
    if (state.pipeline && isBuffered(preview)) {
      try {
        els.video.currentTime = preview;
      } catch {
        // Abaikan.
      }
    }
    updateProgressUI(preview);
    els.timeNow.textContent = formatTime(preview);
    updateChapterUI(preview);
  });
  const commitScrub = () => {
    if (!state.scrubbing) return;
    if (!state.meta) {
      state.scrubbing = false;
      return;
    }
    const target = (Number(els.timeline.value) / 1000) * state.meta.duration;
    const shouldPlay = state.wantPlay;
    state.scrubbing = false;
    seekTo(target, { autoplay: shouldPlay });
  };
  els.timeline.addEventListener('change', commitScrub);
  window.addEventListener('pointerup', () => {
    if (state.scrubbing) commitScrub();
  });
  window.addEventListener('pointercancel', () => {
    if (state.scrubbing) commitScrub();
  });

  els.player.addEventListener('click', (event) => {
    if (!state.pipeline) return;
    if (event.target.closest('button, input, .player-chrome, .player-error, .player-end')) return;
    if (els.player.classList.contains('is-idle')) {
      wake();
      return;
    }
    toggle();
  });

  els.video.addEventListener('loadedmetadata', () => {
    if (state.meta) els.timeTotal.textContent = formatTime(state.meta.duration);
    updateProgressUI();
  });
  els.video.addEventListener('durationchange', () => updateProgressUI());
  els.video.addEventListener('timeupdate', onTimeUpdate);
  els.video.addEventListener('progress', () => updateProgressUI());
  els.video.addEventListener('seeking', () => {
    if (state.pipeline && !els.video.paused) showSpin();
  });
  els.video.addEventListener('seeked', () => {
    hideSpin();
    updateProgressUI();
    if (!els.video.paused) wake();
  });
  els.video.addEventListener('waiting', showSpin);
  els.video.addEventListener('playing', () => {
    hideSpin();
    wake();
  });
  els.video.addEventListener('play', () => {
    if (!state.pipeline) return;
    state.wantPlay = true;
    hideEnd();
    updatePlayIcons();
    setPhase('playing');
    wake();
  });
  els.video.addEventListener('pause', () => {
    if (!state.pipeline || els.video.ended) return;
    state.wantPlay = false;
    hideSpin();
    stopIdle();
    updatePlayIcons();
    if (state.phase !== 'error') setPhase('paused');
  });
  els.video.addEventListener('ended', () => {
    if (!state.pipeline) return;
    state.wantPlay = false;
    updatePlayIcons();
    showEnd();
    setPhase('ended');
  });
  els.video.addEventListener('error', () => {
    if (!state.pipeline || !state.mediaSource) return;
    const message = 'Pemutaran terhenti karena gangguan media. Coba lagi.';
    showError(message);
    setPhase('error', { error: message });
  });

  document.addEventListener('fullscreenchange', () => {
    updatePlayIcons();
  });

  document.addEventListener('keydown', (event) => {
    if (!state.inView) return;
    const active = document.activeElement;
    const inPlayer = active === els.player || els.player.contains(active);
    if (!inPlayer) return;
    if (active && active !== els.player && active.matches?.('input, button, a, summary, textarea, select')) return;
    if (event.code === 'Space') {
      event.preventDefault();
      toggle();
    } else if (event.code === 'ArrowRight' && state.pipeline) {
      event.preventDefault();
      seekTo(els.video.currentTime + 2, { autoplay: state.wantPlay });
    } else if (event.code === 'ArrowLeft' && state.pipeline) {
      event.preventDefault();
      seekTo(els.video.currentTime - 2, { autoplay: state.wantPlay });
    } else if (event.key === 'm' || event.key === 'M') {
      toggleMute();
    } else if (event.key === 'f' || event.key === 'F') {
      toggleFullscreen();
    }
  });

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) state.inView = entry.isIntersecting || entry.intersectionRatio > 0;
    }, { threshold: 0.35 });
    observer.observe(els.player);
  }

  // Pemeriksaan dukungan browser sebelum tombol pertama ditekan.
  const hasMediaSource = typeof window.MediaSource !== 'undefined' && typeof window.MediaSource.isTypeSupported === 'function';
  const hasCrypto = Boolean(window.crypto?.subtle);
  if (!hasMediaSource || !hasCrypto) {
    state.fatal = true;
    els.playMain.disabled = true;
    els.player.classList.remove('is-active');
    showError(
      !hasCrypto
        ? 'Halaman ini butuh HTTPS atau localhost agar Web Crypto aktif.'
        : 'Browser ini belum mendukung Media Source Extensions. Coba versi terbaru Chrome, Edge, Firefox, atau Safari.',
      { fatal: true },
    );
  }

  updatePlayIcons();
  updateVolumeUI();
  updateProgressUI(0);

  return {
    play: playFromCover,
    playAt,
    replay,
    toggle,
    seekTo,
    get currentTime() {
      return els.video.currentTime || 0;
    },
    get duration() {
      return state.meta?.duration || 0;
    },
  };
}
