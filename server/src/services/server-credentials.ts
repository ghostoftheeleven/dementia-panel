import { db } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { decryptSecret } from './secrets.service.js';
import type { SshCredentials } from './ssh.service.js';

export type ServerCredentialsInput = Pick<
  ServerRow,
  'id' | 'host' | 'ssh_port' | 'ssh_user' | 'ssh_password' | 'ssh_key' | 'host_key'
>;

export function getServerCredentials(server: ServerCredentialsInput): SshCredentials {
  return {
    host: server.host,
    port: server.ssh_port,
    username: server.ssh_user,
    password: decryptSecret(server.ssh_password),
    privateKey: decryptSecret(server.ssh_key),
    hostKey: server.host_key,
    onNewHostKey: (fingerprint) => {
      db.prepare('UPDATE servers SET host_key = ? WHERE id = ? AND host_key IS NULL').run(fingerprint, server.id);
    },
  };
}
