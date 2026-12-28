import { defineConfig } from 'vite';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { handleGateway } from './server/gateway.js';

/** Middleware lokal: meniru fungsi Vercel /api/gateway untuk dev dan preview. */
function gatewayPlugin() {
  const middleware = () => async (req, res, next) => {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('allow', 'POST');
      res.end(JSON.stringify({ e: 'E_METHOD' }));
      return;
    }
    try {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buffer.length;
        if (total > 16384) {
          res.statusCode = 413;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ e: 'E_REQ' }));
          return;
        }
        chunks.push(buffer);
      }
      const result = await handleGateway({
        method: req.method,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.statusCode = result.status;
      for (const [key, value] of Object.entries(result.headers || {})) res.setHeader(key, value);
      if (Buffer.isBuffer(result.body)) res.end(result.body);
      else res.end(result.body ?? '');
    } catch (error) {
      next(error);
    }
  };
  return {
    name: 'ayun-gateway',
    configureServer(server) {
      server.middlewares.use('/api/gateway', middleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/gateway', middleware());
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

const previewHosts = String(process.env.PREVIEW_HOST || process.env.PREVIEW_ALLOWED_HOST || '')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

// Origin proxy preview tetap diizinkan oleh gateway saat dijalankan lokal.
if (previewHosts.length) {
  process.env.AYUN_ALLOWED_ORIGINS = [process.env.AYUN_ALLOWED_ORIGINS, ...previewHosts].filter(Boolean).join(',');
}

export default defineConfig({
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
  },
});
