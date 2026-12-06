import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDesiredLabels, computeLabelPlan } from './sync-labels.mjs';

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
