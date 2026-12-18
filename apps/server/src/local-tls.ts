import { execFile } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  X509Certificate,
} from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';

/**
 * A certificate authority that belongs to one server and signs only that server's home-network
 * names, so a browser can open the interface at an https address on the local network.
 *
 * Safari and other browsers treat an `http://192.168.x.y` page as insecure: no service worker,
 * no offline copy, no install prompt. Nothing on a home network can get a public certificate
 * for `joes-mac.local`, so the server makes its own authority, the owner trusts it once per
 * device, and every certificate after that is issued here without asking anyone.
 *
 * The authority carries name constraints for `.local`, `localhost`, and the private, link-local,
 * and VPN address ranges. The extension is non-critical, so enforcement is up to each client: a
 * client that enforces it will not accept a forged certificate for a public site even if the
 * authority's key leaks. The key never leaves the data directory and is
 * written owner-only.
 */

const CA_YEARS = 10;
/** Apple refuses server certificates valid for more than 825 days; stay well inside it. */
const LEAF_DAYS = 397;
/** Renew the server certificate when it has this long left. */
const RENEW_DAYS = 30;
const DAY_MS = 86_400_000;

/** Every address range a home network, a VPN, or this computer itself uses. */
const PERMITTED_IP_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['169.254.0.0', 16],
  ['127.0.0.0', 8],
  ['fc00::', 7],
  ['fe80::', 10],
  ['::1', 128],
];
const PERMITTED_DNS = ['local', 'localhost'];

export interface LocalTlsMaterial {
  /** PEM private key for the server certificate. */
  key: string;
  /** PEM server certificate followed by the authority, as a TLS server sends it. */
  cert: string;
  /** The authority certificate in DER, what a device is asked to trust. */
  authorityDer: Buffer;
  /** SHA-256 of the authority certificate, upper-case hex with colons, as Apple shows it. */
  authorityFingerprint: string;
  authorityName: string;
  /** True when the stored authority could not be used and a new one was made this call. */
  authorityReplaced: boolean;
  /**
   * Why the stored authority was set aside: its files could not be used, or it had expired.
   * Null when the stored authority was used or none existed yet.
   */
  authorityReplacement: AuthorityReplacement;
  /** DNS names and addresses the server certificate covers. */
  names: string[];
}

export type AuthorityReplacement = 'unusable' | 'expired' | null;

export interface LocalNames {
  dns: string[];
  ips: string[];
}

/** The names a device on the home network can reach this computer by. */
export async function localNames(): Promise<LocalNames> {
  const dns = new Set<string>(['localhost']);
  const short = hostname().split('.')[0]?.toLowerCase();
  if (short && validLabel(short)) dns.add(`${short}.local`);
  const bonjour = await macLocalHostName();
  if (bonjour) dns.add(`${bonjour}.local`);
  const ips = new Set<string>(['127.0.0.1', '::1']);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      const address = entry.address.split('%')[0] ?? '';
      if (isIP(address) && permittedAddress(address)) ips.add(address);
    }
  }
  return { dns: [...dns].sort(), ips: [...ips].sort() };
}

function validLabel(label: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
}

/** macOS answers Bonjour for LocalHostName, which can differ from the hostname. */
function macLocalHostName(): Promise<string | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 2000 }, (error, out) => {
      const name = String(out ?? '')
        .trim()
        .toLowerCase();
      resolve(!error && validLabel(name) ? name : null);
    });
  });
}

export function permittedAddress(address: string): boolean {
  const bytes = ipBytes(address);
  if (!bytes) return false;
  return PERMITTED_IP_RANGES.some(([base, prefix]) => {
    const range = ipBytes(base);
    if (!range || range.length !== bytes.length) return false;
    return inRange(bytes, range, prefix);
  });
}

function inRange(address: Buffer, base: Buffer, prefix: number): boolean {
  for (let bit = 0; bit < prefix; bit += 1) {
    const byte = bit >> 3;
    const mask = 0x80 >> (bit & 7);
    if (((address[byte] ?? 0) & mask) !== ((base[byte] ?? 0) & mask)) return false;
  }
  return true;
}

