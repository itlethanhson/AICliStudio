import { describe, expect, it } from 'vitest';
import {
  injectDesignInspector,
  validatePreviewUrl,
} from '../../server/src/services/previewProxyService.js';

describe('previewProxyService', () => {
  it('validates preview URLs and blocks cloud metadata SSRF targets', () => {
    expect(validatePreviewUrl('localhost:8080/test').toString()).toBe('http://localhost:8080/test');
    expect(validatePreviewUrl('https://example.com/page').toString()).toBe('https://example.com/page');
    expect(() => validatePreviewUrl('file:///C:/Windows/win.ini')).toThrow(/http/i);
    expect(() => validatePreviewUrl('http://169.254.169.254/latest/meta-data')).toThrow(/bảo mật/i);
    expect(() => validatePreviewUrl('http://metadata.google.internal')).toThrow(/bảo mật/i);
  });

  it('injects <base> tag and design inspector script into HTML', () => {
    const raw = '<html><head><title>Demo</title></head><body><button class="btn">Buy</button></body></html>';
    const out = injectDesignInspector(raw, 'https://example.com/shop/');
    expect(out).toContain('<base href="https://example.com/shop/">');
    expect(out).toContain('id="aicli-design-inspector"');
    expect(out).toContain('aicli:design-picked');
  });
});
