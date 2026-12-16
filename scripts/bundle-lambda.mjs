import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiRoot = path.join(repoRoot, 'services', 'api');
const outDir = path.join(apiRoot, 'dist', 'lambda');

await esbuild.build({
  entryPoints: [
    path.join(apiRoot, 'src', 'lambdaHttp.ts'),
    path.join(apiRoot, 'src', 'lambdaWs.ts'),
  ],
  outdir: outDir,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outExtension: { '.js': '.mjs' },
  external: ['@aws-sdk/*'],
  sourcemap: true,
});

console.log(`Bundled Lambda handlers into ${outDir}`);
