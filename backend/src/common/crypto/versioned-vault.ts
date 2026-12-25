import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

type KeyMaterial = Record<string, string | undefined>;

/** AES-256-GCM envelope with explicit key versions for gradual secret rotation. */
export class VersionedVault {
  private readonly keys = new Map<string, Buffer>();

  constructor(private readonly context: string, materials: KeyMaterial, private readonly activeVersion: string) {
    for (const [version, material] of Object.entries(materials)) {
      if (material?.trim()) {
        const salt = version === 'v1' ? context : `${context}.${version}`;
        this.keys.set(version, scryptSync(material.trim(), salt, 32));
      }
    }
    if (!this.keys.has(activeVersion)) throw new Error(`Encryption key ${activeVersion} is not configured for ${context}`);
  }

  encrypt(plaintext: string): string {
    const key = this.keys.get(this.activeVersion)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return `${this.activeVersion}:${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${ciphertext.toString('base64')}`;
  }

  decrypt(payload: string): string {
    const separator = payload.indexOf(':');
    if (separator <= 0) throw new Error('Malformed encrypted envelope');
    const version = payload.slice(0, separator);
    const key = this.keys.get(version);
    if (!key) throw new Error(`Encryption key ${version} is not configured for ${this.context}`);
    const parts = payload.slice(separator + 1).split('.');
    if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('Malformed encrypted envelope');
    const [ivText, tagText, ciphertextText] = parts;
    const iv = Buffer.from(ivText!, 'base64');
    const tag = Buffer.from(tagText!, 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Malformed encrypted envelope');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText!, 'base64')), decipher.final()]).toString('utf8');
  }

  seal(value: Record<string, string>): string { return this.encrypt(JSON.stringify(value)); }

  open(payload: string | null | undefined): Record<string, string> {
    if (!payload) return {};
    try {
      const parsed: unknown = JSON.parse(this.decrypt(payload));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    } catch {
      return {};
    }
  }

  needsRotation(payload: string | null | undefined): boolean {
    return Boolean(payload && payload.slice(0, payload.indexOf(':')) !== this.activeVersion);
  }
}