function ipBytes(address: string): Buffer | null {
  const family = isIP(address);
  if (family === 4) return Buffer.from(address.split('.').map(Number));
  if (family !== 6) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) return ipBytes(mapped[1]);
  const [head = '', tail = ''] = address.split('::');
  const parse = (part: string) => (part ? part.split(':').map((group) => parseInt(group, 16)) : []);
  const front = parse(head);
  const back = address.includes('::') ? parse(tail) : [];
  const groups = [...front, ...new Array(8 - front.length - back.length).fill(0), ...back];
  if (groups.length !== 8) return null;
  const out = Buffer.alloc(16);
  for (const [index, group] of groups.entries()) out.writeUInt16BE(group, index * 2);
  return out;
}

/**
 * Loads this server's authority and server certificate from `<dataDir>/tls`, creating the
 * authority on first use and reissuing the server certificate when its names change or it is
 * close to expiring. The authority is replaced only when its files cannot be used or it has
 * expired, because a new one has to be trusted again on every device; the old files are set
 * aside as `.bak`, never deleted.
 */
export async function ensureLocalTls(
  dataDir: string,
  label: string,
  names: LocalNames,
  now = new Date(),
): Promise<LocalTlsMaterial> {
  const directory = join(dataDir, 'tls');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const authority = await loadOrCreateAuthority(directory, label, now);
  const wanted = [...names.dns.map((name) => `DNS:${name}`), ...names.ips.map((ip) => `IP:${ip}`)];
  const stored = await readPair(directory, 'server');
  let leaf: Pair | null = stored.status === 'ok' ? stored : null;
  if (!leaf || !leafStillGood(leaf.cert, authority.cert, wanted, now)) {
    leaf = issueServerCertificate(authority, names, now);
    await writePair(directory, 'server', leaf.keyPem, leaf.cert.toString());
  }
  return {
    key: leaf.keyPem,
    cert: `${leaf.cert.toString().trim()}\n${authority.cert.toString().trim()}\n`,
    authorityDer: authority.cert.raw,
    authorityFingerprint: authority.cert.fingerprint256,
    authorityName: authority.name,
    authorityReplaced: authority.replaced !== null,
    authorityReplacement: authority.replaced,
    names: wanted.map((name) => name.replace(/^(?:DNS|IP):/, '')),
  };
}

interface Pair {
  keyPem: string;
  key: KeyObject;
  cert: X509Certificate;
}

interface Authority extends Pair {
  name: string;
  /** Why stored authority files were set aside and a new authority was made, or null. */
  replaced: AuthorityReplacement;
}

/** Why a stored pair could not be used: absent, or present but not a matching key and certificate. */
type PairState = { status: 'missing' } | { status: 'unusable' } | ({ status: 'ok' } & Pair);

/**
 * Reads a key and certificate. Only both files being absent counts as missing (a first start);
 * one file without the other is unusable, so the survivor is set aside rather than overwritten.
 * Any other read error (permissions, too many open files) is thrown, so a passing fault never
 * looks like a first start and never replaces an authority that devices already trust.
 */
