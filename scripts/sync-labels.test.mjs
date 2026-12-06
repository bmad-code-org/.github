import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyLabelPlan, buildDesiredLabels, computeLabelPlan, githubRequest } from './sync-labels.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(readFileSync(path.resolve(__dirname, '..', 'labels.json'), 'utf8'));

test('labels.json validates every repo area reference', () => {
  for (const repoName of Object.keys(CONFIG.repos)) {
    const desired = buildDesiredLabels(CONFIG, repoName);
    assert.ok(desired.length >= CONFIG.shared_labels.length);
    const names = new Set(desired.map((l) => l.name.toLowerCase()));
    assert.equal(names.size, desired.length, `Duplicate label in ${repoName}`);
  }
});

test('computeLabelPlan renames in place when target is absent and merges when target exists', () => {
  const desired = buildDesiredLabels(CONFIG, 'BMAD-METHOD');
  const existing = [
    { name: 'v7perview', color: 'd280ab', description: '' },
    { name: 'documentation', color: '0075ca', description: 'old' },
    { name: 'type:docs', color: '0075ca', description: 'Documentation site, guides, README, or help updates' },
    { name: 'after-beta', color: 'aaaaaa', description: '' },
  ];

  const planNoPrune = computeLabelPlan(existing, desired, {
    renames: CONFIG.renames,
    retire: CONFIG.retire,
    prune: false,
  });

  assert.ok(planNoPrune.some((a) => a.type === 'rename' && a.from === 'v7perview' && a.to === 'area:migration'));
  assert.ok(planNoPrune.some((a) => a.type === 'merge_and_delete' && a.from === 'documentation' && a.to === 'type:docs'));
  assert.ok(!planNoPrune.some((a) => a.type === 'delete' && a.name === 'after-beta'));

  const planPrune = computeLabelPlan(existing, desired, {
    renames: CONFIG.renames,
    retire: CONFIG.retire,
    prune: true,
  });
  assert.ok(planPrune.some((a) => a.type === 'delete' && a.name === 'after-beta'));
});

test('githubRequest retries 429 and rate-limit 403 honoring Retry-After and 60s fallback', async () => {
  const sleeps = [];
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    if (calls === 1) {
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '45' }),
        text: async () => 'secondary rate limit',
      };
    }
    if (calls === 2) {
      return {
        ok: false,
        status: 403,
        headers: new Headers(),
        text: async () => 'You have exceeded a secondary rate limit.',
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const data = await githubRequest('tok', 'https://api.github.com/test', {
    fetchImpl: fakeFetch,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.deepEqual(data, { ok: true });
  assert.deepEqual(sleeps, [45_000, 60_000]);

  let permCalls = 0;
  await assert.rejects(
    githubRequest('tok', 'https://api.github.com/forbidden', {
      fetchImpl: async () => {
        permCalls += 1;
        return {
          ok: false,
          status: 403,
          headers: new Headers(),
          text: async () => 'Resource not accessible by integration',
        };
      },
      sleepImpl: async () => {},
    }),
    /failed \(403\)/,
  );
  assert.equal(permCalls, 1);
});

test('applyLabelPlan aborts without deleting source label if migration is incomplete', async () => {
  const deletedLabels = [];
  const fakeFetch = async (url, opts) => {
    const method = opts?.method ?? 'GET';
    if (method === 'GET' && url.includes('/issues?')) {
      return { ok: true, status: 200, json: async () => [{ number: 1 }, { number: 2 }] };
    }
    if (method === 'POST' && url.includes('/issues/')) {
      return { ok: true, status: 200, json: async () => [] };
    }
    if (method === 'DELETE' && url.includes('/issues/')) {
      return { ok: true, status: 204 };
    }
    if (method === 'DELETE' && url.includes('/labels/')) {
      deletedLabels.push(url);
      return { ok: true, status: 204 };
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  await assert.rejects(
    applyLabelPlan(
      'tok',
      'bmad-code-org',
      'BMAD-METHOD',
      [{ type: 'merge_and_delete', from: 'documentation', to: 'type:docs' }],
      { fetchImpl: fakeFetch, maxBatches: 1, pageSize: 2 },
    ),
    /Incomplete label migration/,
  );
  assert.deepEqual(deletedLabels, []);
});
