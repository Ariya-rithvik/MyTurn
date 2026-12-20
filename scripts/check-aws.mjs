import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';

Object.assign(process.env, {
  SAM_CLI_TELEMETRY: '0', AWS_EC2_METADATA_DISABLED: 'true',
  AWS_DEFAULT_REGION: 'ap-south-1', AWS_REGION: 'ap-south-1',
  AWS_POLLY_ENABLED: 'false', WS_MANAGEMENT_ENDPOINT: '',
  AWS_ACCESS_KEY_ID: 'local-test', AWS_SECRET_ACCESS_KEY: 'local-test',
  TABLE_NAME: 'LocalWinterRooms',
});
for (const key of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'AWS_DEFAULT_PROFILE']) delete process.env[key];
for (const command of [
  'sam validate --lint --template-file infra/template.yaml',
  'sam build --template-file infra/template.yaml --build-dir build/sam',
]) execSync(command, { stdio: 'inherit' });

// Exercise SDK serialization against a loopback-only DynamoDB test double.
const items = new Map();
const db = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { TableName, Item, Key } = JSON.parse(raw);
  const op = req.headers['x-amz-target']?.split('.').pop();
  const key = (row) => JSON.stringify([row.pk.S, row.sk.S]);
  res.setHeader('Content-Type', 'application/x-amz-json-1.0');
  if (TableName === process.env.TABLE_NAME && op === 'PutItem') {
    items.set(key(Item), Item);
    res.end('{}');
  } else if (TableName === process.env.TABLE_NAME && op === 'GetItem') {
    res.end(JSON.stringify({ Item: items.get(key(Key)) }));
  } else res.writeHead(400).end('{}');
});
db.listen(0, '127.0.0.1');
await once(db, 'listening');
try {
  process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = 'false';
  process.env.AWS_ENDPOINT_URL_DYNAMODB = 'http://127.0.0.1:' + db.address().port;
  const http = await import('../build/sam/HttpHandlerFunction/lambdaHttp.mjs');
  const ws = await import('../build/sam/WsHandlerFunction/lambdaWs.mjs');
  const post = (rawPath, body) => http.handler({
    rawPath, requestContext: { http: { method: 'POST' } }, body: JSON.stringify(body),
  });
  const roomName = 'Winter gathering';
  const result = await post('/rooms', { roomName });
  assert.equal(result.statusCode, 201);
  const { roomId, guestInviteSecret } = JSON.parse(result.body);
  assert.equal(items.size, 1);
  const row = [...items.values()][0];
  assert.ok(Number(row.ttlEpoch.N) > Date.now() / 1000);
  assert.ok(!JSON.stringify(row).includes(guestInviteSecret));
  const preview = (inviteSecret) => post('/preview', { roomId, inviteSecret });
  assert.equal((await preview('wrong')).statusCode, 403);
  const valid = await preview(guestInviteSecret);
  assert.equal(valid.statusCode, 200);
  assert.equal(JSON.parse(valid.body).roomName, roomName);
  for (const routeKey of ['$connect', '$disconnect']) {
    const reply = await ws.handler({ requestContext: { routeKey, connectionId: 'test' } });
    assert.equal(reply.statusCode, 200);
  }
  console.log('SAM packages passed locally: winter room, expiry, invite rejection and preview, WebSocket connect and disconnect. DynamoDB simulated. Polly disabled.');
} finally {
  db.close();
  db.closeAllConnections();
}
