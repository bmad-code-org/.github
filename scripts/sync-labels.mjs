#!/usr/bin/env node
// Idempotent org-wide GitHub label synchronizer driven by labels.json.
// Defaults to dry-run; pass --apply to mutate GitHub labels and --prune to delete retired labels.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG_PATH = path.resolve(__dirname, '..', 'labels.json');

export function normalizeColor(color) {
  return String(color ?? '').replace(/^#/, '').toLowerCase();
}

export function buildDesiredLabels(config, repoName) {
  const areaKeys = config.repos?.[repoName];
  if (!areaKeys) {
    throw new Error(`Repository "${repoName}" is not listed in labels.json`);
  }
  const desired = [...config.shared_labels];
  for (const key of areaKeys) {
    const spec = config.area_labels?.[key];
    if (!spec) {
      throw new Error(`Unknown area label "${key}" referenced by repo "${repoName}"`);
    }
    desired.push({ name: key, color: spec.color, description: spec.description });
  }
  return desired.map((item) => ({
    name: item.name,
    color: normalizeColor(item.color),
    description: item.description ?? '',
  }));
}

export function computeLabelPlan(existingLabels, desiredLabels, { renames = {}, retire = [], prune = false } = {}) {
  const existingByLower = new Map();
  for (const lbl of existingLabels) {
    existingByLower.set(lbl.name.toLowerCase(), {
      name: lbl.name,
      color: normalizeColor(lbl.color),
      description: lbl.description ?? '',
    });
  }

  const desiredByLower = new Map();
  for (const lbl of desiredLabels) {
    desiredByLower.set(lbl.name.toLowerCase(), lbl);
  }

  const actions = [];
  const handledLegacy = new Set();

  // 1. Handle renames first so existing issues keep their tag history.
  for (const [oldName, newName] of Object.entries(renames)) {
    const oldKey = oldName.toLowerCase();
    const newKey = newName.toLowerCase();
    const existingOld = existingByLower.get(oldKey);
    const desiredTarget = desiredByLower.get(newKey);
    if (!existingOld || !desiredTarget) {
      continue;
    }
    if (oldKey === newKey) {
      continue;
    }
    handledLegacy.add(oldKey);
    if (existingByLower.has(newKey)) {
      actions.push({
        type: 'merge_and_delete',
        from: existingOld.name,
        to: desiredTarget.name,
      });
    } else {
      actions.push({
        type: 'rename',
        from: existingOld.name,
        to: desiredTarget.name,
        color: desiredTarget.color,
        description: desiredTarget.description,
      });
      existingByLower.delete(oldKey);
      existingByLower.set(newKey, { ...desiredTarget });
    }
  }

  // 2. Create missing labels or update drifted colors/descriptions/casing.
  for (const desired of desiredLabels) {
    const key = desired.name.toLowerCase();
    const current = existingByLower.get(key);
    if (!current) {
      actions.push({
        type: 'create',
        name: desired.name,
        color: desired.color,
        description: desired.description,
      });
    } else if (
      current.name !== desired.name ||
      current.color !== desired.color ||
      current.description !== desired.description
    ) {
      actions.push({
        type: 'update',
        currentName: current.name,
        name: desired.name,
        color: desired.color,
        description: desired.description,
      });
    }
  }

  // 3. Retire obsolete labels only when explicitly requested via --prune.
  if (prune) {
    for (const legacyName of retire) {
      const key = legacyName.toLowerCase();
      if (handledLegacy.has(key) || desiredByLower.has(key)) {
        continue;
      }
      const current = existingByLower.get(key);
      if (current) {
        actions.push({ type: 'delete', name: current.name });
      }
    }
  }

  return actions;
}

async function githubRequest(token, url, { method = 'GET', body, fetchImpl = fetch, retries = 3 } = {}) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const res = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) {
      return res.status === 204 ? null : res.json();
    }
    const text = await res.text();
    if ((res.status >= 500 || res.status === 429) && attempt < retries) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    throw new Error(`GitHub API ${method} ${url} failed (${res.status}): ${text}`);
  }
}

async function listAllLabels(token, owner, repo, fetchImpl = fetch) {
  const labels = [];
  for (let page = 1; page <= 20; page += 1) {
    const batch = await githubRequest(
      token,
      `https://api.github.com/repos/${owner}/${repo}/labels?per_page=100&page=${page}`,
      { fetchImpl },
    );
    labels.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }
  return labels;
}

