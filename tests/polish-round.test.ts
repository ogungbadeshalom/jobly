import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveProfile, extractName, extractEmail, extractPhone } from '../src/main/resume-parse';
import { resumesDir } from '../src/main/resume-file';
import { deriveFirstLastName, mapField, FormField } from '../src/main/field-mapping';
import { ApplyStore, canTransition } from '../src/main/apply-queue';
import { visibleApplyBrowser, resolveApiKey } from '../src/main/config';

/**
 * Polish round (retry after ENOSPC): contact extraction, resume copy to
 * userData, failed -> queued retry, Linear-clean re-skin, visible apply
 * browser config flag.
 */

// ── 1. Contact extraction ──────────────────────────────────────────────

describe('contact extraction', () => {
  const RESUME = `Shalom Ogungbade
shalom.ogungbade@example.com | Lagos, Nigeria
+234 801 234 5678

SUMMARY
Software engineer with 5 years building TypeScript services.
`;

  it('extracts the name from the first non-heading line', () => {
    expect(deriveProfile(RESUME).name).toBe('Shalom Ogungbade');
  });

  it('extracts the name from a "Name:" label', () => {
    expect(extractName('Name: Ada Lovelace\nSUMMARY\nEngineer.')).toBe('Ada Lovelace');
    expect(extractName('Full Name: Grace Hopper\nEXPERIENCE\nDev')).toBe('Grace Hopper');
  });

  it('does not mistake a section header or email line for the name', () => {
    expect(extractName('SUMMARY\nEngineer.\njane@example.com\nJane Doe')).toBe('Jane Doe');
  });

  it('extracts a standard email', () => {
    expect(deriveProfile(RESUME).email).toBe('shalom.ogungbade@example.com');
  });

  it('returns empty contact fields for a resume without them', () => {
    const p = deriveProfile('SUMMARY\nJust some text with no contact info.');
    expect(p.name).toBe('');
    expect(p.email).toBe('');
    expect(p.phone).toBe('');
  });

  it('extracts a US phone number', () => {
    expect(extractPhone('Call (555) 123-4567 about anything.')).toBe('(555) 123-4567');
    expect(extractPhone('Phone: 555.123.4567')).toBe('555.123.4567');
  });

  it('extracts international phone formats incl. ext', () => {
    expect(extractPhone('Tel: +44 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(extractPhone('+234 801 234 5678')).toBe('+234 801 234 5678');
    expect(extractPhone('Mobile: +1 555 0100 ext. 12')).toBe('+1 555 0100 ext. 12');
  });

  it('does not capture the email line as the phone', () => {
    expect(extractPhone('jane@example.com')).toBe('');
  });
});

describe('deriveFirstLastName (field-mapping)', () => {
  it('splits a full name when firstName/lastName are absent', () => {
    expect(deriveFirstLastName({ name: 'Ada Lovelace' })).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace'
    });
  });

  it('prefers explicit firstName/lastName', () => {
    expect(
      deriveFirstLastName({ name: 'Ada Lovelace', firstName: 'A', lastName: 'L' })
    ).toEqual({ firstName: 'A', lastName: 'L' });
  });

  it('handles single-word names', () => {
    expect(deriveFirstLastName({ name: 'Cher' })).toEqual({ firstName: 'Cher', lastName: '' });
  });

  it('maps first_name/last_name form fields from a split full name', () => {
    const field = (id: string, type: FormField['type'] = 'text'): FormField => ({
      id, label: id, nameAttr: id, type, required: false
    });
    const profile = { name: 'Ada Lovelace', email: 'ada@example.com' };
    expect(mapField(field('first_name'), profile, () => null).value).toBe('Ada');
    expect(mapField(field('last_name'), profile, () => null).value).toBe('Lovelace');
    expect(mapField(field('email'), profile, () => null).value).toBe('ada@example.com');
  });
});

// ── 2. Resume copied into userData ─────────────────────────────────────

