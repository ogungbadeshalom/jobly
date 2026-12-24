// Issue #420 (LOW, gap 1): "find me frontend jobs" over 20 real JobPond
// listings ranked backend/AI roles in the top-3 while the actual frontend
// roles landed ~16-18. "Best-fit first" ranks ONLY against the resume — the
// query's own noun never weighed against the title/role.
//
// Fix contract: keyword searches score every displayed result against the
// QUERY terms (title/role token overlap weighted highest) BEFORE presenting.
// The query-relevance score is the primary sort key; the resume fit score
// breaks ties. Keyword-less ranked flows keep the pure resume ordering.
import { describe, it, expect } from 'vitest';
import { runJobPondSearch } from '../src/jobpond/search-route.js';
import { queryRelevanceScore, rankJobsByQuery } from '../src/jobpond/fit-score.js';

// A backend/AI-leaning resume: pure resume-fit loves the backend/AI listings.
const RESUME = {
  title: 'Backend Engineer',
  skills: ['python', 'pytorch', 'machine learning', 'docker', 'kubernetes', 'aws', 'sql', 'golang'],
  summary: 'Machine learning infrastructure engineer.',
  text: ''
};

const job = (i: number, title: string, description = '') => ({
  id: `https://ats.example/${i}`,
  title,
  company: 'Acme',
  location: 'Remote',
  url: `https://ats.example/${i}`,
  source: 'greenhouse',
  description,
  fit_score: null
});

function fakeFetch(body: unknown) {
  return ((() => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })) as unknown as typeof fetch);
}

const LISTINGS = [
  job(1, 'Senior Machine Learning Engineer', 'Build large-scale ML pipelines with PyTorch and Python. Deep learning, model training, AWS.'),
  job(2, 'AI Research Engineer', 'Applied AI research: LLMs, PyTorch, distributed training on Kubernetes.'),
  job(3, 'Backend Engineer — Data Platform', 'Golang and Python services, SQL, Kafka, AWS. No UI work.'),
  job(4, 'Frontend Engineer', 'Build polished web UIs with React and TypeScript. CSS, accessibility, design systems.'),
  job(5, 'Staff Backend Engineer', 'Distributed systems in Go, Postgres, Kubernetes.'),
  job(6, 'Machine Learning Ops Engineer', 'MLOps: model serving, Docker, Kubernetes, Python.'),
  job(7, 'Frontend Developer', 'React, TypeScript, component libraries, responsive design.'),
  job(8, 'Data Engineer', 'SQL, Airflow, dbt, warehouse modeling.'),
  job(9, 'AI Platform Engineer', 'GPU infrastructure, PyTorch serving, Kubernetes operators.'),
  job(10, 'Senior Frontend Engineer', 'Own the React front-end: TypeScript, testing, performance.'),
  job(11, 'Site Reliability Engineer', 'Terraform, Kubernetes, observability.'),
  job(12, 'Frontend Engineer — Design Systems', 'React + TypeScript design system components.'),
  job(13, 'Quantitative Developer', 'C++, low-latency pricing systems.'),
  job(14, 'Junior Backend Engineer', 'Python APIs, Postgres, REST.'),
  job(15, 'Deep Learning Scientist', 'Novel architectures, PyTorch, publications.'),
  job(16, 'Mobile Engineer', 'Swift and Kotlin app development.'),
  job(17, 'Frontend Engineer (Web)', 'JavaScript, React, webpack bundling.'),
  job(18, 'NLP Engineer', 'Transformer models, PyTorch, Python.'),
  job(19, 'Platform Security Engineer', 'Threat modeling, IAM, AWS security.'),
  job(20, 'Full Stack Engineer', 'Half backend (Go, SQL), half frontend (React).')
];

