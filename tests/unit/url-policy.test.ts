import { describe, expect, it } from 'vitest';
import {
  displayUrl,
  isAllowedPageNavigation,
  isAllowedUserNavigation,
  isInternalPageUrl,
  securityKindForUrl,
} from '../../shared/address-bar/url-policy';

describe('URL validation', () => {
  it('page-initiated navigation: http(s) only', () => {
    expect(isAllowedPageNavigation('https://a.com')).toBe(true);
    expect(isAllowedPageNavigation('http://a.com')).toBe(true);
    for (const u of ['devbrowser://newtab', 'file:///x', 'javascript:1', 'data:text/html,x', 'chrome://gpu', 'blob:https://a.com/x', '', 'nonsense']) {
      expect(isAllowedPageNavigation(u)).toBe(false);
    }
  });
  it('user navigation additionally allows known internal pages, never the chrome UI', () => {
    expect(isAllowedUserNavigation('devbrowser://newtab')).toBe(true);
    expect(isAllowedUserNavigation('devbrowser://error/?url=x')).toBe(true);
    expect(isAllowedUserNavigation('devbrowser://app/index.html')).toBe(false);
    expect(isAllowedUserNavigation('file:///etc/passwd')).toBe(false);
    expect(isInternalPageUrl('devbrowser://app/')).toBe(false);
  });
  it('rejects over-long URLs', () => {
    expect(isAllowedPageNavigation('https://a.com/' + 'x'.repeat(9000))).toBe(false);
  });
  it('maps URLs to security state', () => {
    expect(securityKindForUrl('https://a.com')).toBe('secure');
    expect(securityKindForUrl('http://a.com')).toBe('insecure');
    expect(securityKindForUrl('devbrowser://newtab')).toBe('internal');
    expect(securityKindForUrl('file:///x')).toBe('error');
  });
  it('hides the new tab URL in the address bar', () => {
    expect(displayUrl('devbrowser://newtab')).toBe('');
    expect(displayUrl('https://a.com/')).toBe('https://a.com/');
  });
});
