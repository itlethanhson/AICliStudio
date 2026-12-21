import crypto from 'node:crypto';

export interface PreviewFetchResult {
  ok: boolean;
  finalUrl: string;
  title: string;
  html: string;
  error?: string;
}

const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
const PREVIEW_TICKET_TTL_MS = 60_000;
const previewTickets = new Map<string, { url: string; expiresAt: number }>();

export function issuePreviewTicket(rawUrl: string): { ticket: string; url: string } {
  const parsed = validatePreviewUrl(rawUrl);
  const now = Date.now();
  for (const [k, v] of previewTickets.entries()) {
    if (v.expiresAt <= now) previewTickets.delete(k);
  }
  if (previewTickets.size >= 50) {
    const oldest = previewTickets.keys().next().value;
    if (oldest) previewTickets.delete(oldest);
  }
  const ticket = crypto.randomBytes(24).toString('hex');
  const url = parsed.toString();
  previewTickets.set(ticket, { url, expiresAt: now + PREVIEW_TICKET_TTL_MS });
  return { ticket, url };
}

export function consumePreviewTicket(ticket: string | undefined): string | null {
  if (!ticket) return null;
  const entry = previewTickets.get(ticket);
  if (!entry) return null;
  previewTickets.delete(ticket);
  if (entry.expiresAt <= Date.now()) return null;
  return entry.url;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
  '0.0.0.0',
]);

export function validatePreviewUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL không được để trống');
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || /^(?:javascript|data|vbscript):/i.test(trimmed);
  const normalized = hasScheme ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('URL không hợp lệ');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Chỉ hỗ trợ giao thức http:// hoặc https://');
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(host) || host.startsWith('169.254.')) {
    throw new Error('URL bị chặn vì lý do bảo mật (metadata endpoint)');
  }
  return parsed;
}

