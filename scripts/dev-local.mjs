import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const lan = args.has('--lan');
const fixtureOnly = args.has('--fixture');
const avatar = args.has('--avatar');
const tavusKey = process.env.TAVUS_API_KEY;
delete process.env.TAVUS_API_KEY;
if (avatar) {
  if (lan || fixtureOnly) throw Error('The local avatar service requires loopback Studio.');
  process.env.AWS_POLLY_ENABLED = 'false';
  process.env.VITE_TRANSPORT_MODE = 'local';
  process.env.WEB_PORT ??= '5176';
  process.env.PORT ??= '8796';
}

const speech = process.env.AWS_POLLY_ENABLED === 'true' ? 'polly'
  : process.env.LOCAL_SPEECH !== 'mock' ? 'browser' : 'mock';
const host = lan ? '0.0.0.0' : '127.0.0.1';
const webPort = process.env.WEB_PORT ?? '5173';
const apiPort = process.env.PORT ?? '8787';

function getLanIpv4() {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const net of entries) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return null;
}

const children = [];
if (avatar) {
  const root = process.env.MYTURN_RUNTIME ?? 'D:/MyTurnRuntime';
  const python = path.join(root,'env',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const worker = spawn(python,['scripts/avatar_runtime.py','--ports',webPort],{
    cwd:repoRoot,stdio:'inherit',windowsHide:true,env:{...process.env,MYTURN_RUNTIME:root},
  });
  worker.on('error',e=>console.error('Local inference unavailable. Read docs/LOCAL_AVATAR.md.',e.message));
  children.push(worker);
  console.log('MyTurn Studio http://127.0.0.1:'+webPort+'/?mirror=1');
}

function startNode(label, scriptPath, scriptArgs, cwd, extraEnv) {
  const child = spawn(process.execPath, [scriptPath, ...scriptArgs], {
    cwd,
    stdio: 'inherit',
    shell: false,
    env: { ...process.env, ...extraEnv },
  });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[${label}] exited with code ${code}`);
    }
  });
  children.push(child);
  return child;
}

if (!fixtureOnly) {
  const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  startNode(
    'api',
    tsxCli,
    ['src/localServer.ts'],
    path.join(repoRoot, 'services', 'api'),
    {
      LOCAL_SPEECH: speech,
      HOST: '127.0.0.1',
      PORT: apiPort,
      WEB_PORT: webPort,
      TAVUS_API_KEY: lan || process.env.MYTURN_E2E === '1' ? '' : tavusKey ?? '',
    },
  );
}

const viteCli = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
startNode(
  'web',
  viteCli,
  ['--host', host, '--port', webPort, '--strictPort'],
  path.join(repoRoot, 'apps', 'web'),
  {
    PORT: apiPort,
    VITE_LOCAL_SPEECH: speech,
    VITE_TRANSPORT_MODE: fixtureOnly ? 'fixture' : (process.env.VITE_TRANSPORT_MODE ?? 'local'),
  },
);

if (lan) {
  const ip = getLanIpv4();
  if (ip) {
    console.log(`\nLAN testing URL (ensure local firewall allows TCP ${webPort}): http://${ip}:${webPort}/\n`);
  }
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
