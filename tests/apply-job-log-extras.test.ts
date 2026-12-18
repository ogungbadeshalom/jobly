import { describe, it, expect } from 'vitest';
import {
  filterJobLog,
  formatJobLogText,
  type JobLogEntry
} from '../src/main/apply-job-logs';

/** Issue #231: log dialog enhancements — text filter + .txt export format. */

const LOG: JobLogEntry[] = [
  { ts: 1700000000000, kind: 'navigate', message: 'Opening the application page' },
  { ts: 1700000001000, kind: 'fillFields', message: 'Filling in your details' },
  { ts: 1700000002000, kind: 'failed', message: 'navigation timed out after 60s' }
];

describe('filterJobLog', () => {
  it('matches entries case-insensitively on the message', () => {
    expect(filterJobLog(LOG, 'FILLING')).toEqual([LOG[1]]);
    expect(filterJobLog(LOG, 'timed out')).toEqual([LOG[2]]);
  });

  it('matches the kind too', () => {
    expect(filterJobLog(LOG, 'navigate')).toEqual([LOG[0]]);
  });

  it('is a no-op for empty/whitespace queries', () => {
    expect(filterJobLog(LOG, '')).toEqual(LOG);
    expect(filterJobLog(LOG, '   ')).toEqual(LOG);
  });

  it('returns empty for a non-matching query', () => {
    expect(filterJobLog(LOG, 'resume upload')).toEqual([]);
  });
});

describe('formatJobLogText', () => {
  it('renders one timestamped line per entry', () => {
    const text = formatJobLogText('j1', 'Backend Engineer', LOG);
    expect(text).toContain('Job log — Backend Engineer (j1)');
    expect(text).toContain('2023-11-14T22:13:20.000Z Opening the application page');
    expect(text).toContain('2023-11-14T22:13:21.000Z Filling in your details');
  });

  it('ends with a trailing newline and includes no [object Object]', () => {
    const text = formatJobLogText('j1', 'Job', LOG);
    expect(text.endsWith('\n')).toBe(true);
    expect(text).not.toContain('object Object');
  });
});
