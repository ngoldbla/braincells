import { describe, expect, it } from 'vitest';
import { isWebKitUserAgent, prefersIndexedDbStorage } from './storagePreference';

const UA = {
  iosSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  ipadDesktopSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  iosChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/137.0.7151.71 Mobile/15E148 Safari/604.1',
  iosFirefox:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/139.0 Mobile/15E148 Safari/605.1.15',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.7151.71 Mobile Safari/537.36',
  desktopChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
  desktopEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0',
  desktopFirefox:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:139.0) Gecko/20100101 Firefox/139.0',
};

describe('isWebKitUserAgent', () => {
  it('detects Safari and every browser engine on iOS as WebKit', () => {
    expect(isWebKitUserAgent(UA.iosSafari)).toBe(true);
    expect(isWebKitUserAgent(UA.ipadDesktopSafari)).toBe(true);
    expect(isWebKitUserAgent(UA.iosChrome)).toBe(true);
    expect(isWebKitUserAgent(UA.iosFirefox)).toBe(true);
  });

  it('leaves Chromium and Firefox on OPFS', () => {
    expect(isWebKitUserAgent(UA.androidChrome)).toBe(false);
    expect(isWebKitUserAgent(UA.desktopChrome)).toBe(false);
    expect(isWebKitUserAgent(UA.desktopEdge)).toBe(false);
    expect(isWebKitUserAgent(UA.desktopFirefox)).toBe(false);
  });
});

describe('prefersIndexedDbStorage', () => {
  it('uses IndexedDB on WebKit even when OPFS entry points appear present', () => {
    expect(
      prefersIndexedDbStorage({ userAgent: UA.iosSafari, hasOpfsDirectory: true }),
    ).toBe(true);
  });

  it('uses IndexedDB whenever getDirectory is missing', () => {
    expect(
      prefersIndexedDbStorage({ userAgent: UA.desktopChrome, hasOpfsDirectory: false }),
    ).toBe(true);
  });

  it('keeps OPFS for Chromium/Firefox with OPFS support', () => {
    expect(
      prefersIndexedDbStorage({ userAgent: UA.desktopChrome, hasOpfsDirectory: true }),
    ).toBe(false);
    expect(
      prefersIndexedDbStorage({ userAgent: UA.desktopFirefox, hasOpfsDirectory: true }),
    ).toBe(false);
  });

  it('honors the forceFallback hook', () => {
    expect(
      prefersIndexedDbStorage({
        userAgent: UA.desktopChrome,
        hasOpfsDirectory: true,
        forceFallback: true,
      }),
    ).toBe(true);
  });
});
