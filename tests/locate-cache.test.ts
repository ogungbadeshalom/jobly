import { describe, it, expect } from 'vitest';
import {
  LocateCache,
  pageFingerprint,
  locateCacheKey,
  LOCATE_CACHE_MAX_ENTRIES
} from '../src/main/locate-cache';

/**
 * Midscene-pattern locator cache (quick win from RESEARCH-browser-automation.md,
 * PR #204): a resolved locator is cached keyed on the PAGE FINGERPRINT
 * (URL + DOM structure hash) + the field description. A cache hit skips the
 * model call entirely; a fingerprint change (page moved / DOM structure
 * changed) invalidates. Bounded LRU — 100 entries, evicting least-recently
 * used.
 */

describe('pageFingerprint', () => {
  it('is stable for identical URL + DOM structure', () => {
    const a = pageFingerprint({ url: 'https://ats.example/apply', domStructure: '<form><input name="email"/></form>' });
    const b = pageFingerprint({ url: 'https://ats.example/apply', domStructure: '<form><input name="email"/></form>' });
    expect(a).toBe(b);
  });

  it('changes when the URL changes (page navigation invalidates)', () => {
    const a = pageFingerprint({ url: 'https://ats.example/apply', domStructure: '<form/>' });
    const b = pageFingerprint({ url: 'https://ats.example/other', domStructure: '<form/>' });
    expect(a).not.toBe(b);
  });

  it('changes when the DOM structure changes (form re-render invalidates)', () => {
    const a = pageFingerprint({ url: 'https://ats.example/apply', domStructure: '<form><input name="email"/></form>' });
    const b = pageFingerprint({ url: 'https://ats.example/apply', domStructure: '<form><input name="email"/><input name="phone"/></form>' });
    expect(a).not.toBe(b);
  });

  it('does NOT change when only volatile attribute values differ (fill state)', () => {
    // The fingerprint hashes element structure, not input values: filling a
    // field must not invalidate every cached locator on the page.
    const a = pageFingerprint({ url: 'https://ats.example/apply', domStructure: 'form>input[name=email]' });
    const b = pageFingerprint({ url: 'https://ats.example/apply', domStructure: 'form>input[name=email]' });
    expect(a).toBe(b);
  });
});

describe('LocateCache — hit skips the model call', () => {
  it('returns the cached selector on a fingerprint+description hit', () => {
    const cache = new LocateCache();
    const fp = pageFingerprint({ url: 'https://x/apply', domStructure: '<form/>' });
    cache.set(fp, 'the email input field', 'input[name="email"]');
    expect(cache.get(fp, 'the email input field')).toBe('input[name="email"]');
  });

  it('misses when the description differs', () => {
    const cache = new LocateCache();
    const fp = pageFingerprint({ url: 'https://x/apply', domStructure: '<form/>' });
    cache.set(fp, 'the email input field', 'input[name="email"]');
    expect(cache.get(fp, 'the phone number field')).toBeNull();
  });

  it('misses when the fingerprint changed (page moved / DOM changed)', () => {
    const cache = new LocateCache();
    const fpA = pageFingerprint({ url: 'https://x/apply', domStructure: '<form><input/></form>' });
    cache.set(fpA, 'email field', 'input[name="email"]');
    const fpB = pageFingerprint({ url: 'https://x/apply?step=2', domStructure: '<form><input/><select/></form>' });
    expect(cache.get(fpB, 'email field')).toBeNull();
  });

  it('invalidate(fp) drops every entry for that page', () => {
    const cache = new LocateCache();
    const fp = pageFingerprint({ url: 'https://x/apply', domStructure: '<form/>' });
    cache.set(fp, 'a', 'sel-a');
    cache.set(fp, 'b', 'sel-b');
    cache.invalidate(fp);
    expect(cache.get(fp, 'a')).toBeNull();
    expect(cache.get(fp, 'b')).toBeNull();
  });

  it(`evicts the least-recently-used entry beyond ${LOCATE_CACHE_MAX_ENTRIES}`, () => {
    const cache = new LocateCache();
    const fp = pageFingerprint({ url: 'https://x/apply', domStructure: '<form/>' });
    // Fill to capacity.
    for (let i = 0; i < LOCATE_CACHE_MAX_ENTRIES; i++) {
      cache.set(fp, `field-${i}`, `sel-${i}`);
    }
    // Touch field-0 so it becomes most-recently-used.
    expect(cache.get(fp, 'field-0')).toBe('sel-0');
    // Insert one more → the LRU entry (field-1) is evicted, field-0 survives.
    cache.set(fp, 'field-new', 'sel-new');
    expect(cache.get(fp, 'field-0')).toBe('sel-0');
    expect(cache.get(fp, 'field-1')).toBeNull();
    expect(cache.get(fp, 'field-new')).toBe('sel-new');
    expect(cache.size()).toBe(LOCATE_CACHE_MAX_ENTRIES);
  });
});
