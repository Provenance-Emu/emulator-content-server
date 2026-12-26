import assert from 'node:assert/strict';
import test from 'node:test';
import { assertPublicTxt, buildDiscoveryTxt } from '../src/txt.js';

test('discovery records expose only public server coordinates', () => {
  const txt = buildDiscoveryTxt({
    serverId: '11111111-1111-4111-8111-111111111111',
    displayName: 'Living Room',
    tls: false,
    pairing: true,
  });
  assertPublicTxt(txt);
  assert.equal(txt.v, '1');
  assert.equal(txt.pair, '1');
  assert.throws(() => assertPublicTxt({ ...txt, token: 'secret' }));
});

test('the secure listener is advertised separately from the legacy HTTP endpoint', () => {
  const input = {
    serverId: '11111111-1111-4111-8111-111111111111',
    displayName: 'Living Room',
    tls: false,
    pairing: true,
  };
  const txt = buildDiscoveryTxt({ ...input, secureAddress: { name: '192.168.1.156', port: 8443 } });
  assertPublicTxt(txt);
  assert.equal(txt.tls, '0');
  assert.equal(txt.https, '8443');
  assert.equal(txt.httpsHost, '192.168.1.156');
  assert.equal(buildDiscoveryTxt(input).https, undefined);
  const longName = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(60)].join('.');
  const fallback = buildDiscoveryTxt({ ...input, secureAddress: { name: longName, port: 8443 } });
  assert.equal(fallback.httpsHost, undefined);
  assert.equal(fallback.https, undefined);
  assert.throws(() =>
    buildDiscoveryTxt({ ...input, secureAddress: { name: 'studio.local', port: 0 } }),
  );
});
