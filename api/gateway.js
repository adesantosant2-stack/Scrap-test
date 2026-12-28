import { handleGateway } from '../server/gateway.js';

/**
 * Vercel Node Function. Seluruh permintaan masuk lewat satu pintu.
 * Berkas media privat disertakan lewat includeFiles di vercel.json.
 */
export const config = {
  api: { bodyParser: false },
};

async function readRawBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > 16384) throw new Error('Badan permintaan terlalu besar.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  try {
    let body;
    if (req.body !== undefined && req.body !== null) {
      body = req.body;
    } else {
      body = await readRawBody(req);
    }
    const result = await handleGateway({
      method: req.method,
      headers: req.headers,
      body,
    });
    res.statusCode = result.status;
    for (const [key, value] of Object.entries(result.headers || {})) {
      res.setHeader(key, value);
    }
    if (result.body === undefined || result.body === null) {
      res.end();
    } else if (Buffer.isBuffer(result.body)) {
      res.end(result.body);
    } else if (typeof result.body === 'string') {
      res.end(result.body);
    } else {
      res.end(JSON.stringify(result.body));
    }
  } catch (error) {
    console.error('ayun:function-error', error?.message || error);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ e: 'E_TEMP' }));
  }
}