describe('#420 query-term ranking: the query noun outweighs resume fit', () => {
  it('the repro: frontend roles outrank backend/AI roles for "find me frontend jobs"', async () => {
    const r = await runJobPondSearch(
      'http://vps.test:3120',
      { keywords: ['frontend', 'jobs'], limit: 100 },
      { getResume: () => RESUME, fetchImpl: fakeFetch({ jobs: LISTINGS }) }
    );
    const titles = (r.jobs as Array<{ title: string }>).map((j) => j.title);
    const top3 = titles.slice(0, 3);
    expect(top3.some((t) => /frontend/i.test(t))).toBe(true);
    const firstBackendOrAi = titles.findIndex((t) => /machine learning|ai research|backend/i.test(t));
    const firstFrontend = titles.findIndex((t) => /frontend/i.test(t));
    expect(firstFrontend).toBeLessThan(firstBackendOrAi);
    // and no backend/AI role sits above every frontend role
    const lastFrontend = titles.map((t) => /frontend/i.test(t)).lastIndexOf(true);
    expect(firstBackendOrAi).toBeGreaterThan(0); // frontend roles occupy the very top
    expect(lastFrontend).toBeGreaterThan(firstBackendOrAi);
  });

  it('title overlap is weighted highest (unit)', () => {
    const frontend = queryRelevanceScore(['frontend'], job(1, 'Frontend Engineer'));
    const mentionOnly = queryRelevanceScore(['frontend'], job(2, 'Backend Engineer', 'Works with the frontend team sometimes.'));
    expect(frontend).toBeGreaterThan(mentionOnly);
    expect(mentionOnly).toBeGreaterThan(0);
  });

  it('a job matching no query token keeps its resume-fit position (no relevance → fit tie-break)', () => {
    const ranked = rankJobsByQuery(
      ['quantum'],
      [
        { ...job(1, 'Backend Engineer'), fit: { score: 90 } },
        { ...job(2, 'Frontend Engineer'), fit: { score: 70 } }
      ]
    );
    expect(ranked.map((j) => j.title)).toEqual(['Backend Engineer', 'Frontend Engineer']);
  });

  it('relevance is the primary key, fit only breaks ties', () => {
    const ranked = rankJobsByQuery(
      ['frontend'],
      [
        { ...job(1, 'Frontend Engineer'), fit: { score: 40 } },
        { ...job(2, 'Backend Engineer'), fit: { score: 95 } }
      ]
    );
    expect(ranked[0].title).toBe('Frontend Engineer');
  });

  it('no keywords → keyword-less ranked flow is NOT re-ranked by query terms', async () => {
    const r = await runJobPondSearch(
      'http://vps.test:3120',
      {},
      { getResume: () => RESUME, fetchImpl: fakeFetch({ jobs: [job(1, 'Whatever')] }) }
    );
    expect((r.jobs[0] as { queryRelevance?: number }).queryRelevance).toBeUndefined();
  });

  it('no resume + keywords → jobs still come back query-ranked (unscored fit)', async () => {
    const r = await runJobPondSearch(
      'http://vps.test:3120',
      { keywords: ['frontend'] },
      {
        getResume: () => null,
        fetchImpl: fakeFetch({ jobs: [job(1, 'Backend Engineer'), job(2, 'Frontend Engineer', 'React UIs')] })
      }
    );
    const titles = (r.jobs as Array<{ title: string }>).map((j) => j.title);
    expect(titles[0]).toBe('Frontend Engineer');
    expect((r.jobs[0] as { fit?: unknown }).fit).toBeNull();
  });

  it('the query terms still reach the network (the #243 contract is unchanged)', async () => {
    const calls: string[] = [];
    const fetchImpl = ((url: string) => {
      calls.push(url);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ jobs: [] }) });
    }) as unknown as typeof fetch;
    await runJobPondSearch(
      'http://vps.test:3120',
      { keywords: ['frontend', 'jobs'] },
      { getResume: () => RESUME, fetchImpl }
    );
    expect(calls.some((u) => u.includes('/pool/search') && decodeURIComponent(u).includes('frontend'))).toBe(true);
  });
});