async function readPair(directory: string, name: string): Promise<PairState> {
  const [keyPem, certPem] = await Promise.all([
    readIfPresent(join(directory, `${name}-key.pem`)),
    readIfPresent(join(directory, `${name}.pem`)),
  ]);
  if (keyPem === null && certPem === null) return { status: 'missing' };
  if (keyPem === null || certPem === null) return { status: 'unusable' };
  try {
    const key = createPrivateKey(keyPem);
    const cert = new X509Certificate(certPem);
    if (!cert.checkPrivateKey(key)) return { status: 'unusable' };
    return { status: 'ok', keyPem, key, cert };
  } catch {
    return { status: 'unusable' };
  }
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writePair(directory: string, name: string, keyPem: string, certPem: string) {
  // Write the certificate last: a reader that sees a new certificate also sees its key.
  await writeAtomic(join(directory, `${name}-key.pem`), keyPem, 0o600);
  await writeAtomic(join(directory, `${name}.pem`), certPem, 0o644);
}

async function writeAtomic(path: string, contents: string, mode: number) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, contents, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

async function loadOrCreateAuthority(
  directory: string,
  label: string,
  now: Date,
): Promise<Authority> {
  const existing = await readPair(directory, 'authority');
  const expired = existing.status === 'ok' && Date.parse(existing.cert.validTo) <= now.getTime();
  if (existing.status === 'ok' && existing.cert.ca && !expired) {
    // A certificate that is not valid yet is still reused: that means this computer's clock is
    // behind, and replacing a trusted authority over a clock that has not synced yet would make
    // every device trust again for nothing. It starts working once the clock is right.
    return { ...existing, name: commonName(existing.cert), replaced: null };
  }
  // Files that are there but unusable or expired are kept aside, never overwritten, so an owner
  // can put them back; the caller logs that devices must trust the new authority.
  const replaced: AuthorityReplacement =
    existing.status === 'missing' ? null : expired ? 'expired' : 'unusable';
  if (replaced) await setAside(directory, 'authority', now);
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = `${cleanLabel(label)} local authority ${randomBytes(3).toString('hex')}`;
  const subject = distinguishedName(name);
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const keyId = keyIdentifier(spki);
  const notAfter = new Date(now);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + CA_YEARS);
  const der = signCertificate({
    issuer: subject,
    subject,
    spki,
    notBefore: new Date(now.getTime() - DAY_MS),
    notAfter,
    extensions: [
      extension(OID.basicConstraints, true, sequence(boolean(true), integer(Buffer.from([0])))),
      extension(OID.keyUsage, true, keyUsage({ keyCertSign: true, cRLSign: true })),
      extension(OID.subjectKeyIdentifier, false, octetString(keyId)),
      // Non-critical so a client that does not understand constraints still accepts the chain.
      // Enforcement is therefore up to the client; see docs/operations/secure-address.md.
      extension(OID.nameConstraints, false, nameConstraints()),
    ],
    signer: privateKey,
  });
  const cert = new X509Certificate(der);
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  await writePair(directory, 'authority', keyPem, cert.toString());
  return { keyPem, key: privateKey, cert, name, replaced };
}

