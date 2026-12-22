import { createServer } from 'node:https';
import { readFileSync, writeFileSync } from 'node:fs';

const [pfx, binary, ready, result] = process.argv.slice(2);
let secret, initialSample;
const auditID = '80808080-1234-4789-abcd-000000000001';
createServer({ pfx: readFileSync(pfx), passphrase: 'fixture' }, async (req, res) => {
  if (req.url === '/api/agent/binaries/windows-amd64.exe') return res.end(readFileSync(binary));
  if (req.url === '/api/agent/install.ps1') return res.end(readFileSync('install.ps1'));
  // Simulate a proxy without WebSocket support. Windows must still report and run audits over HTTPS.
  if (req.method === 'GET' && req.url === '/api/agent/ws') return res.writeHead(426, {Connection:'close'}).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (req.url === '/api/agent/enroll' && body.token === 'b'.repeat(64) && body.secret) {
    secret = body.secret;
    return res.end('{"id":42}');
  }
  if (req.url === '/api/agent/heartbeat' && secret && req.headers.authorization === 'Bearer ' + secret &&
      body.platform === 'windows' && body.load1 === null && body.memoryTotalBytes && body.diskTotalBytes) {
    if (body.sirena) {
      const reading = body.sirena;
      if (reading.enabled && reading.sampledAt > Date.now() - 60000 && reading.windowMinutes === 15 &&
          typeof reading.rdp === 'boolean' &&
          ['firewall','defender','tamperProtection','secureBoot','uac','nla'].every(key => typeof reading[key] === 'boolean' || reading[key] === null) &&
          ['failedLogons','threats','lockouts','logClears'].every(key => reading[key] === null ||
            (Number.isInteger(reading[key]) && reading[key] >= 0 && reading[key] <= 1000))) {
        if (!initialSample) {
          initialSample = reading.sampledAt;
          return res.end(JSON.stringify({ok:true,desired:{revision:1,intervalSeconds:10,sirena:true,
            sirenaJob:{id:auditID,action:'audit',expiresAt:Date.now()+60000}}}));
        }
        if (reading.sampledAt > initialSample && reading.job?.id === auditID && reading.job.state === 'succeeded' &&
            typeof reading.response === 'boolean' && body.update?.release === 'v0.3.46') {
          writeFileSync(result + '.sirena', 'ok');
        }
      }
      return res.end(JSON.stringify({ok:true, desired:{revision:1,intervalSeconds:10,sirena:true}}));
    }
    writeFileSync(result, 'ok');
    return res.end('{"ok":true}');
  }
  console.error('Unexpected fixture request', req.url, { tokenLength: body.token?.length, hasSecret: !!body.secret });
  res.writeHead(400).end();
}).listen(0, '127.0.0.1', function () {
  writeFileSync(ready, String(this.address().port));
});
