import { isIPv4 } from 'node:net';

/** HTTPS for browsers on the home network, beside the plain port the apps use. */
export const DEFAULT_HTTPS_PORT = 8443;
/** Used instead when the plain port was moved onto the default HTTPS port. */
export const FALLBACK_HTTPS_PORT = 8444;

/**
 * The HTTPS address is on by default whenever the server listens on the home network, because
 * a browser there gets no offline copy or install prompt from an http page. It is off on
 * loopback (http://localhost already counts as secure) and behind a public TLS proxy, which owns
 * TLS itself. `--no-https` or `ECS_HTTPS=0` turns it off.
 *
 * A chosen HTTPS port that equals the plain port is a configuration error. The default never
 * collides: when the plain port is 8443, the secure address moves to 8444 rather than failing
 * to bind, because the owner never asked for 8443.
 */
export function selectHttpsPort(input: {
  host: string;
  port: number;
  publicInternet: boolean;
  disabled: boolean;
  explicit: string | undefined;
}): number | null {
  if (input.disabled) return null;
  if (input.explicit === undefined) {
    if (input.publicInternet || isLoopbackHost(input.host)) return null;
    return input.port === DEFAULT_HTTPS_PORT ? FALLBACK_HTTPS_PORT : DEFAULT_HTTPS_PORT;
  }
  const selected = Number(input.explicit);
  if (!Number.isInteger(selected) || selected < 1 || selected > 65535)
    throw new Error('--https-port is invalid');
  if (selected === input.port) throw new Error('--https-port must differ from --port');
  return selected;
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'));
}

/** Opt in to HTTPS on one LAN interface while keeping the main port local. */
export function privateHttpsHost(
  address: string,
  host: string,
  publicInternet: boolean,
  disabled: boolean,
): string {
  if (publicInternet || disabled || !isLoopbackHost(host))
    throw new Error('--https-host requires a loopback HTTP host without --public or --no-https');
  if (!isIPv4(address) || !/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address))
    throw new Error('--https-host requires a private IPv4 address on this computer');
  return address;
}
