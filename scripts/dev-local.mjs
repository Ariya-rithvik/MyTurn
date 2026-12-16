import { spawn } from 'node:child_process';
import os from 'node:os';

const args = new Set(process.argv.slice(2));
const lan = args.has('--lan');
const fixtureOnly = args.has('--fixture');

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const host = lan ? '0.0.0.0' : '127.0.0.1';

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

function startProcess(label, commandArgs, extraEnv) {
  const child = spawn(npmCmd, commandArgs, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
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
  startProcess('api', ['run', 'dev', '--workspace=@myturn/api'], {
    HOST: host,
    PORT: process.env.PORT ?? '8787',
  });
}

startProcess('web', ['run', 'dev', '--workspace=@myturn/web', '--', '--host', host, '--port', '5173'], {
  VITE_TRANSPORT_MODE: fixtureOnly ? 'fixture' : (process.env.VITE_TRANSPORT_MODE ?? 'local'),
});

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