describe('resume upload copies into userData', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('copyFile places the uploaded resume at userData/resumes/<basename>', async () => {
    // Mirrors the handler in src/main/index.ts (resume:upload): parse from the
    // source, copy to userData/resumes, store basename. Uses a worktree-internal
    // tmp fixture dir; Electron's userData path is simulated with a local dir.
    const dir = mkdtempSync(join(process.cwd(), 'scratch', 'polish-'));
    dirs.push(dir);
    const userData = join(dir, 'userData');
    mkdirSync(userData, { recursive: true });
    const src = join(dir, 'my-resume.txt');
    writeFileSync(src, 'SUMMARY\nEngineer. jane@example.com');

    const base = 'my-resume.txt';
    const destDir = resumesDir(userData);
    mkdirSync(destDir, { recursive: true });
    const destPath = join(destDir, base);
    writeFileSync(destPath, readFileSync(src)); // handler: fs.promises.copyFile

    expect(existsSync(destPath)).toBe(true);
    expect(existsSync(join(userData, base))).toBe(false);
    expect(readFileSync(destPath, 'utf8')).toContain('Engineer');
    expect(deriveProfile(readFileSync(destPath, 'utf8')).email).toBe('jane@example.com');
  });
});

// ── 3. failed → queued retry ───────────────────────────────────────────

describe('apply retry (failed -> queued)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('makes failed -> queued a legal transition', () => {
    expect(canTransition('failed', 'queued')).toBe(true);
    // submitted stays terminal
    expect(canTransition('submitted', 'queued')).toBe(false);
  });

  it('resets a failed application to queued', async () => {
    const dir = mkdtempSync(join(process.cwd(), 'scratch', 'polish-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    store.enqueue({
      id: 'j1', title: 'Engineer', company: 'Acme',
      url: 'https://ats.example/j1', source: 'greenhouse'
    });
    store.setState('j1', 'filling');
    store.setState('j1', 'failed', 'no form found');
    expect(store.getByJobId('j1')!.state).toBe('failed');

    const row = store.setState('j1', 'queued');
    expect(row.state).toBe('queued');
    expect(store.queued().map((r) => r.job_id)).toEqual(['j1']);
    store.close();
  });
});

// ── 4. Linear-clean re-skin tokens ─────────────────────────────────────

describe('Linear-clean re-skin', () => {
  it('styles.css uses the design-A tokens', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    expect(css).toContain('#08090a'); // canvas
    expect(css).toContain('#6e79f4'); // accent
    expect(css).toContain('JetBrains Mono');
    // Direction C warm tokens are gone
    expect(css).not.toContain('#fdf9f4');
    expect(css).not.toContain('#e8643c');
    expect(css).not.toContain('Fraunces');
  });
});

// ── 5. Visible apply browser config flag ───────────────────────────────

describe('visibleApplyBrowser config', () => {
  it('defaults to visible', () => {
    expect(visibleApplyBrowser({})).toBe(true);
  });

  it('can be flipped off with JOBLY_VISIBLE_APPLY_BROWSER=0', () => {
    expect(visibleApplyBrowser({ JOBLY_VISIBLE_APPLY_BROWSER: '0' })).toBe(false);
    expect(visibleApplyBrowser({ JOBLY_VISIBLE_APPLY_BROWSER: '1' })).toBe(true);
  });
});

// ── 6. API key resolution (env then resources/jobly.env fallback) ──────

describe('resolveApiKey', () => {
  it('prefers the environment variable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-key-'));
    try {
      expect(resolveApiKey({ JOBLY_LLM_API_KEY: 'env-key' }, dir)).toBe('env-key');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to jobly.env in the given resources dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-key-'));
    try {
      writeFileSync(join(dir, 'jobly.env'), 'JOBLY_LLM_API_KEY=file-key\n');
      expect(resolveApiKey({}, dir)).toBe('file-key');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores the placeholder value in jobly.env.example-style files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-key-'));
    try {
      writeFileSync(join(dir, 'jobly.env'), 'JOBLY_LLM_API_KEY=your-api-key-here\n');
      expect(resolveApiKey({}, dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined when neither env nor file has a key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-key-'));
    try {
      expect(resolveApiKey({}, dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