export const DESIGN_INSPECTOR_SCRIPT = `<script id="aicli-design-inspector">
(function() {
  if (window.__aicliDesignInspectorMounted) return;
  window.__aicliDesignInspectorMounted = true;

  var designMode = false;
  var highlightBox = null;
  var highlightLabel = null;
  var lastTarget = null;

  function ensureOverlay() {
    if (highlightBox) return;
    highlightBox = document.createElement('div');
    highlightBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #10b981;background:rgba(16,185,129,0.12);border-radius:3px;display:none;box-sizing:border-box;transition:all 40ms ease;';
    highlightLabel = document.createElement('div');
    highlightLabel.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#090d12;color:#34d399;border:1px solid #10b981;font:600 11px/1.2 monospace;padding:2px 6px;border-radius:4px;display:none;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.45);';
    document.documentElement.appendChild(highlightBox);
    document.documentElement.appendChild(highlightLabel);
  }

  function hideOverlay() {
    if (highlightBox) highlightBox.style.display = 'none';
    if (highlightLabel) highlightLabel.style.display = 'none';
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + CSS.escape(el.id);
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement && parts.length < 5) {
      var tag = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift('#' + CSS.escape(cur.id));
        break;
      }
      var cls = Array.from(cur.classList || []).filter(function(c) { return c && !c.startsWith('aicli-'); }).slice(0, 2);
      var seg = tag + (cls.length ? '.' + cls.map(function(c) { return CSS.escape(c); }).join('.') : '');
      var parent = cur.parentElement;
      if (parent) {
        var siblings = Array.from(parent.children).filter(function(ch) { return ch.tagName === cur.tagName; });
        if (siblings.length > 1) {
          seg += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(seg);
      cur = parent;
    }
    return parts.join(' > ');
  }

  function rgbToHex(val) {
    if (!val || val === 'transparent' || val === 'rgba(0, 0, 0, 0)') return val || '';
    var m = val.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (!m) return val;
    var toHex = function(n) { return Number(n).toString(16).padStart(2, '0'); };
    return '#' + toHex(m[1]) + toHex(m[2]) + toHex(m[3]);
  }

  window.addEventListener('message', function(ev) {
    if (!ev || !ev.data) return;
    if (ev.data.type === 'aicli:design-mode') {
      designMode = Boolean(ev.data.enabled);
      if (!designMode) hideOverlay();
    }
  });

  document.addEventListener('mousemove', function(ev) {
    if (!designMode) return;
    var el = ev.target;
    if (!el || el === highlightBox || el === highlightLabel || el === document.documentElement) return;
    lastTarget = el;
    ensureOverlay();
    var r = el.getBoundingClientRect();
    highlightBox.style.display = 'block';
    highlightBox.style.left = r.left + 'px';
    highlightBox.style.top = r.top + 'px';
    highlightBox.style.width = r.width + 'px';
    highlightBox.style.height = r.height + 'px';

    var tag = el.tagName.toLowerCase();
    var cls = Array.from(el.classList || []).slice(0, 2).join('.');
    var labelText = tag + (el.id ? '#' + el.id : '') + (cls ? '.' + cls : '') + ' · ' + Math.round(r.width) + 'x' + Math.round(r.height);
    highlightLabel.textContent = labelText;
    highlightLabel.style.display = 'block';
    highlightLabel.style.left = Math.max(4, Math.min(window.innerWidth - 220, r.left)) + 'px';
    highlightLabel.style.top = (r.top > 24 ? r.top - 22 : r.bottom + 4) + 'px';
  }, true);

  document.addEventListener('click', function(ev) {
    var el = ev.target;
    if (!el) return;
    if (!designMode) {
      var link = el.closest ? el.closest('a[href]') : null;
      if (link && link.href && /^https?:/i.test(link.href)) {
        ev.preventDefault();
        window.parent.postMessage({ type: 'aicli:preview-navigate', url: link.href }, '*');
      }
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    var target = lastTarget || el;
    var r = target.getBoundingClientRect();
    var cs = window.getComputedStyle(target);
    var rawHtml = (target.outerHTML || '').replace(/<script[\\s\\S]*?<\\/script>/gi, '').trim();
    if (rawHtml.length > 1500) rawHtml = rawHtml.slice(0, 1500) + '...';
    window.parent.postMessage({
      type: 'aicli:design-picked',
      payload: {
        selector: buildSelector(target),
        tagName: target.tagName.toLowerCase(),
        id: target.id || '',
        classList: Array.from(target.classList || []),
        textPreview: (target.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 120),
        outerHTML: rawHtml,
        rect: {
          width: Math.round(r.width),
          height: Math.round(r.height),
          top: Math.round(r.top),
          left: Math.round(r.left)
        },
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight
        },
        computedStyles: {
          display: cs.display,
          position: cs.position,
          width: cs.width,
          height: cs.height,
          aspectRatio: cs.aspectRatio,
          margin: cs.margin,
          padding: cs.padding,
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          color: rgbToHex(cs.color),
          backgroundColor: rgbToHex(cs.backgroundColor),
          borderRadius: cs.borderRadius,
          gap: cs.gap
        }
      }
    }, '*');
  }, true);
})();
</script>`;

export function injectDesignInspector(rawHtml: string, finalUrl: string): string {
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  void titleMatch;
  const baseTag = `<base href="${finalUrl.replace(/"/g, '&quot;')}">`;

  let html = rawHtml;
  if (!/<base\s/i.test(html)) {
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1>\n${baseTag}`);
    } else {
      html = `${baseTag}\n${html}`;
    }
  }

  if (/<\/body>/i.test(html)) {
    html = html.replace(/<\/body>/i, `${DESIGN_INSPECTOR_SCRIPT}\n</body>`);
  } else {
    html = `${html}\n${DESIGN_INSPECTOR_SCRIPT}`;
  }
  return html;
}

export async function fetchPreviewHtml(rawUrl: string): Promise<PreviewFetchResult> {
  const parsed = validatePreviewUrl(rawUrl);
  const res = await fetch(parsed.toString(), {
    method: 'GET',
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AICliStudio-DesignPreview/1.0',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(15_000),
  });

  const finalUrl = res.url || parsed.toString();
  validatePreviewUrl(finalUrl);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
    return {
      ok: false,
      finalUrl,
      title: finalUrl,
      html: '',
      error: `Nội dung không phải HTML (${contentType || 'unknown'})`,
    };
  }

  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_PREVIEW_BYTES) {
    return {
      ok: false,
      finalUrl,
      title: finalUrl,
      html: '',
      error: 'Trang HTML vượt quá giới hạn 5 MB',
    };
  }

  const rawHtml = new TextDecoder('utf-8').decode(buf);
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : finalUrl;

  return {
    ok: res.ok,
    finalUrl,
    title,
    html: injectDesignInspector(rawHtml, finalUrl),
    error: res.ok ? undefined : `HTTP ${res.status}`,
  };
}
