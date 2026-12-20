import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build as bundle } from 'esbuild';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const apiPort = process.env.PORT ?? '8787';

// A dev tab can be loading WASM when another build starts in this checkout.
// Keep unchanged assets intact and expose a new version only after writing it in full.
function updateVisionAsset(name: string, content: Uint8Array) {
  const path = 'public/vision/' + name;
  if (existsSync(path) && readFileSync(path).equals(content)) return;
  const next = path + '.' + process.pid + '.tmp';
  writeFileSync(next, content);
  renameSync(next, path);
}

export default defineConfig({
  plugins: [react(), {
    name: 'local-vision-runtime',
    // The noncommercial research checkpoint stays outside public/ and production builds.
    configureServer(server) {
      server.middlewares.use((req,res,next)=>{
        if(!req.url?.startsWith('/local-vsr/')) return next();
        const file=req.url.slice('/local-vsr/'.length);
        const path=resolve('../../build/local-vsr',file);
        if(req.method!=='GET' || !['tokens.json','lipread_ctc.int8.onnx'].includes(file) ||
          !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'') ||
          !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host??'') || !existsSync(path)){
          res.writeHead(404).end();return;
        }
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Cross-Origin-Resource-Policy','same-origin');
        res.setHeader('Content-Type','application/octet-stream');
        const body=createReadStream(path);
        res.on('close',()=>body.destroy());
        body.on('error',()=>res.destroy()).pipe(res);
      });
    },
    async buildStart() {
      if (process.env.VITEST) return;
      // Classic worker for MediaPipe's WASM loader. No third-party runtime URLs.
      mkdirSync('public/vision', { recursive: true });
      for(const file of ['ort.wasm.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']){
        updateVisionAsset(file,readFileSync('../../node_modules/onnxruntime-web/dist/'+file));
      }
      const speech = '../../node_modules/@echogarden/espeak-ng-emscripten/';
      for (const name of ['espeak-ng.js','espeak-ng.data','COPYING','README.md']) {
        updateVisionAsset(name, readFileSync(speech + name));
      }
      const wasm = '../../node_modules/@mediapipe/tasks-vision/wasm';
      for (const name of readdirSync(wasm)) {
        if (/\.(js|wasm)$/.test(name)) updateVisionAsset(name, readFileSync(wasm + '/' + name));
      }
      const worker = await bundle({ entryPoints: ['src/mirror/tracker.ts'], write: false,
        bundle: true, minify: true, format: 'iife', platform: 'browser' });
      updateVisionAsset('tracker.js', worker.outputFiles[0]!.contents);
    },
  }],
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/three/')) return 'three';
        },
      },
    },
  },
  server: {
    // A protocol rebuild during browser tests must not remount the active room.
    hmr: process.env.MYTURN_E2E === '1' ? false : undefined,
    port: 5173,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
      '/ws': {
        target: `ws://127.0.0.1:${apiPort}`,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.ts',
  },
});