async function setAside(directory: string, name: string, now: Date) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  for (const file of [`${name}-key.pem`, `${name}.pem`]) {
    try {
      await rename(join(directory, file), join(directory, `${file}.${stamp}.bak`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function cleanLabel(label: string): string {
  const cleaned = label.replace(/[^\p{L}\p{N} ._-]/gu, '').trim();
  return (cleaned || 'Emulation Server').slice(0, 40);
}

function commonName(cert: X509Certificate): string {
  return /CN=([^\n]+)/.exec(cert.subject)?.[1] ?? 'Emulation Server local authority';
}

function leafStillGood(
  cert: X509Certificate,
  authority: X509Certificate,
  wanted: string[],
  now: Date,
): boolean {
  if (!cert.verify(authority.publicKey)) return false;
  // A clock set back past the leaf's backdating would otherwise keep a not-yet-valid leaf in use.
  if (new Date(cert.validFrom).getTime() > now.getTime()) return false;
  if (new Date(cert.validTo).getTime() - now.getTime() < RENEW_DAYS * DAY_MS) return false;
  const have = (cert.subjectAltName ?? '')
    .split(', ')
    .map((entry) => entry.replace(/^IP Address:/, 'IP:'))
    .map((entry) => (entry.startsWith('IP:') ? `IP:${normalizeIp(entry.slice(3))}` : entry));
  return (
    have.length === wanted.length &&
    wanted.every((name) =>
      have.includes(name.startsWith('IP:') ? `IP:${normalizeIp(name.slice(3))}` : name),
    )
  );
}

function normalizeIp(address: string): string {
  const bytes = ipBytes(address);
  return bytes ? bytes.toString('hex') : address.toLowerCase();
}

function issueServerCertificate(authority: Authority, names: LocalNames, now: Date): Pair {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const primary = names.dns.find((name) => name.endsWith('.local')) ?? names.dns[0] ?? 'localhost';
  const authorityId = keyIdentifier(
    authority.cert.publicKey.export({ type: 'spki', format: 'der' }),
  );
  const altNames = [
    ...names.dns.map((name) => tagged(0x82, Buffer.from(name, 'ascii'))),
    ...names.ips.flatMap((ip) => {
      const bytes = ipBytes(ip);
      return bytes ? [tagged(0x87, bytes)] : [];
    }),
  ];
  const der = signCertificate({
    issuer: issuerOf(authority.cert),
    subject: distinguishedName(primary),
    spki,
    notBefore: new Date(now.getTime() - DAY_MS),
    notAfter: new Date(now.getTime() + LEAF_DAYS * DAY_MS),
    extensions: [
      extension(OID.basicConstraints, true, sequence()),
      extension(OID.keyUsage, true, keyUsage({ digitalSignature: true })),
      extension(OID.extKeyUsage, false, sequence(oid(OID.serverAuth))),
      extension(OID.subjectKeyIdentifier, false, octetString(keyIdentifier(spki))),
      extension(OID.authorityKeyIdentifier, false, sequence(tagged(0x80, authorityId))),
      extension(OID.subjectAltName, false, sequence(...altNames)),
    ],
    signer: authority.key,
  });
  return {
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    key: privateKey,
    cert: new X509Certificate(der),
  };
}

/** The authority's subject, byte for byte, so issuer and subject match exactly. */
function issuerOf(cert: X509Certificate): Buffer {
  const tbs = children(children(cert.raw)[0] ?? Buffer.alloc(0));
  // version, serial, signature algorithm, issuer, validity, subject
  const subject = tbs[5];
  if (!subject) throw new Error('Authority certificate is malformed');
  return subject;
}

function keyIdentifier(spki: Buffer): Buffer {
  return createHash('sha1').update(spki).digest();
}

/** Builds the iOS and macOS configuration profile that installs the authority. */
export function authorityProfile(material: LocalTlsMaterial, serverId: string): string {
  const uuid = (seed: string) => {
    const hex = createHash('sha256').update(seed).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`.toUpperCase();
  };
  const xmlText = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const name = xmlText(material.authorityName);
  const id = `org.provenance-emu.ecs.${serverId}`;
  const data = material.authorityDer.toString('base64').replace(/(.{64})/g, '$1\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key>
      <string>emulation-server-authority.cer</string>
      <key>PayloadContent</key>
      <data>
${data}
      </data>
      <key>PayloadDescription</key>
      <string>Lets this device open the Emulation Server at a secure home-network address.</string>
      <key>PayloadDisplayName</key>
      <string>${name}</string>
      <key>PayloadIdentifier</key>
      <string>${id}.authority</string>
      <key>PayloadType</key>
      <string>com.apple.security.root</string>
      <key>PayloadUUID</key>
      <string>${uuid(`${id}.authority.${material.authorityFingerprint}`)}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Trusts certificates this Emulation Server issues for its .local names and home-network addresses. The authority is limited to those names on devices that enforce name constraints.</string>
  <key>PayloadDisplayName</key>
  <string>${name}</string>
  <key>PayloadIdentifier</key>
  <string>${id}</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${uuid(`${id}.${material.authorityFingerprint}`)}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

// ---------------------------------------------------------------------------------------------
// Minimal DER encoding: just enough to write an X.509 v3 certificate. Node can parse and verify
// certificates but not create them, and a certificate library would be the only dependency
// in the server that holds a signing key.

const OID = {
  ecPublicKey: '1.2.840.10045.2.1',
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  subjectKeyIdentifier: '2.5.29.14',
  authorityKeyIdentifier: '2.5.29.35',
  subjectAltName: '2.5.29.17',
  nameConstraints: '2.5.29.30',
  serverAuth: '1.3.6.1.5.5.7.3.1',
} as const;

function length(size: number): Buffer {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tagged(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

function sequence(...items: Buffer[]): Buffer {
  return tagged(0x30, Buffer.concat(items));
}

function set(...items: Buffer[]): Buffer {
  return tagged(0x31, Buffer.concat(items));
}

function integer(value: Buffer): Buffer {
  let bytes = value;
  while (bytes.length > 1 && bytes[0] === 0 && ((bytes[1] ?? 0) & 0x80) === 0)
    bytes = bytes.subarray(1);
  if ((bytes[0] ?? 0) & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return tagged(0x02, bytes);
}

function boolean(value: boolean): Buffer {
  return tagged(0x01, Buffer.from([value ? 0xff : 0x00]));
}

function octetString(value: Buffer): Buffer {
  return tagged(0x04, value);
}

function bitString(value: Buffer, unused = 0): Buffer {
  return tagged(0x03, Buffer.concat([Buffer.from([unused]), value]));
}

function oid(value: string): Buffer {
  const parts = value.split('.').map(Number);
  const bytes = [40 * (parts[0] ?? 0) + (parts[1] ?? 0)];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    for (let rest = part >> 7; rest > 0; rest >>= 7) chunk.unshift((rest & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tagged(0x06, Buffer.from(bytes));
}

function utf8(value: string): Buffer {
  return tagged(0x0c, Buffer.from(value, 'utf8'));
}

function time(date: Date): Buffer {
  const iso = date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  // UTCTime through 2049, GeneralizedTime after, as RFC 5280 requires.
  return date.getUTCFullYear() < 2050
    ? tagged(0x17, Buffer.from(`${iso.slice(2)}Z`, 'ascii'))
    : tagged(0x18, Buffer.from(`${iso}Z`, 'ascii'));
}

function distinguishedName(name: string): Buffer {
  return sequence(
    set(sequence(oid(OID.organization), utf8('Emulation Server'))),
    set(sequence(oid(OID.commonName), utf8(name.slice(0, 64)))),
  );
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return sequence(oid(id), ...(critical ? [boolean(true)] : []), octetString(value));
}

function keyUsage(bits: {
  digitalSignature?: boolean;
  keyCertSign?: boolean;
  cRLSign?: boolean;
}): Buffer {
  // digitalSignature is bit 0, keyCertSign bit 5, cRLSign bit 6; DER drops trailing zero bits.
  let byte = 0;
  if (bits.digitalSignature) byte |= 0x80;
  if (bits.keyCertSign) byte |= 0x04;
  if (bits.cRLSign) byte |= 0x02;
  let unused = 0;
  while (unused < 7 && (byte & (1 << unused)) === 0) unused += 1;
  return bitString(Buffer.from([byte]), unused);
}

function nameConstraints(): Buffer {
  const subtrees = [
    ...PERMITTED_DNS.map((name) => sequence(tagged(0x82, Buffer.from(name, 'ascii')))),
    ...PERMITTED_IP_RANGES.map(([base, prefix]) => {
      const address = ipBytes(base) as Buffer;
      const mask = Buffer.alloc(address.length);
      for (let bit = 0; bit < prefix; bit += 1) {
        const index = bit >> 3;
        mask[index] = (mask[index] ?? 0) | (0x80 >> (bit & 7));
      }
      return sequence(tagged(0x87, Buffer.concat([address, mask])));
    }),
  ];
  // permittedSubtrees [0] IMPLICIT
  return sequence(tagged(0xa0, Buffer.concat(subtrees)));
}

function signCertificate(input: {
  issuer: Buffer;
  subject: Buffer;
  spki: Buffer;
  notBefore: Date;
  notAfter: Date;
  extensions: Buffer[];
  signer: KeyObject;
}): Buffer {
  const algorithm = sequence(oid(OID.ecdsaWithSha256));
  const serial = randomBytes(16);
  serial[0] = (serial[0] ?? 0) & 0x7f;
  const tbs = sequence(
    tagged(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    algorithm,
    input.issuer,
    sequence(time(input.notBefore), time(input.notAfter)),
    input.subject,
    input.spki,
    tagged(0xa3, sequence(...input.extensions)),
  );
  const signature = sign('sha256', tbs, { key: input.signer, dsaEncoding: 'der' });
  return sequence(tbs, algorithm, bitString(signature));
}

/** The DER elements inside a constructed element. */
function children(element: Buffer): Buffer[] {
  const header = headerLength(element);
  const body = element.subarray(header.offset, header.offset + header.size);
  const out: Buffer[] = [];
  let at = 0;
  while (at < body.length) {
    const next = headerLength(body.subarray(at));
    out.push(body.subarray(at, at + next.offset + next.size));
    at += next.offset + next.size;
  }
  return out;
}

function headerLength(element: Buffer): { offset: number; size: number } {
  const first = element[1] ?? 0;
  if (first < 0x80) return { offset: 2, size: first };
  const count = first & 0x7f;
  let size = 0;
  for (let index = 0; index < count; index += 1) size = (size << 8) | (element[2 + index] ?? 0);
  return { offset: 2 + count, size };
}
