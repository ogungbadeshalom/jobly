import { describe, it, expect } from 'vitest';
import {
  classifyInterviewSignal,
  domainOf,
  senderMatchesJob,
  type ScanEmail
} from '../src/main/interview-detect';

/**
 * Issue #154: interview detection. Deterministic signal classifier over
 * read-only INBOX scans. Three canned interview emails must be caught; three
 * noise emails must be ignored. Borderline emails land in the review list —
 * never auto-claimed.
 */

const INTERVIEW_EMAILS: ScanEmail[] = [
  {
    uid: 1,
    from: 'recruiting@acme.com',
    subject: 'Interview invitation — Senior Software Engineer',
    snippet: 'We would like to invite you to interview for the Senior Software Engineer role. Please pick a time.'
  },
  {
    uid: 2,
    from: 'no-reply@globex.com',
    subject: 'Next steps: schedule a call with our team',
    snippet: 'Congratulations! The hiring team would like to schedule a call with you this week.'
  },
  {
    uid: 3,
    from: 'hr@initech.com',
    subject: 'Invitation: 45-minute chat with our engineering manager',
    body: 'Hi, can we book a 45-minute chat Thursday at 3pm? Here is the calendar invite.'
  }
];

const NOISE_EMAILS: ScanEmail[] = [
  {
    uid: 4,
    from: 'noreply@jobpond.io',
    subject: 'Your weekly job digest',
    snippet: '10 new jobs match your profile this week.'
  },
  {
    uid: 5,
    from: 'newsletter@techmail.com',
    subject: 'How to stand out in a technical interview',
    snippet: 'Blog post: tips to ace your next interview.'
  },
  {
    uid: 6,
    from: 'notifications@linkedin.com',
    subject: 'You appeared in 12 searches this week',
    snippet: 'Your profile was viewed by recruiters.'
  }
];

describe('domainOf', () => {
  it('extracts the registrable domain from an email address', () => {
    expect(domainOf('recruiting@acme.com')).toBe('acme.com');
    expect(domainOf('no-reply@jobs.globex.com')).toBe('globex.com');
  });

  it('extracts the domain from a URL', () => {
    expect(domainOf('https://boards.greenhouse.io/acme/jobs/1')).toBe('greenhouse.io');
    expect(domainOf('https://acme.com/careers/apply')).toBe('acme.com');
  });

  it('returns null for garbage', () => {
    expect(domainOf('not-an-email')).toBeNull();
    expect(domainOf('')).toBeNull();
  });
});

describe('senderMatchesJob', () => {
  it('matches when the sender domain equals the job URL domain', () => {
    expect(senderMatchesJob('hr@acme.com', 'https://acme.com/careers/1')).toBe(true);
  });

  it('matches registrable-domain suffixes (jobs.acme.com vs acme.com)', () => {
    expect(senderMatchesJob('hr@jobs.acme.com', 'https://acme.com/careers/1')).toBe(true);
  });

  it('does not match unrelated domains', () => {
    expect(senderMatchesJob('newsletter@techmail.com', 'https://acme.com/careers/1')).toBe(false);
  });
});

describe('classifyInterviewSignal', () => {
  it('catches the 3 canned interview emails with high confidence', () => {
    for (const e of INTERVIEW_EMAILS) {
      const r = classifyInterviewSignal(e);
      expect(r.signal).toBe('interview');
      expect(r.confidence).toBe('high');
      expect(r.matchedSignals.length).toBeGreaterThan(0);
    }
  });

  it('ignores the 3 noise emails (no interview signal)', () => {
    for (const e of NOISE_EMAILS) {
      const r = classifyInterviewSignal(e);
      expect(r.signal).not.toBe('interview');
    }
  });

  it('sends borderline emails to the review list, never auto-claimed', () => {
    // Mentions "interview" but as advice content, from an unrelated domain —
    // a weak signal: goes to review, not high-confidence claim.
    const borderline: ScanEmail = {
      uid: 7,
      from: 'advice@careersblog.com',
      subject: 'Interview prep checklist',
      snippet: 'A great interview starts with preparation. Read our guide.'
    };
    const r = classifyInterviewSignal(borderline);
    expect(r.signal).toBe('review');
    expect(r.confidence).not.toBe('high');
  });

  it('is deterministic — same input, same verdict', () => {
    const a = classifyInterviewSignal(INTERVIEW_EMAILS[0]);
    const b = classifyInterviewSignal(INTERVIEW_EMAILS[0]);
    expect(a).toEqual(b);
  });
});