async function migrateLabelIssues(token, owner, repo, fromLabel, toLabel, fetchImpl = fetch) {
  for (let batch = 0; batch < 50; batch += 1) {
    const q = encodeURIComponent(fromLabel);
    const items = await githubRequest(
      token,
      `https://api.github.com/repos/${owner}/${repo}/issues?state=all&labels=${q}&per_page=100&page=1`,
      { fetchImpl },
    );
    if (items.length === 0) {
      break;
    }
    for (const item of items) {
      await githubRequest(
        token,
        `https://api.github.com/repos/${owner}/${repo}/issues/${item.number}/labels`,
        { method: 'POST', body: { labels: [toLabel] }, fetchImpl },
      );
      await githubRequest(
        token,
        `https://api.github.com/repos/${owner}/${repo}/issues/${item.number}/labels/${encodeURIComponent(fromLabel)}`,
        { method: 'DELETE', fetchImpl },
      );
    }
    if (items.length < 100) {
      break;
    }
  }
}

export async function applyLabelPlan(token, owner, repo, actions, { fetchImpl = fetch } = {}) {
  for (const action of actions) {
    const base = `https://api.github.com/repos/${owner}/${repo}/labels`;
    if (action.type === 'rename') {
      await githubRequest(token, `${base}/${encodeURIComponent(action.from)}`, {
        method: 'PATCH',
        body: { new_name: action.to, color: action.color, description: action.description },
        fetchImpl,
      });
    } else if (action.type === 'merge_and_delete') {
      await migrateLabelIssues(token, owner, repo, action.from, action.to, fetchImpl);
      await githubRequest(token, `${base}/${encodeURIComponent(action.from)}`, {
        method: 'DELETE',
        fetchImpl,
      });
    } else if (action.type === 'create') {
      await githubRequest(token, base, {
        method: 'POST',
        body: { name: action.name, color: action.color, description: action.description },
        fetchImpl,
      });
    } else if (action.type === 'update') {
      await githubRequest(token, `${base}/${encodeURIComponent(action.currentName)}`, {
        method: 'PATCH',
        body: { new_name: action.name, color: action.color, description: action.description },
        fetchImpl,
      });
    } else if (action.type === 'delete') {
      await githubRequest(token, `${base}/${encodeURIComponent(action.name)}`, {
        method: 'DELETE',
        fetchImpl,
      });
    }
  }
}

function resolveToken() {
  if (process.env.GITHUB_TOKEN) {
    return process.env.GITHUB_TOKEN.trim();
  }
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error('Set GITHUB_TOKEN or authenticate with gh auth login');
  }
}

function parseArgs(argv) {
  const opts = { config: DEFAULT_CONFIG_PATH, repos: [], apply: false, prune: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '--prune') {
      opts.prune = true;
    } else if (arg === '--repo' && argv[i + 1]) {
      opts.repos.push(argv[++i]);
    } else if (arg === '--config' && argv[i + 1]) {
      opts.config = argv[++i];
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = JSON.parse(readFileSync(opts.config, 'utf8'));
  const token = resolveToken();
  const targetRepos = opts.repos.length > 0
    ? opts.repos.map((r) => (r.includes('/') ? r.split('/')[1] : r))
    : Object.keys(config.repos);

  console.log(`Mode: ${opts.apply ? 'APPLY' : 'DRY-RUN'}${opts.prune ? ' (+PRUNE)' : ''}`);
  for (const repo of targetRepos) {
    const desired = buildDesiredLabels(config, repo);
    const existing = await listAllLabels(token, config.org, repo);
    const plan = computeLabelPlan(existing, desired, {
      renames: config.renames,
      retire: config.retire,
      prune: opts.prune,
    });
    console.log(`\n[${config.org}/${repo}] ${plan.length} change(s)`);
    for (const step of plan) {
      if (step.type === 'rename') {
        console.log(`  RENAME  ${step.from} -> ${step.to} (#${step.color})`);
      } else if (step.type === 'merge_and_delete') {
        console.log(`  MERGE   ${step.from} -> ${step.to} (migrate issues then delete old label)`);
      } else if (step.type === 'create') {
        console.log(`  CREATE  ${step.name} (#${step.color})`);
      } else if (step.type === 'update') {
        console.log(`  UPDATE  ${step.currentName} -> ${step.name} (#${step.color})`);
      } else if (step.type === 'delete') {
        console.log(`  DELETE  ${step.name}`);
      }
    }
    if (opts.apply && plan.length > 0) {
      await applyLabelPlan(token, config.org, repo, plan);
      console.log(`  Applied ${plan.length} change(s).`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
