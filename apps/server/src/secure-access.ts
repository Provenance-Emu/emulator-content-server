import { isLoopbackAddress } from '@ecs/auth';
import { DomainError } from '@ecs/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ServerContext } from './context.js';
import { sendProblem } from './http.js';
import { peerAddress } from './local-access.js';
import { authorityProfile } from './local-tls.js';

export const SECURE_PROFILE_PATH = '/setup/secure-access.mobileconfig';
export const SECURE_CERTIFICATE_PATH = '/setup/secure-access.cer';
/** Set by the secure address so the plain one knows this browser already trusts it. */
const SECURE_COOKIE = 'ecs-secure';
const COOKIE_DAYS = 30;

/**
 * The setup downloads for the secure address, and the one redirect that leads a browser to it.
 *
 * Only browser pages under `/ui` are ever redirected, only from the plain port, and only for a
 * browser that has already opened the secure address once under the current authority (it holds
 * the cookie that address sets). `/ui/?plain=1` skips the redirect and clears the cookie. A browser that has never trusted the certificate is never sent to a warning page, and
 * API routes, WebDAV, and every app or third-party client see the plain port exactly as before.
 */
export function registerSecureAccess(app: FastifyInstance, context: ServerContext): void {
  app.addHook('onRequest', async (request, reply) => {
    const secure = context.secureAccess;
    if (!secure || !isInterfaceDocument(request)) return;
    const token = cookieToken(secure.material().authorityFingerprint);
    if (request.protocol === 'https') {
      reply.header(
        'set-cookie',
        `${SECURE_COOKIE}=${token}; Path=/; Max-Age=${COOKIE_DAYS * 86_400}; SameSite=Lax; HttpOnly`,
      );
      return;
    }
    // `?plain=1` stays on the plain address and forgets the secure one, for a device whose
    // trust was removed or that can no longer reach the secure port.
    if (wantsPlain(request)) {
      reply.header('set-cookie', `${SECURE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly`);
      return;
    }
    // The cookie names the authority it was set under, so a browser that trusted an earlier
    // authority is not sent to a certificate it no longer trusts.
    if (secureCookie(request) !== token) return;
    // The server's own computer already counts as secure at http://localhost.
    if (isLoopbackAddress(peerAddress(request))) return;
    const host = requestHostname(request);
    if (!host || !secure.material().names.includes(host)) return;
    const authority = host.includes(':') ? `[${host}]` : host;
    return reply.redirect(`https://${authority}:${secure.port}${request.url}`, 307);
  });

  const unavailable = (request: FastifyRequest, reply: FastifyReply) =>
    sendProblem(
      reply,
      new DomainError('not-found', 404, 'This server has no secure address'),
      request,
    );

  app.get(SECURE_PROFILE_PATH, async (request, reply) => {
    const secure = context.secureAccess;
    if (!secure) return unavailable(request, reply);
    return reply
      .type('application/x-apple-aspen-config')
      .header('content-disposition', 'attachment; filename="emulation-server.mobileconfig"')
      .header('cache-control', 'no-store')
      .send(authorityProfile(secure.material(), context.catalog.server().serverId));
  });

  app.get(SECURE_CERTIFICATE_PATH, async (request, reply) => {
    const secure = context.secureAccess;
    if (!secure) return unavailable(request, reply);
    return reply
      .type('application/pkix-cert')
      .header('content-disposition', 'attachment; filename="emulation-server.cer"')
      .header('cache-control', 'no-store')
      .send(secure.material().authorityDer);
  });
}

function isInterfaceDocument(request: FastifyRequest): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const path = (request.raw.url ?? request.url).split('?', 1)[0] ?? '';
  if (path !== '/ui' && path !== '/ui/' && path !== '/ui/index.html') return false;
  const mode = request.headers['sec-fetch-mode'];
  if (typeof mode === 'string') return mode === 'navigate';
  const accept = request.headers.accept;
  return typeof accept === 'string' && accept.includes('text/html');
}

/** A short, non-secret label for the current authority: the start of its fingerprint. */
export function cookieToken(fingerprint: string): string {
  return fingerprint.replace(/:/g, '').slice(0, 16).toLowerCase();
}

function secureCookie(request: FastifyRequest): string | null {
  const cookie = request.headers.cookie;
  if (typeof cookie !== 'string') return null;
  for (const part of cookie.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === SECURE_COOKIE) return value.join('=');
  }
  return null;
}

function wantsPlain(request: FastifyRequest): boolean {
  const query = (request.raw.url ?? request.url).split('?')[1] ?? '';
  return new URLSearchParams(query).get('plain') === '1';
}

function requestHostname(request: FastifyRequest): string | null {
  const header = request.headers.host;
  if (typeof header !== 'string' || header.length > 255) return null;
  try {
    const hostname = new URL(`http://${header}`).hostname.toLowerCase();
    return hostname.replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}
