import { handleEmbed } from '../server/embed.js';

/**
 * Vercel Node Function untuk halaman pemutar iframe.
 * Dipanggil lewat rewrite /embed -> /api/embed?<query>.
 */
export default async function handler(req, res) {
  try {
    const result = handleEmbed({
      method: req.method,
      headers: req.headers,
      url: req.url,
      query: req.query,
    });
    res.statusCode = result.status;
    for (const [key, value] of Object.entries(result.headers || {})) {
      res.setHeader(key, value);
    }
    if (req.method === 'HEAD') res.end();
    else res.end(result.body);
  } catch (error) {
    console.error('ayun:embed-error', error?.message || error);
    res.statusCode = 500;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end('Gagal memuat halaman pemutar.');
  }
}
