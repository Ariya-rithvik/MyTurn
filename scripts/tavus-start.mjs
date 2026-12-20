// No credentials in argv, browser storage, source files or shell history.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { createServer } from 'node:net';

async function available(port) {
  return new Promise(resolve => {
    const server = createServer();
    server.on('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

if (!await available(5186) || !await available(8816)) {
  console.error('MyTurn Tavus ports are in use. Close the previous launcher first.');
  process.exit(1);
}
if (!process.env.TAVUS_API_KEY?.trim()) {
  if (!process.stdin.isTTY) {
    console.error('Open Start-MyTurn-Tavus.cmd in a terminal to enter your key.');
    process.exit(1);
  }
  console.log('Tavus Echo for MyTurn. Connecting a video uses your Tavus minutes.');
  console.log('Get your own key at https://maker.tavus.io/dev');
  process.stdout.write('Paste your Tavus API key (hidden) or press Enter for a free local rehearsal: ');
  const hidden = new Writable({write(_chunk, _enc, done) { done(); }});
  const prompt = createInterface({input:process.stdin, output:hidden, terminal:true, historySize:0});
  prompt.on('SIGINT', () => process.exit(1));
  const key = await new Promise(resolve => prompt.question('', resolve));
  prompt.close();
  console.log();
  if (key.trim()) process.env.TAVUS_API_KEY = key.trim();
}
process.env.PORT = '8816';
process.env.WEB_PORT = '5186';
process.env.AWS_POLLY_ENABLED = 'false';
process.env.VITE_TRANSPORT_MODE = 'local';
console.log('Open http://127.0.0.1:5186/?mirror=1&tavus=1 when Studio is ready.');
console.log('Use End video before closing the launcher. Ctrl+C stops the server.');
if (await available(8798)) process.argv.push('--avatar');
else console.warn('Local model port in use. Close other MyTurn launchers if LivePortrait is unavailable.');
await import('./dev-local.mjs');
