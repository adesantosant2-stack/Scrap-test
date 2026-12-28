#!/usr/bin/env node
/**
 * Memecah video sumber menjadi segmen fMP4 (HLS) dan menulis metadata
 * yang dipakai gateway. Jalankan manual: npm run media
 *
 * Video sumber: private/source/source.mp4
 * Keluaran:     private/media/{init.mp4, seg_XXX.m4s, meta.json}
 *               public/images/{poster.jpg, still-crib.jpg, still-figure.jpg}
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'private', 'source', 'source.mp4');
const outDir = path.join(root, 'private', 'media');
const imageDir = path.join(root, 'public', 'images');
const SEGMENT_SECONDS = 3;

if (!fs.existsSync(source)) {
  console.error(`Video sumber tidak ditemukan: ${source}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(imageDir, { recursive: true });
for (const name of fs.readdirSync(outDir)) {
  fs.rmSync(path.join(outDir, name), { force: true });
}

const ffmpeg = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' });
const ffprobe = (args) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', ...args], { encoding: 'utf8' }));

// Encode ulang dengan GOP tetap agar setiap segmen 3 detik dimulai dari keyframe.
ffmpeg([
  '-i', source,
  '-c:v', 'libx264',
  '-preset', 'veryfast',
  '-crf', '21',
  '-pix_fmt', 'yuv420p',
  '-profile:v', 'main',
  '-level', '3.1',
  '-g', String(SEGMENT_SECONDS * 30),
  '-keyint_min', String(SEGMENT_SECONDS * 30),
  '-sc_threshold', '0',
  '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`,
  '-c:a', 'aac',
  '-b:a', '128k',
  '-ac', '2',
  '-hls_time', String(SEGMENT_SECONDS),
  '-hls_list_size', '0',
  '-hls_playlist_type', 'vod',
  '-hls_segment_type', 'fmp4',
  '-hls_fmp4_init_filename', 'init.mp4',
  '-hls_segment_filename', path.join(outDir, 'seg_%03d.m4s'),
  path.join(outDir, 'index.m3u8'),
]);

const playlistPath = path.join(outDir, 'index.m3u8');
const playlist = fs.readFileSync(playlistPath, 'utf8').split(/\r?\n/);
const entries = [];
for (let i = 0; i < playlist.length; i += 1) {
  const line = playlist[i].trim();
  if (!line.startsWith('#EXTINF:')) continue;
  const duration = Number.parseFloat(line.slice('#EXTINF:'.length));
  const file = playlist.slice(i + 1).find((next) => next.trim() && !next.startsWith('#'))?.trim();
  if (!file || !Number.isFinite(duration)) throw new Error('Playlist HLS tidak valid.');
  entries.push({ file, duration: Number(duration.toFixed(4)) });
}

const probe = ffprobe([
  '-allowed_extensions', 'ALL',
  '-i', playlistPath,
  '-show_entries', 'stream=codec_name,profile,level',
  '-of', 'json',
]);
const video = probe.streams.find((stream) => stream.codec_name === 'h264');
const audio = probe.streams.find((stream) => stream.codec_name === 'aac');
if (!video || !audio) throw new Error('Aliran video/audio hasil encode tidak dikenali.');

const profiles = { Baseline: '42', Main: '4d', High: '64' };
const profile = profiles[video.profile] ?? '4d';
const level = Number(video.level).toString(16).padStart(2, '0');
const videoCodec = `avc1.${profile}40${level}`;
const audioCodec = 'mp4a.40.2';
const codecs = `${videoCodec},${audioCodec}`;

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(path.join(outDir, file))).digest('hex');
const initStat = fs.statSync(path.join(outDir, 'init.mp4'));
const segments = entries.map((entry, index) => {
  const full = path.join(outDir, entry.file);
  const stat = fs.statSync(full);
  return {
    id: index + 1,
    file: entry.file,
    duration: entry.duration,
    bytes: stat.size,
    sha256: sha256(entry.file),
  };
});

const duration = Number(segments.reduce((sum, segment) => sum + segment.duration, 0).toFixed(4));
const meta = {
  version: 1,
  title: 'Mas Otot',
  subtitle: 'Penjaga terkuat di ayunan paling tenang',
  duration,
  width: 720,
  height: 1280,
  fps: 30,
  segmentSeconds: SEGMENT_SECONDS,
  codecs,
  mime: `video/mp4; codecs="${codecs}"`,
  chapters: [
    { time: 0, title: 'Si Kecil' },
    { time: 7.8, title: 'Mas Otot' },
  ],
  init: {
    file: 'init.mp4',
    bytes: initStat.size,
    sha256: sha256('init.mp4'),
  },
  segments,
};

fs.writeFileSync(path.join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
fs.rmSync(playlistPath, { force: true });

// Gambar pendamping diambil dari video yang sama.
ffmpeg(['-ss', '2.4', '-i', source, '-frames:v', '1', '-q:v', '2', path.join(imageDir, 'poster.jpg')]);
ffmpeg(['-ss', '4.6', '-i', source, '-frames:v', '1', '-vf', 'scale=900:-2:flags=lanczos', '-q:v', '3', path.join(imageDir, 'still-crib.jpg')]);
ffmpeg(['-ss', '10.6', '-i', source, '-frames:v', '1', '-vf', 'crop=720:398:0:440,scale=1080:597:flags=lanczos', '-q:v', '3', path.join(imageDir, 'still-figure.jpg')]);

console.log(`Selesai: ${segments.length} segmen, total ${duration} dtk, codec ${codecs}.`);
console.log(`Init ${(initStat.size / 1024).toFixed(1)} KB, total segmen ${(segments.reduce((sum, s) => sum + s.bytes, 0) / 1024 / 1024).toFixed(2)} MB.`);
