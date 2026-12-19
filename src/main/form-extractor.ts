/**
 * FIELD EXTRACTOR — apply-agent v2 (PR 2)
 *
 * Architecture spec: "FIELD EXTRACTOR (no screenshots): DOM script → visible
 * interactable fields {id, label, type, required, options[], currentValue,
 * section}. We assign the IDs. Skip honeypots (display:none, offscreen,
 * aria-hidden, tabindex=-1, zero-size). Pierce shadow roots and same-origin
 * iframes."
 *
 * Two layers:
 *  1. EXTRACTOR_SCRIPT_SOURCE — a self-contained DOM script string that runs
 *     inside page.evaluate / CDP Runtime.evaluate in page context. It
 *     traverses the document (piercing shadow roots and same-origin iframes),
 *     collects visible interactable fields, resolves labels, detects
 *     sections, assigns deterministic IDs, and captures the submit button.
 *     No external deps — safe to eval in any page.
 *  2. runFieldExtractor() — the TypeScript wrapper used by tests and by the
 *     apply agent in-process (jsdom). It evals the same logic against a
 *     document and returns the typed ExtractedFields structure.
 *
 * We assign the IDs: fields without id/name get field_1, field_2 … stable
 * per page order.
 */

export interface ExtractedOption {
  value: string;
  label: string;
}

export interface ExtractedField {
  id: string;
  label: string;
  type: string;
  required: boolean;
  options: ExtractedOption[];
  currentValue: string | boolean;
  section: string | null;
  name: string | null;
  originContext: string;
  source: 'main-document' | 'shadow-root' | 'iframe';
}

export interface SubmitButtonInfo {
  text: string;
  selector: string | null;
}

export interface ExtractedFields {
  fields: ExtractedField[];
  submitButton: SubmitButtonInfo | null;
}

