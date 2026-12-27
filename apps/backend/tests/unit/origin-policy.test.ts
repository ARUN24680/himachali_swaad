import { describe, expect, it } from 'vitest';
import { createOriginMatcher, isPrivateNetworkHostname, isPrivateNetworkOrigin } from '../../src/utils/origin-policy';

const EXPLICIT = ['http://localhost:3000', 'https://pahadikhatki.in'];

describe('origin policy — explicit APP_ORIGINS', () => {
  const match = createOriginMatcher(EXPLICIT);

  it('allows listed origins exactly and nothing else', () => {
    expect(match('http://localhost:3000')).toBe(true);
    expect(match('https://pahadikhatki.in')).toBe(true);
    expect(match('http://localhost:3001')).toBe(false);
    expect(match('https://pahadikhatki.in.evil.com')).toBe(false);
  });

  it('does not auto-allow LAN origins when the allowance is off (production / test)', () => {
    expect(match('http://192.168.1.9:3000')).toBe(false);
    expect(match('http://127.0.0.1:3000')).toBe(false);
    expect(createOriginMatcher(EXPLICIT, { allowPrivateNetwork: false })('http://10.0.0.5:3000')).toBe(false);
  });

  it('rejects a missing, empty or null origin', () => {
    expect(match(undefined)).toBe(false);
    expect(match('')).toBe(false);
    expect(match('null')).toBe(false);
  });
});

describe('origin policy — dev LAN allowance', () => {
  const match = createOriginMatcher(EXPLICIT, { allowPrivateNetwork: true });

  it('allows loopback and RFC 1918 hosts on any port, http or https', () => {
    for (const origin of [
      'http://192.168.1.9:3000',
      'http://192.168.88.14:5173',
      'https://192.168.1.11:8443',
      'http://192.168.0.1',
      'http://10.0.0.1:3000',
      'http://10.255.255.255:3001',
      'http://172.16.0.1:3000',
      'http://172.31.255.254:3000',
      'http://127.0.0.1:5174',
      'http://127.10.20.30:3000',
      'http://localhost:9999',
      'http://[::1]:3000',
    ]) {
      expect(match(origin), origin).toBe(true);
    }
  });

  it('still allows the explicit list', () => {
    expect(match('https://pahadikhatki.in')).toBe(true);
  });

  it('rejects public IPs just outside the private ranges', () => {
    for (const origin of [
      'http://11.0.0.1:3000',
      'http://9.255.255.255:3000',
      'http://172.32.0.1:3000',
      'http://172.15.255.255:3000',
      'http://192.169.1.9:3000',
      'http://193.168.1.9:3000',
      'http://128.0.0.1:3000',
      'http://8.8.8.8',
    ]) {
      expect(match(origin), origin).toBe(false);
    }
  });

  it('rejects lookalike hosts and non-origin strings', () => {
    for (const origin of [
      'http://192.168.1.9.evil.com',
      'http://192.168.1.9.evil.com:3000',
      'http://192.168.1.9@evil.com',
      'http://user:pw@192.168.1.9:3000', // userinfo is never part of an Origin header
      'http://evil.com/?192.168.1.9',
      'http://evil.com#192.168.1.9',
      'http://192.168.1.9:3000/',
      'http://192.168.1.9:3000/path',
      'http://localhost.evil.com',
      'http://evil-localhost',
      'http://0xc0.168.1.9', // non-canonical IPv4 spelling (URL would normalise it)
      'http://192.168.1.9:3000 ',
      ' http://192.168.1.9:3000',
      '192.168.1.9:3000',
      'ftp://192.168.1.9',
      'file://192.168.1.9',
      'ws://192.168.1.9:3000',
      'null',
      'http://',
      'not a url',
      'http://[::2]:3000',
      'http://[::ffff:192.168.1.9]:3000',
    ]) {
      expect(match(origin), origin).toBe(false);
    }
  });
});

describe('isPrivateNetworkHostname / isPrivateNetworkOrigin', () => {
  it('matches the parsed hostname only', () => {
    expect(isPrivateNetworkHostname('192.168.1.9')).toBe(true);
    expect(isPrivateNetworkHostname('192.168.1.9.evil.com')).toBe(false);
    expect(isPrivateNetworkHostname('999.168.1.9')).toBe(false);
    expect(isPrivateNetworkHostname('[::1]')).toBe(true);
    expect(isPrivateNetworkOrigin('http://192.168.1.9:3000')).toBe(true);
    expect(isPrivateNetworkOrigin('http://192.168.1.9@evil.com')).toBe(false);
  });
});
