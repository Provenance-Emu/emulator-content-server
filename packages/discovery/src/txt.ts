export const SERVICE_TYPE = 'pvcontent';
export const SERVICE_PROTOCOL = 'tcp';

const ALLOWED_KEYS = new Set(['id', 'v', 'tls', 'pair', 'name', 'https', 'httpsHost']);

export interface DiscoveryTxt {
  id: string;
  v: '1';
  tls: '0' | '1';
  pair: '0' | '1';
  name: string;
  https?: string;
  httpsHost?: string;
}

export function buildDiscoveryTxt(input: {
  serverId: string;
  displayName: string;
  tls: boolean;
  pairing: boolean;
  secureAddress?: { name: string; port: number };
}): DiscoveryTxt {
  if (!/^[0-9a-f-]{36}$/i.test(input.serverId)) {
    throw new Error('Discovery server id must be a UUID');
  }
  const name = input.displayName.trim();
  if (name.length < 1 || name.length > 63) throw new Error('Display name must be 1-63 characters');
  const secure = input.secureAddress;
  if (
    secure &&
    (!Number.isInteger(secure.port) ||
      secure.port < 1 ||
      secure.port > 65535 ||
      !/^[a-zA-Z0-9.:-]{1,253}$/.test(secure.name))
  )
    throw new Error('Invalid secure discovery address');
  return {
    id: input.serverId,
    v: '1',
    tls: input.tls ? '1' : '0',
    pair: input.pairing ? '1' : '0',
    name,
    // Each Bonjour TXT string, including its key, fits in 255 bytes (ASCII here).
    ...(secure && secure.name.length + 'httpsHost='.length <= 255
      ? { https: String(secure.port), httpsHost: secure.name }
      : {}),
  };
}

export function assertPublicTxt(record: object): void {
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error(`Discovery TXT key ${key} is not public`);
  }
}
