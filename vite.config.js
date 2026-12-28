import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { handleGateway } from './server/gateway.js';
import { handleEmbed } from './server/embed.js';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const previewHosts = String(process.env.PREVIEW_HOST || process.env.PREVIEW_ALLOWED_HOST || '')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

// Origin proxy preview tetap diizinkan oleh gateway saat dijalankan lokal.
if (previewHosts.length) {
  process.env.AYUN_ALLOWED_ORIGINS = [process.env.AYUN_ALLOWED_ORIGINS, ...previewHosts].filter(Boolean).join(',');
}

function readBody(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > limit) {
        reject(Object.assign(new Error('Terlalu besar'), { code: 'TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendResult(res, result, { isHead = false } = {}) {
  res.statusCode = result.status;
  for (const [key, value] of Object.entries(result.headers || {})) res.setHeader(key, value);
  if (isHead || result.body === undefined || result.body === null) res.end();
  else res.end(result.body);
}

/** Middleware lokal: meniru fungsi Vercel /api/gateway dan /embed untuk dev dan preview. */
function gatewayPlugin() {
  const gatewayMiddleware = () => async (req, res, next) => {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('allow', 'POST');
      res.end(JSON.stringify({ e: 'E_METHOD' }));
      return;
    }
    try {
      const body = await readBody(req);
      const result = await handleGateway({ method: req.method, headers: req.headers, body });
      sendResult(res, result);
    } catch (error) {
      if (error?.code === 'TOO_LARGE') {
        res.statusCode = 413;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ e: 'E_REQ' }));
        return;
      }
      next(error);
    }
  };

  const embedMiddleware = (scriptSrc) => (req, res, next) => {
    const pathname = String(req.url || '').split('?')[0];
    if (pathname !== '/embed') return next();
    try {
      const result = handleEmbed({ method: req.method, headers: req.headers, url: req.url }, { scriptSrc });
      sendResult(res, result, { isHead: req.method === 'HEAD' });
    } catch (error) {
      next(error);
    }
  };

  return {
    name: 'ayun-gateway',
    configureServer(server) {
      // Mode dev: skrip dimuat langsung dari sumber Vite.
      server.middlewares.use(embedMiddleware('/src/embed.js'));
      server.middlewares.use('/api/gateway', gatewayMiddleware());
    },
    configurePreviewServer(server) {
      // Mode preview: memakai hasil build di dist/.
      server.middlewares.use(embedMiddleware('/embed-player.js'));
      server.middlewares.use('/api/gateway', gatewayMiddleware());
    },
  };
}

/** Mengaburkan bundle produksi; mode dev tetap bersih untuk debugging. */
function obfuscatePlugin() {
  return {
    name: 'ayun-obfuscate',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !chunk.fileName.endsWith('.js')) continue;
        chunk.code = JavaScriptObfuscator.obfuscate(chunk.code, {
          compact: true,
          controlFlowFlattening: true,
          controlFlowFlatteningThreshold: 0.65,
          deadCodeInjection: false,
          identifierNamesGenerator: 'hexadecimal',
          renameGlobals: false,
          selfDefending: false,
          simplify: true,
          splitStrings: true,
          splitStringsChunkLength: 6,
          stringArray: true,
          stringArrayCallsTransform: true,
          stringArrayCallsTransformThreshold: 0.5,
          stringArrayEncoding: ['base64'],
          stringArrayIndexShift: true,
          stringArrayRotate: true,
          stringArrayShuffle: true,
          stringArrayThreshold: 0.85,
          stringArrayWrappersCount: 2,
          stringArrayWrappersType: 'variable',
          transformObjectKeys: true,
          unicodeEscapeSequence: false,
          target: 'browser',
          sourceMap: false,
          seed: 0,
        }).getObfuscatedCode();
        chunk.map = null;
      }
    },
  };
}

export default defineConfig(() => ({
  plugins: [gatewayPlugin(), obfuscatePlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: previewHosts,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: previewHosts,
  },
  build: {
    target: 'es2022',
    cssMinify: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        index: path.join(projectRoot, 'index.html'),
        embed: path.join(projectRoot, 'src', 'embed.js'),
      },
      output: {
        // Nama tetap untuk chunk embed agar bisa dirujuk oleh halaman /embed dari server.
        entryFileNames: (chunkInfo) => (chunkInfo.name === 'embed' ? 'embed-player.js' : 'assets/[name]-[hash].js'),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
}));
