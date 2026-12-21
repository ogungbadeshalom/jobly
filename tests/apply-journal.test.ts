import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyJournal } from '../src/main/apply-journal';

/**
 * PR-J §Apply journal: append-only JSONL in apply-state/, one line per step,
 * human-readable and readable back.
 */

const dirs: string[] = [];
function tmpJournal(): ApplyJournal {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-journal-test-'));
  dirs.push(dir);
  return new ApplyJournal(dir);
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('apply journal', () => {
  it('appends one JSONL entry per step', () => {
    const j = tmpJournal();
    j.append({ jobId: 'j1', title: 'Senior Eng', company: 'Acme', step: 'FILL', result: 'ok', taxonomy: null, detail: 'fields=14' });
    j.append({ jobId: 'j1', title: 'Senior Eng', company: 'Acme', step: 'SUBMIT', result: 'UNKNOWN_SUBMIT', taxonomy: 'UNKNOWN_SUBMIT', detail: 'process killed post-click' });
    const file = join(dirs[0], 'apply-state', 'apply-journal.jsonl');
    expect(existsSync(file)).toBe(true);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]);
    expect(first.jobId).toBe('j1');
    expect(first.step).toBe('FILL');
    expect(first.result).toBe('ok');
    expect(typeof first.timestamp).toBe('string');
  });

  it('is append-only: re-opening preserves earlier entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-journal-test-'));
    dirs.push(dir);
    const a = new ApplyJournal(dir);
    a.append({ jobId: 'j1', title: 't', company: 'c', step: 'FILL', result: 'ok', taxonomy: null });
    const b = new ApplyJournal(dir);
    b.append({ jobId: 'j2', title: 't2', company: 'c2', step: 'SUBMIT', result: 'SUBMITTED', taxonomy: null });
    const file = join(dir, 'apply-state', 'apply-journal.jsonl');
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).jobId).toBe('j1');
    expect(JSON.parse(lines[1]).jobId).toBe('j2');
  });

  it('read() returns entries oldest-first', () => {
    const j = tmpJournal();
    j.append({ jobId: 'j1', title: 't', company: 'c', step: 'FILL', result: 'ok', taxonomy: null });
    j.append({ jobId: 'j1', title: 't', company: 'c', step: 'SUBMIT', result: 'UNKNOWN_SUBMIT', taxonomy: 'UNKNOWN_SUBMIT' });
    const entries = j.read();
    expect(entries).toHaveLength(2);
    expect(entries[0].step).toBe('FILL');
    expect(entries[1].taxonomy).toBe('UNKNOWN_SUBMIT');
  });
});
