import React, { useEffect, useState } from 'react';

/**
 * Onboarding wizard (v2): first launch → resume → profile confirm → common
 * answers → chat unlocks. Skippable via "Skip for now" — skipped users can
 * chat freely but applications stay blocked until required profile info +
 * email access exist (the agent never guesses).
 */

interface ResumeView {
  title: string;
  skills: string[];
  summary: string;
  fileName: string;
  name?: string;
  email?: string;
  phone?: string;
}

const COMMON_QUESTIONS = [
  'Are you authorized to work in the US?',
  'What is your notice period?',
  'What are your salary expectations?'
] as const;

export default function OnboardingWizard(props: {
  onDone: () => void;
  onSkip: () => void;
}): React.ReactElement {
  const [step, setStep] = useState(0);
  const [resume, setResume] = useState<ResumeView | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [profile, setProfile] = useState({ name: '', email: '', phone: '', location: '' });
  const [answers, setAnswers] = useState<Record<string, string>>({});

  useEffect(() => {
    window.jobly.getResume().then((r) => {
      const rv = r as ResumeView | null;
      setResume(rv);
      if (rv) {
        setProfile((p) => ({
          ...p,
          name: rv.name ?? p.name,
          email: rv.email ?? p.email,
          phone: rv.phone ?? p.phone
        }));
      }
    });
    window.jobly.getSettings().then((s) => {
      const sp = (s as { profile?: typeof profile }).profile;
      if (sp) setProfile((p) => ({ ...p, name: p.name || sp.name, email: p.email || sp.email, phone: p.phone || sp.phone, location: p.location || sp.location }));
    });
  }, []);

  const upload = async () => {
    setResumeBusy(true);
    try {
      const r = (await window.jobly.uploadResume()) as { ok: boolean };
      if (r?.ok) {
        const rv = (await window.jobly.getResume()) as ResumeView | null;
        setResume(rv);
        if (rv) {
          setProfile((p) => ({
            ...p,
            name: rv.name ?? p.name,
            email: rv.email ?? p.email,
            phone: rv.phone ?? p.phone
          }));
        }
      }
    } finally {
      setResumeBusy(false);
    }
  };

  const skip = async () => {
    await window.jobly.setOnboardingStatus('skipped');
    props.onSkip();
  };

  const finish = async () => {
    await window.jobly.setProfile(profile);
    const seeded = COMMON_QUESTIONS.map((q) => ({ question: q, answer: answers[q] ?? '' }));
    await window.jobly.seedOnboardingAnswers(seeded);
    await window.jobly.setOnboardingStatus('completed');
    props.onDone();
  };

  return (
    // Issue #386: chat-first — onboarding is a docked, dismissible card, NOT a
    // full-screen aria-modal overlay. The dock is pointer-events:none so
    // nothing outside the card (the composer included) is ever intercepted;
    // only the card itself re-enables pointer events. Skip stays one click away.
    <div className="onboarding-dock" role="dialog" aria-label="Welcome to Jobly">
      <div className="modal onboarding-modal">
        <div className="onboarding-head">
          <h2>Welcome to Jobly</h2>
          <button className="link-btn" onClick={skip}>
            Skip for now
          </button>
        </div>
        <p className="hint">
          Step {step + 1} of 3 — applications stay locked until your profile and email access
          are set up. You can chat either way.
        </p>

        {step === 0 && (
          <div className="form-col">
            <h3>Your resume</h3>
            {resume ? (
              <>
                <p className="success-line">Parsed: {resume.fileName}</p>
                <div className="resume-skills">
                  {resume.skills.slice(0, 10).map((s) => (
                    <span key={s} className="skill-chip">
                      {s}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <div className="empty">No resume yet — upload a PDF or DOCX.</div>
            )}
            <button className="secondary-btn" onClick={upload} disabled={resumeBusy}>
              {resumeBusy ? 'Parsing…' : resume ? 'Upload a different resume' : 'Upload resume'}
            </button>
            <button className="primary-btn" onClick={() => setStep(1)}>
              Continue
            </button>
          </div>
        )}

        {step === 1 && (
          <div className="form-col">
            <h3>Confirm your profile</h3>
            <label htmlFor="ob-name">Full name</label>
            <input
              id="ob-name"
              autoComplete="name"
              value={profile.name}
              onChange={(e) => setProfile({ ...profile, name: e.target.value })}
            />
            <label htmlFor="ob-email">Email</label>
            <input
              id="ob-email"
              type="email"
              autoComplete="email"
              spellCheck={false}
              value={profile.email}
              onChange={(e) => setProfile({ ...profile, email: e.target.value })}
            />
            <label htmlFor="ob-phone">Phone</label>
            <input
              id="ob-phone"
              type="tel"
              autoComplete="tel"
              value={profile.phone}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
            />
            <label htmlFor="ob-location">Location</label>
            <input
              id="ob-location"
              autoComplete="off"
              value={profile.location}
              onChange={(e) => setProfile({ ...profile, location: e.target.value })}
            />
            <button className="primary-btn" onClick={() => setStep(2)}>
              Continue
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="form-col">
            <h3>A few common answers</h3>
            <p className="hint">Saved to your answers library — edit or delete them in Settings any time.</p>
            {COMMON_QUESTIONS.map((q) => (
              <React.Fragment key={q}>
                <label htmlFor={`obq-${q.slice(0, 12)}`}>{q}</label>
                <input
                  id={`obq-${q.slice(0, 12)}`}
                  value={answers[q] ?? ''}
                  onChange={(e) => setAnswers({ ...answers, [q]: e.target.value })}
                />
              </React.Fragment>
            ))}
            <button className="primary-btn" onClick={finish}>
              Finish
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