/** Public entry for tests / in-process use. */
export function runFieldExtractor(
  opts: { extraFrames?: Array<{ contentDocument?: Document | null; contentWindow?: { location?: { href?: string | null } | null } | null }> } = {},
): ExtractedFields {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fn = new Function('doc', 'extraFrames', `return (${EXTRACTOR_SCRIPT_SOURCE})(doc, extraFrames);`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return fn(document, opts.extraFrames ?? []) as ExtractedFields;
}

/**
 * The DOM script, verbatim, self-contained. When injected via page.evaluate
 * it runs `__joblyExtractFields(document, [])`.
 */
export const EXTRACTOR_SCRIPT_SOURCE = String.raw`
function __joblyExtractFields(doc, extraFrames) {
  var INTERACTABLE_INPUT_TYPES = [
    'text', 'email', 'tel', 'url', 'number', 'search', 'password',
    'date', 'file', 'checkbox', 'radio', 'color', 'range', 'time',
    'datetime-local', 'month', 'week'
  ];
  var SKIP_INPUT_TYPES = ['hidden', 'submit', 'button', 'reset', 'image'];

  function isInteractable(el) {
    var tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    var type = (el.getAttribute('type') || 'text').toLowerCase();
    if (SKIP_INPUT_TYPES.indexOf(type) !== -1) return false;
    return INTERACTABLE_INPUT_TYPES.indexOf(type) !== -1;
  }

  function hasLayoutEngine(doc) {
    // jsdom (and other DOM-without-layout envs) report 0 for every element,
    // including the root. If even <html> is zero-size there is no layout
    // engine, so geometry-based honeypot checks would reject everything.
    return !!(doc.documentElement && doc.documentElement.offsetWidth > 0);
  }

  function isHoneypot(el, style, doc) {
    // display:none / visibility:hidden
    if (style.display === 'none' || style.visibility === 'hidden') return true;
    // opacity:0
    if (parseFloat(style.opacity || '1') === 0) return true;
    // zero size (only meaningful when a layout engine exists)
    if (hasLayoutEngine(doc) && el.offsetWidth === 0 && el.offsetHeight === 0) return true;
    // zero-size ancestors (e.g. a 0x0 overflow:hidden wrapper): declared
    // inline dimensions of 0 on a containing block hide the field too.
    var anc = el.parentNode;
    while (anc && anc.nodeType === 1) {
      if (anc.offsetWidth === 0 && anc.offsetHeight === 0 && hasLayoutEngine(doc)) return true;
      var aw = anc.getAttribute && anc.getAttribute('width');
      var ah = anc.getAttribute && anc.getAttribute('height');
      var asw = anc.style && anc.style.width ? parseFloat(anc.style.width) : null;
      var ash = anc.style && anc.style.height ? parseFloat(anc.style.height) : null;
      var zeroW = (asw !== null && asw === 0) || (aw === '0');
      var zeroH = (ash !== null && ash === 0) || (ah === '0');
      if (zeroW && zeroH) return true;
      anc = anc.parentNode;
    }
    // aria-hidden
    var node = el;
    while (node && node.nodeType === 1) {
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return true;
      if (node.getAttribute && node.getAttribute('tabindex') === '-1') return true;
      node = node.parentNode;
    }
    // off-screen positioning (fully out of viewport)
    if (style.position === 'absolute' || style.position === 'fixed') {
      var left = parseFloat(style.left);
      var top = parseFloat(style.top);
      if (!isNaN(left) && (left <= -500 || left >= 5000)) return true;
      if (!isNaN(top) && (top <= -500 || top >= 5000)) return true;
    }
    return false;
  }

  function cssEscape(s) {
    try {
      if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(s);
    } catch (e) { /* fall through */ }
    return String(s).replace(/([^a-zA-Z0-9_\-])/g, '\\$1');
  }

  function visibleText(el) {
    if (!el) return null;
    var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return t || null;
  }

  function resolveLabel(el) {
    // 1. label[for] via CSS.escape(id)
    if (el.id) {
      try {
        var lab = el.ownerDocument.querySelector('label[for="' + cssEscape(el.id) + '"]');
        var t = visibleText(lab);
        if (t) return t;
      } catch (e) { /* bad selector — continue */ }
    }
    // 2. wrapping label
    var parent = el.parentNode;
    while (parent && parent.nodeType === 1) {
      if (parent.tagName === 'LABEL') { var wt = visibleText(parent); if (wt) return wt; break; }
      parent = parent.parentNode;
    }
    // 3. aria-label
    var aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    // 4. placeholder
    var ph = el.getAttribute('placeholder');
    if (ph && ph.trim()) return ph.trim();
    // 5. name-derived
    var name = el.getAttribute('name');
    if (name && name.trim()) return name.trim();
    // 6. type-derived fallback
    return (el.getAttribute('type') || 'text') + ' field';
  }

  function detectSection(el) {
    // fieldset legend takes priority over heading
    var p = el;
    while (p && p.nodeType === 1) {
      if (p.tagName === 'FIELDSET') {
        var legend = p.querySelector(':scope > legend');
        var lt = visibleText(legend);
        if (lt) return lt;
        break;
      }
      p = p.parentNode;
    }
    // nearest preceding heading
    var doc = el.ownerDocument;
    var headings = [];
    try {
      headings = Array.prototype.slice.call(doc.querySelectorAll('h1,h2,h3,h4,h5,h6'));
    } catch (e) { return null; }
    var best = null;
    for (var i = 0; i < headings.length; i++) {
      // headings are in document order; the nearest preceding one is the
      // last heading that precedes el.
      if (typeof el.compareDocumentPosition === 'function' &&
          el.compareDocumentPosition(headings[i]) & Node.DOCUMENT_POSITION_PRECEDING) {
        best = headings[i];
      }
    }
    return best ? visibleText(best) : null;
  }

  function extractOptions(el) {
    if (el.tagName !== 'SELECT') return [];
    return Array.prototype.slice.call(el.querySelectorAll('option')).map(function (o) {
      return { value: o.value != null ? o.value : '', label: visibleText(o) || o.value || '' };
    });
  }

  function currentValueOf(el) {
    if (el.tagName === 'INPUT') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio') return el.checked === true;
    }
    return el.value != null ? String(el.value) : '';
  }

  function ownerIframeHref(doc) {
    try { return doc.defaultView && doc.defaultView.location ? doc.defaultView.location.href : null; }
    catch (e) { return null; }
  }

  function collectFromDocument(doc, originContext, source, counter, out) {
    var all = doc.querySelectorAll('input, textarea, select');
    var styleCache = null;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isInteractable(el)) continue;
      var style = null;
      try {
        style = doc.defaultView && doc.defaultView.getComputedStyle
          ? doc.defaultView.getComputedStyle(el)
          : null;
      } catch (e) { style = null; }
      // No layout/viewport available (detached or synthetic document):
      // fall back to a neutral style so the field is not silently dropped.
      if (!style) style = { display: '', visibility: '', opacity: '1', position: '', left: '', top: '' };
      if (isHoneypot(el, style, doc)) continue;
      var tag = el.tagName;
      var type = tag === 'TEXTAREA' ? 'textarea'
        : tag === 'SELECT' ? 'select'
        : (el.getAttribute('type') || 'text').toLowerCase();
      counter.n += 1;
      var id = el.id && el.id.trim() ? el.id.trim() : ('field_' + counter.n);
      out.push({
        id: id,
        label: resolveLabel(el),
        type: type,
        required: el.required === true || el.hasAttribute('required'),
        options: extractOptions(el),
        currentValue: currentValueOf(el),
        section: detectSection(el),
        name: el.getAttribute('name'),
        originContext: originContext,
        source: source,
      });
    }
  }

  function collectFrames(doc, out, counter, depth) {
    if (depth > 5) return;
    var frames;
    try { frames = doc.querySelectorAll('iframe'); } catch (e) { return; }
    for (var i = 0; i < frames.length; i++) {
      var fr = frames[i];
      var cdoc = null;
      try { cdoc = fr.contentDocument; } catch (e) { cdoc = null; }
      if (!cdoc) continue; // cross-origin — skip silently
      var href = null;
      try { href = fr.contentWindow && fr.contentWindow.location ? fr.contentWindow.location.href : null; }
      catch (e) { href = null; }
      collectFromDocument(cdoc, href || ownerIframeHref(cdoc) || 'iframe', 'iframe', counter, out);
      // recurse into nested iframes
      collectFrames(cdoc, out, counter, depth + 1);
    }
  }

  function collectShadow(host, out, counter, depth) {
    if (depth > 5 || !host.shadowRoot) return;
    var root = host.shadowRoot;
    var all = root.querySelectorAll('input, textarea, select');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isInteractable(el)) continue;
      var style = null;
      try {
        style = root.ownerDocument.defaultView && root.ownerDocument.defaultView.getComputedStyle
          ? root.ownerDocument.defaultView.getComputedStyle(el)
          : null;
      } catch (e) { style = null; }
      if (!style || isHoneypot(el, style, doc)) continue;
      var tag = el.tagName;
      var type = tag === 'TEXTAREA' ? 'textarea'
        : tag === 'SELECT' ? 'select'
        : (el.getAttribute('type') || 'text').toLowerCase();
      counter.n += 1;
      var id = el.id && el.id.trim() ? el.id.trim() : ('field_' + counter.n);
      out.push({
        id: id,
        label: resolveLabel(el),
        type: type,
        required: el.required === true || el.hasAttribute('required'),
        options: extractOptions(el),
        currentValue: currentValueOf(el),
        section: detectSection(el),
        name: el.getAttribute('name'),
        originContext: ownerIframeHref(root.ownerDocument) || 'shadow-root',
        source: 'shadow-root',
      });
    }
    // recurse deeper hosts
    var hosts = root.querySelectorAll('*');
    for (var j = 0; j < hosts.length; j++) {
      if (hosts[j].shadowRoot) collectShadow(hosts[j], out, counter, depth + 1);
    }
  }

  function findSubmitButton(doc) {
    var candidates = doc.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type]), input[type="button"][value]');
    for (var i = 0; i < candidates.length; i++) {
      var b = candidates[i];
      var style = null;
      try {
        style = doc.defaultView.getComputedStyle ? doc.defaultView.getComputedStyle(b) : null;
      } catch (e) { style = null; }
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      var text = b.tagName === 'INPUT' ? (b.value || '') : visibleText(b);
      if (text) {
        return {
          text: text,
          selector: b.id ? ('#' + cssEscape(b.id)) : (b.name ? ('[name="' + b.name + '"]') : null),
        };
      }
    }
    return null;
  }

  function extractFields(doc, extraFrames) {
    var out = [];
    var counter = { n: 0 };
    // main document, shadow roots, iframes
    collectFromDocument(doc, ownerIframeHref(doc) || 'about:blank', 'main-document', counter, out);
    var hosts = doc.querySelectorAll('*');
    for (var i = 0; i < hosts.length; i++) {
      if (hosts[i].shadowRoot) collectShadow(hosts[i], out, counter, 1);
    }
    collectFrames(doc, out, counter, 1);
    if (extraFrames && extraFrames.length) {
      for (var k = 0; k < extraFrames.length; k++) {
        var f = extraFrames[k];
        var cdoc = null;
        try { cdoc = f.contentDocument; } catch (e) { cdoc = null; }
        if (!cdoc) continue;
        var href = null;
        try { href = f.contentWindow && f.contentWindow.location ? f.contentWindow.location.href : null; }
        catch (e) { href = null; }
        collectFromDocument(cdoc, href || 'iframe', 'iframe', counter, out);
      }
    }
    return {
      fields: out,
      submitButton: findSubmitButton(doc),
    };
  }

  return extractFields(doc, extraFrames);
}
`;

// Export a function that can be eval'd in page context via page.evaluate-style
// injection: the string above is the entire runtime; no closure over imports.
export function extractorScriptForPage(): string {
  return EXTRACTOR_SCRIPT_SOURCE;
}
