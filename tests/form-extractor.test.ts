import { describe, it, expect, beforeEach } from 'vitest';
import { runFieldExtractor, type ExtractedField } from '../src/main/form-extractor';

declare global {
  // eslint-disable-next-line no-var
  var document: Document;
}

function el(html: string): HTMLElement {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
}

function mount(html: string): void {
  document.body.innerHTML = html;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('FIELD EXTRACTOR — visibility and honeypot filtering', () => {
  it('extracts visible text inputs, textareas and selects with their types', () => {
    mount(`
      <form>
        <input type="email" name="email" />
        <textarea name="cover"></textarea>
        <select name="country"><option value="ng">Nigeria</option><option value="us">US</option></select>
      </form>
    `);
    const fields = runFieldExtractor().fields;
    expect(fields.map((f) => f.type).sort()).toEqual(['email', 'select', 'textarea']);
  });

  it('skips submit, button, reset and hidden inputs', () => {
    mount(`
      <form>
        <input type="text" name="keep" />
        <input type="hidden" name="hp" value="bot" />
        <input type="submit" value="Send" />
        <button type="submit">Apply</button>
        <input type="reset" />
      </form>
    `);
    const fields = runFieldExtractor().fields;
    expect(fields.map((f) => f.name ?? f.id)).toEqual(['keep']);
  });

  it('skips honeypots: display:none, visibility:hidden, opacity:0, aria-hidden, tabindex=-1, zero size, off-screen', () => {
    mount(`
      <form>
        <input type="text" name="keep" />
        <input type="text" name="hp-display" style="display:none" />
        <input type="text" name="hp-visibility" style="visibility:hidden" />
        <input type="text" name="hp-opacity" style="opacity:0" />
        <input type="text" name="hp-aria" aria-hidden="true" />
        <input type="text" name="hp-tabindex" tabindex="-1" />
        <input type="text" name="hp-offset" style="position:absolute;left:-9999px;top:-9999px" />
        <div style="width:0;height:0;overflow:hidden"><input type="text" name="hp-zero" /></div>
      </form>
    `);
    const fields = runFieldExtractor().fields;
    expect(fields.map((f) => f.name)).toEqual(['keep']);
  });
});

describe('FIELD EXTRACTOR — shadow roots and iframes', () => {
  it('pierces shadow roots recursively', () => {
    mount(`<div id="host"></div>`);
    const host = document.getElementById('host')!;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <div id="inner-host"></div>
      <input type="text" name="in-shadow" />
    `;
    const inner = root.getElementById('inner-host')!;
    const innerRoot = inner.attachShadow({ mode: 'open' });
    innerRoot.innerHTML = `<input type="tel" name="nested-shadow" />`;

    const fields = runFieldExtractor().fields;
    const names = fields.map((f) => f.name);
    expect(names).toContain('in-shadow');
    expect(names).toContain('nested-shadow');
  });

  it('pierces same-origin iframes recursively and tags origin context', () => {
    // jsdom cannot run real iframe documents with content, so simulate by
    // mounting a synthetic iframe-like structure: we test the traversal
    // helper directly with a fake frame.
    const frameDoc = document.implementation.createHTMLDocument('frame');
    frameDoc.body.innerHTML = `<input type="text" name="in-frame" />`;
    const frame: any = {
      contentDocument: frameDoc,
      contentWindow: { location: { href: 'https://ats.example/form' } },
    };
    const result = runFieldExtractor({ extraFrames: [frame] });
    const f = result.fields.find((x) => x.name === 'in-frame');
    expect(f).toBeDefined();
    expect(f!.originContext).toBe('https://ats.example/form');
  });

  it('skips cross-origin iframes (no contentDocument access)', () => {
    const frame: any = { contentDocument: null, contentWindow: { location: { href: null } } };
    expect(() => runFieldExtractor({ extraFrames: [frame] })).not.toThrow();
  });
});

describe('FIELD EXTRACTOR — label resolution priority', () => {
  it('prefers label[for] over wrapping label over aria-label over placeholder over name', () => {
    // All sources present → label[for] wins
    mount(`
      <label for="f1">Full label</label>
      <input id="f1" name="name-derived" placeholder="ph" aria-label="aria" />
    `);
    expect(runFieldExtractor().fields[0].label).toBe('Full label');

    // No label[for] → wrapping label wins over aria
    mount(`
      <label>Wrap label<input id="f2" name="name-derived" placeholder="ph" aria-label="aria" /></label>
    `);
    expect(runFieldExtractor().fields[0].label).toBe('Wrap label');

    // No label at all → aria-label wins over placeholder
    mount(`<input id="f3" name="name-derived" placeholder="ph" aria-label="aria" />`);
    expect(runFieldExtractor().fields[0].label).toBe('aria');

    // No aria → placeholder wins over name
    mount(`<input id="f4" name="name-derived" placeholder="ph" />`);
    expect(runFieldExtractor().fields[0].label).toBe('ph');

    // Nothing → name-derived
    mount(`<input id="f5" name="name-derived" />`);
    expect(runFieldExtractor().fields[0].label).toBe('name-derived');
  });

  it('uses CSS.escape when resolving label[for] with special characters in the id', () => {
    mount(`
      <label for="a:b c">Escaped label</label>
      <input id="a:b c" name="weird" />
    `);
    expect(runFieldExtractor().fields[0].label).toBe('Escaped label');
  });
});

describe('FIELD EXTRACTOR — section detection', () => {
  it('assigns nearest preceding heading as section', () => {
    mount(`
      <form>
        <h2>Personal Info</h2>
        <input type="text" name="first" />
        <input type="text" name="last" />
        <h2>Experience</h2>
        <textarea name="summary"></textarea>
      </form>
    `);
    const fields = runFieldExtractor().fields;
    expect(fields.find((f) => f.name === 'first')!.section).toBe('Personal Info');
    expect(fields.find((f) => f.name === 'last')!.section).toBe('Personal Info');
    expect(fields.find((f) => f.name === 'summary')!.section).toBe('Experience');
  });

  it('uses fieldset legend as section when present', () => {
    mount(`
      <form>
        <fieldset><legend>Education</legend><input type="text" name="school" /></fieldset>
      </form>
    `);
    expect(runFieldExtractor().fields[0].section).toBe('Education');
  });

  it('defaults section to null when there is no heading or legend', () => {
    mount(`<input type="text" name="solo" />`);
    expect(runFieldExtractor().fields[0].section).toBeNull();
  });
});

describe('FIELD EXTRACTOR — deterministic ID assignment', () => {
  it('assigns field_1, field_2 … to fields lacking id and name, stable per page order', () => {
    mount(`
      <form>
        <input type="text" aria-label="Alpha" />
        <input type="text" aria-label="Beta" />
        <input type="text" aria-label="Gamma" />
      </form>
    `);
    const first = runFieldExtractor().fields;
    expect(first.map((f) => f.id)).toEqual(['field_1', 'field_2', 'field_3']);
    const second = runFieldExtractor().fields;
    expect(second.map((f) => f.id)).toEqual(first.map((f) => f.id));
  });

  it('keeps existing id when present, and does not collide with generated ids', () => {
    mount(`
      <form>
        <input type="text" id="real-id" name="a" />
        <input type="text" aria-label="No id" />
      </form>
    `);
    const fields = runFieldExtractor().fields;
    expect(fields[0].id).toBe('real-id');
    expect(fields[1].id).not.toBe('real-id');
  });
});

describe('FIELD EXTRACTOR — required, options, currentValue, submit button', () => {
  it('captures required flag and current value', () => {
    mount(`
      <form>
        <input type="text" name="req" required value="typed text" />
        <input type="text" name="opt" />
      </form>
    `);
    const fields = runFieldExtractor().fields;
    expect(fields.find((f) => f.name === 'req')!.required).toBe(true);
    expect(fields.find((f) => f.name === 'req')!.currentValue).toBe('typed text');
    expect(fields.find((f) => f.name === 'opt')!.required).toBe(false);
  });

  it('captures select options as {value, label} pairs', () => {
    mount(`
      <select name="country">
        <option value="ng">Nigeria</option>
        <option value="us">United States</option>
      </select>
    `);
    const f = runFieldExtractor().fields[0];
    expect(f.options).toEqual([
      { value: 'ng', label: 'Nigeria' },
      { value: 'us', label: 'United States' },
    ]);
  });

  it('captures checkbox type and checked state as currentValue', () => {
    mount(`
      <form>
        <input type="checkbox" name="agree" required checked />
      </form>
    `);
    const f = runFieldExtractor().fields[0];
    expect(f.type).toBe('checkbox');
    expect(f.currentValue).toBe(true);
  });

  it('captures submit button text', () => {
    mount(`
      <form>
        <input type="text" name="a" />
        <button type="submit">Submit Application</button>
      </form>
    `);
    const result = runFieldExtractor();
    expect(result.submitButton?.text).toBe('Submit Application');
  });

  it('captures submit input value as button text', () => {
    mount(`
      <form>
        <input type="text" name="a" />
        <input type="submit" value="Apply Now" />
      </form>
    `);
    expect(runFieldExtractor().submitButton?.text).toBe('Apply Now');
  });
});
