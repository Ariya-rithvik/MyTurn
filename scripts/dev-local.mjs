import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const lan = args.has('--lan');
const fixtureOnly = args.has('--fixture');

const host = lan ? '0.0.0.0' : '127.0.0.1';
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
      HOST: host,
      PORT: apiPort,
    },
  );
}

const viteCli = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
startNode(
  'web',
  viteCli,
  ['--host', host, '--port', '5173'],
  path.join(repoRoot, 'apps', 'web'),
  {
    PORT: apiPort,
    VITE_TRANSPORT_MODE: fixtureOnly ? 'fixture' : (process.env.VITE_TRANSPORT_MODE ?? 'local'),
  },
);

if (lan) {
  const ip = getLanIpv4();
  if (ip) {
    console.log(`\nLAN testing URL (ensure local firewall allows TCP 5173): http://${ip}:5173/\n`);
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
