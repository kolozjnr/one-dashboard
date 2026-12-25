import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VersionedVault } from '../../common/crypto/versioned-vault';

const KEY_CONTEXT = 'metrispot.payment-gateway.vault.v1';

@Injectable()
export class SecretVaultService {
  private readonly vault: VersionedVault;

  constructor(config: ConfigService) {
    const legacy = config.get<string>('PAYMENT_ENCRYPTION_KEY') || config.getOrThrow<string>('JWT_SECRET');
    this.vault = new VersionedVault(KEY_CONTEXT, {
      v1: config.get<string>('PAYMENT_ENCRYPTION_KEY_V1') || legacy,
      v2: config.get<string>('PAYMENT_ENCRYPTION_KEY_V2'),
    }, config.get<string>('PAYMENT_ENCRYPTION_ACTIVE_VERSION') || 'v1');
  }

  encrypt(plaintext: string): string { return this.vault.encrypt(plaintext); }
  decrypt(payload: string): string { return this.vault.decrypt(payload); }
  open(payload: string | null | undefined): Record<string, string> { return this.vault.open(payload); }
  seal(credentials: Record<string, string>): string { return this.vault.seal(credentials); }
  needsRotation(payload: string | null | undefined): boolean { return this.vault.needsRotation(payload); }
}
