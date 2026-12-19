import { createServer, type Server } from 'node:https';
import type { FastifyInstance } from 'fastify';
import { ensureLocalTls, type LocalTlsMaterial, localNames } from './local-tls.js';

/** How often to look for a new home-network address and reissue the certificate for it. */
const REFRESH_MS = 10 * 60_000;

export interface SecureListener {
  port: number;
  /** Addresses this listener can actually serve, limited to its bound interface. */
  names(): string[];
  material(): LocalTlsMaterial;
  close(): Promise<void>;
}

/**
 * Serves the same application over HTTPS on a second port, with a certificate from this server's
 * own local authority (see `local-tls.ts`).
 *
 * The plain HTTP port is untouched: Provenance, iCube, iFly and third-party clients keep talking
 * to it exactly as before. This listener exists for browsers, which give an `http` page on the
 * home network no service worker, no offline copy, and no install prompt.
 *
 * Returns null when the port cannot be bound or a certificate cannot be made. A secure address is
 * an extra; it must never keep the content server from starting.
 */
export async function holdSecureListener(
  app: FastifyInstance,
  options: { dataDir: string; label: string; host: string; port: number },
): Promise<SecureListener | null> {
  let material: LocalTlsMaterial;
  try {
    material = await ensureLocalTls(options.dataDir, options.label, await localNames());
  } catch (error) {
    app.log.warn({ err: error }, 'Secure address unavailable: could not prepare a certificate');
    return null;
  }
  warnIfReplaced(app, material);
  const main = app.server;
  const secure: Server = createServer({ key: material.key, cert: material.cert });
  secure.keepAliveTimeout = main.keepAliveTimeout;
  secure.headersTimeout = main.headersTimeout;
  secure.requestTimeout = main.requestTimeout;
  secure.timeout = main.timeout;
  // Everything a connection can ask for is answered by the one application.
  for (const event of ['request', 'upgrade', 'checkContinue', 'checkExpectation', 'clientError'])
    secure.on(event, (...args: unknown[]) => main.emit(event, ...args));
  // A failed handshake is a browser that does not trust the certificate yet; nothing to log.
  secure.on('tlsClientError', () => {});
  const bound = await new Promise<boolean>((resolve) => {
    secure.once('error', (error) => {
      app.log.warn({ err: error }, bindFailure(options.port, error));
      resolve(false);
    });
    secure.listen(options.port, options.host, () => {
      secure.removeAllListeners('error');
      secure.on('error', () => {});
      resolve(true);
    });
  });
  if (!bound) return null;
  const port = (secure.address() as { port: number }).port;
  let refreshing = false;
  const timer = setInterval(() => {
    if (refreshing) return;
    refreshing = true;
    void localNames()
      .then((names) => ensureLocalTls(options.dataDir, options.label, names))
      .then((next) => {
        warnIfReplaced(app, next);
        if (next.cert === material.cert) return;
        material = next;
        secure.setSecureContext({ key: next.key, cert: next.cert });
        app.log.info('Secure address certificate reissued for new network names');
      })
      .catch((error: unknown) => app.log.warn({ err: error }, 'Could not refresh certificate'))
      .finally(() => {
        refreshing = false;
      });
  }, REFRESH_MS);
  timer.unref();
  return {
    port,
    names: () => {
      const host = options.host.replace(/^\[|\]$/g, '').toLowerCase();
      return material.names.includes(host) ? [host] : material.names;
    },
    material: () => material,
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        secure.close(() => resolve());
        secure.closeAllConnections();
      }),
  };
}

/**
 * The covered name to tell people to open, and a few others to try if it does not open. Most
 * likely to be reachable first: the address the listener was bound to when it is one, then
 * home-network IPv4, IPv6, `.local` names, and self-assigned addresses last (never offered as
 * alternatives). The `.local` name is made from this computer's hostname, and a device that
 * reaches the server another way (a DNS alias, an address Docker publishes) may not resolve it, so
 * it never comes before an address the server holds.
 */
export function secureAddressNames(
  names: readonly string[],
  boundHost?: string,
): { name: string; alternatives: string[] } {
  const loopback = (value: string) =>
    value === 'localhost' || value === '::1' || value.startsWith('127.');
  const linkLocal = (value: string) => value.startsWith('169.254.') || /^fe[89ab]/i.test(value);
  // A listener on loopback answers nothing else.
  if (boundHost && loopback(boundHost)) return { name: 'localhost', alternatives: [] };
  const rank = (value: string) => {
    if (value === boundHost) return -1;
    if (linkLocal(value)) return value.includes(':') ? 4 : 3;
    if (value.endsWith('.local')) return 2;
    return value.includes(':') ? 1 : /^[0-9.]+$/.test(value) ? 0 : 2;
  };
  const [name = 'localhost', ...rest] = names
    .filter((value) => !loopback(value))
    .map((value, index) => ({ value, index }))
    .sort((a, b) => rank(a.value) - rank(b.value) || a.index - b.index)
    .map(({ value }) => value);
  return { name, alternatives: rest.filter((value) => !linkLocal(value)).slice(0, 3) };
}

/** Says "in use" only when it is; any other failure names its code (EACCES, EADDRNOTAVAIL). */
export function bindFailure(port: number, error: NodeJS.ErrnoException): string {
  if (error.code === 'EADDRINUSE') return `Secure address unavailable: port ${port} is in use`;
  return `Secure address unavailable: could not listen on port ${port}${error.code ? ` (${error.code})` : ''}`;
}

function warnIfReplaced(app: FastifyInstance, material: LocalTlsMaterial) {
  if (!material.authorityReplacement) return;
  const why =
    material.authorityReplacement === 'expired'
      ? 'the stored local authority has expired'
      : 'the stored local authority could not be used';
  app.log.warn(
    `Secure address: ${why}, so it was set aside as .bak files in the tls folder and a new one was made. Devices must trust the new authority again.`,
  );
}
