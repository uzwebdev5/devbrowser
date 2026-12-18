import type { VpnRepository } from '../../../database';
import type { ConnectTarget } from './connection-manager';
import type { CredentialManager } from './credentials';

/** Builds a ConnectTarget from a stored profile; credentials are opened (decrypted) only when a connection is made. */
export class ConnectTargetFactory {
  constructor(
    private readonly repo: VpnRepository,
    private readonly creds: CredentialManager,
  ) {}

  load(id: string): ConnectTarget | undefined {
    const row = this.repo.get(id);
    if (!row) return undefined;
    return {
      id: row.id,
      label: row.name,
      entry: row.systemEntryName,
      server: row.serverAddress,
      protocol: row.protocol,
      openCredentials: async () => {
        if (!row.usernameEnc || !row.secretEnc) throw new Error('No stored credentials');
        return this.creds.open({ usernameEnc: row.usernameEnc, secretEnc: row.secretEnc });
      },
    };
  }
}
