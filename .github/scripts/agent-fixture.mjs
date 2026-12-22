import { createServer } from 'node:https';
import { readFileSync, writeFileSync } from 'node:fs';

const [pfx, binary, ready, result] = process.argv.slice(2);
let secret;
createServer({ pfx: readFileSync(pfx), passphrase: 'fixture' }, async (req, res) => {
  if (req.url === '/api/agent/binaries/windows-amd64.exe') return res.end(readFileSync(binary));
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (req.url === '/api/agent/enroll' && body.token === 'b'.repeat(64) && body.secret) {
    secret = body.secret;
    return res.end('{"id":42}');
  }
  if (req.url === '/api/agent/heartbeat' && secret && req.headers.authorization === 'Bearer ' + secret &&
      body.platform === 'windows' && body.load1 === null && body.memoryTotalBytes && body.diskTotalBytes) {
    writeFileSync(result, 'ok');
    return res.end('{"ok":true}');
  }
  console.error('Unexpected fixture request', req.url, { tokenLength: body.token?.length, hasSecret: !!body.secret });
  res.writeHead(400).end();
}).listen(0, '127.0.0.1', function () {
  writeFileSync(ready, String(this.address().port));
});
