#!/usr/bin/env node
/**
 * Terbitkan URL /embed dengan ID tersegel untuk pengujian lokal.
 *
 * Pemakaian:
 *   node scripts/issue-embed.mjs <origin-induk> [ttl-detik] [origin-aplikasi]
 *
 * Contoh:
 *   AYUN_ALLOWED_PARENTS=https://situsanda.com node scripts/issue-embed.mjs https://situsanda.com 300 http://localhost:3000
 *
 * Origin induk harus terdaftar di AYUN_ALLOWED_PARENTS (atau sama dengan host aplikasi).
 */
import { createEmbedToken, verifyEmbedToken } from '../server/gateway.js';

const [parent, ttlArg, baseArg] = process.argv.slice(2);

if (!parent) {
  console.error('Pemakaian: node scripts/issue-embed.mjs <origin-induk> [ttl-detik] [origin-aplikasi]');
  process.exit(1);
}

try {
  const ttlSeconds = ttlArg ? Number(ttlArg) : undefined;
  const { token, origin, exp } = createEmbedToken(parent, ttlSeconds ? ttlSeconds * 1000 : undefined);
  const check = verifyEmbedToken(token);
  if (!check.ok) throw new Error('Token hasil segel gagal diverifikasi.');
  const base = (baseArg || 'https://GANTI-DENGAN-APP-ANDA.vercel.app').replace(/\/+$/, '');
  console.log(`Origin induk : ${origin}`);
  console.log(`Kedaluwarsa  : ${new Date(exp).toISOString()} (${Math.round((exp - Date.now()) / 1000)} detik)`);
  console.log(`URL embed    : ${base}/embed?id=${token}`);
} catch (error) {
  console.error(`Gagal: ${error?.message || error}`);
  process.exit(1);
}
