import { describe, expect, it } from 'vitest';
import { jobMatchesChatFilters, mergeChatFilters } from '../src/main/chat-job-filters';
import type { ChatFilter } from '../src/main/chat-intent';

// Issue #560 angle 3: vague constraints ("remote only", "not Amazon",
// "over 80k") parsed as filters and applied to the plan pool. A row that
// can't be verified against a filter is LEFT OUT (fail-closed — the repo's
// #397 rule): an unmeasurable salary never qualifies a row for an
// over-80k plan.

const row = (over: Partial<{ title: string; company: string; jobDescription: string }> = {}) => ({
  title: 'Engineer',
  company: 'Acme',
  jobDescription: '',
  ...over
});

describe('jobMatchesChatFilters', () => {
  it('no filters match everything', () => {
    expect(jobMatchesChatFilters(row(), [])).toBe(true);
  });

  it('remoteOnly matches a remote-titled or remote-described row', () => {
    const remote: ChatFilter = { kind: 'remoteOnly' };
    expect(jobMatchesChatFilters(row({ title: 'Remote Frontend Engineer' }), [remote])).toBe(true);
    expect(
      jobMatchesChatFilters(row({ jobDescription: 'This is a fully remote position.' }), [remote])
    ).toBe(true);
    expect(jobMatchesChatFilters(row({ jobDescription: 'On-site in Austin, TX.' }), [remote])).toBe(false);
  });

  it('excludeCompany drops the company, case-insensitively and partially', () => {
    const noAmazon: ChatFilter = { kind: 'excludeCompany', company: 'Amazon' };
    expect(jobMatchesChatFilters(row({ company: 'Amazon' }), [noAmazon])).toBe(false);
    expect(jobMatchesChatFilters(row({ company: 'Amazon Web Services' }), [noAmazon])).toBe(false);
    expect(jobMatchesChatFilters(row({ company: 'amazon.com' }), [noAmazon])).toBe(false);
    expect(jobMatchesChatFilters(row({ company: 'Alibaba' }), [noAmazon])).toBe(true);
  });

  it('minSalary requires a verifiable salary at or above the floor', () => {
    const over80: ChatFilter = { kind: 'minSalary', amount: 80000 };
    expect(jobMatchesChatFilters(row({ jobDescription: 'Salary: $95,000 per year.' }), [over80])).toBe(true);
    expect(jobMatchesChatFilters(row({ jobDescription: 'Pays about $85k.' }), [over80])).toBe(true);
    expect(jobMatchesChatFilters(row({ jobDescription: 'Salary: $70,000.' }), [over80])).toBe(false);
    expect(jobMatchesChatFilters(row({ jobDescription: 'Competitive salary.' }), [over80])).toBe(false);
  });

  it('several filters AND together', () => {
    const filters: ChatFilter[] = [
      { kind: 'remoteOnly' },
      { kind: 'excludeCompany', company: 'Amazon' },
      { kind: 'minSalary', amount: 80000 }
    ];
    expect(
      jobMatchesChatFilters(
        row({ title: 'Remote Engineer', company: 'Stripe', jobDescription: '$120,000 base' }),
        filters
      )
    ).toBe(true);
    expect(
      jobMatchesChatFilters(
        row({ title: 'Remote Engineer', company: 'Amazon', jobDescription: '$120,000 base' }),
        filters
      )
    ).toBe(false);
  });
});

describe('mergeChatFilters — persisted "always" preferences meet the message filters', () => {
  it('both are kept, duplicates collapse', () => {
    const merged = mergeChatFilters(
      [{ kind: 'remoteOnly' }],
      [{ kind: 'remoteOnly' }, { kind: 'excludeCompany', company: 'Amazon' }]
    );
    expect(merged).toEqual([{ kind: 'remoteOnly' }, { kind: 'excludeCompany', company: 'Amazon' }]);
  });

  it('order: persisted preferences first, message filters after', () => {
    const merged = mergeChatFilters(
      [{ kind: 'minSalary', amount: 80000 }],
      [{ kind: 'remoteOnly' }]
    );
    expect(merged).toEqual([{ kind: 'minSalary', amount: 80000 }, { kind: 'remoteOnly' }]);
  });
});
