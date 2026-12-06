import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDiscussionPayload,
  buildIssuePayload,
  buildPullRequestPayload,
  buildReleasePayload,
  routeGitHubEvent,
} from './discord-bridge.mjs';

test('skips automated dependency bot pull requests', () => {
  const payload = buildPullRequestPayload({
    action: 'opened',
    repository: { name: 'BMAD-METHOD' },
    pull_request: {
      number: 99,
      html_url: 'https://github.com/bmad-code-org/BMAD-METHOD/pull/99',
      title: 'chore(deps): bump actions/checkout',
      user: { login: 'dependabot[bot]' },
      labels: [],
      body: 'Bumps checkout.',
    },
  });
  assert.equal(payload, null);
});

test('formats pull request with repo and prioritized area/type pills', () => {
  const payload = buildPullRequestPayload({
    action: 'closed',
    repository: { name: 'BMAD-METHOD' },
    pull_request: {
      merged: true,
      number: 3410,
      html_url: 'https://github.com/bmad-code-org/BMAD-METHOD/pull/3410',
      title: 'feat: add eval runner',
      user: { login: 'alice_dev' },
      labels: [{ name: 'status:in-progress' }, { name: 'type:feature' }, { name: 'area:evals' }],
      body: 'Adds deterministic eval runner.',
    },
  });
  assert.equal(payload.allowed_mentions.parse.length, 0);
  assert.match(payload.content, /^🎉 `BMAD-METHOD` `area:evals` `type:feature` \*\*\[Merged #3410:/);
});

test('emits contributor callout only when help wanted or good first issue is added', () => {
  const ignored = buildIssuePayload({
    action: 'labeled',
    repository: { name: 'bmad-loop' },
    label: { name: 'status:confirmed' },
    issue: {
      number: 12,
      html_url: 'https://github.com/bmad-code-org/bmad-loop/issues/12',
      title: 'Improve retry logging',
      user: { login: 'bob' },
      labels: [{ name: 'area:loop' }],
      body: 'Details',
    },
  });
  assert.equal(ignored, null);

  const callout = buildIssuePayload({
    action: 'labeled',
    repository: { name: 'bmad-loop' },
    label: { name: 'help wanted' },
    issue: {
      number: 12,
      html_url: 'https://github.com/bmad-code-org/bmad-loop/issues/12',
      title: 'Improve retry logging',
      user: { login: 'bob' },
      labels: [{ name: 'area:loop' }, { name: 'help wanted' }],
      body: 'Details',
    },
  });
  assert.match(callout.content, /^🤝 `bmad-loop` `area:loop` `help wanted` \*\*\[Help Wanted #12:/);
});

test('routes published stable releases with Release Alerts role mention and skips drafts', () => {
  const draft = buildReleasePayload({
    release: { draft: true, tag_name: 'v7.3.0', html_url: 'https://example.com' },
  });
  assert.equal(draft, null);

  const stable = buildReleasePayload(
    {
      repository: { name: 'BMAD-METHOD' },
      release: {
        draft: false,
        prerelease: false,
        tag_name: 'v7.3.0',
        name: 'V7.3.0',
        html_url: 'https://github.com/bmad-code-org/BMAD-METHOD/releases/tag/v7.3.0',
        body: 'New Toolsmith features.',
      },
    },
    { releaseAlertsRoleId: '123456789' },
  );
  assert.match(stable.content, /^🚀 <@&123456789> `BMAD-METHOD` \*\*\[Release v7\.3\.0/);
  assert.deepEqual(stable.allowed_mentions, { parse: [], roles: ['123456789'] });

  const pre = buildReleasePayload(
    {
      repository: { name: 'BMAD-METHOD' },
      release: {
        draft: false,
        prerelease: true,
        tag_name: 'v7.3.0-rc.1',
        html_url: 'https://github.com/bmad-code-org/BMAD-METHOD/releases/tag/v7.3.0-rc.1',
        body: 'RC build.',
      },
    },
    { releaseAlertsRoleId: '123456789' },
  );
  assert.doesNotMatch(pre.content, /<@&123456789>/);
  assert.deepEqual(pre.allowed_mentions, { parse: [] });
});

test('routes Show and tell discussions to showcase webhook and releases to releases webhook', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 204 };
  };

  await routeGitHubEvent(
    {
      eventName: 'discussion',
      payload: {
        action: 'created',
        repository: { name: 'BMAD-METHOD' },
        discussion: {
          number: 3398,
          html_url: 'https://github.com/bmad-code-org/BMAD-METHOD/discussions/3398',
          title: 'Built with BMad',
          category: { name: 'Show and tell' },
          user: { login: 'builder' },
          body: 'Demo overview',
        },
      },
    },
    {
      githubFeedWebhook: 'https://discord.invalid/feed',
      showcaseWebhook: 'https://discord.invalid/showcase',
      fetchImpl: fakeFetch,
    },
  );

  await routeGitHubEvent(
    {
      eventName: 'release',
      payload: {
        action: 'published',
        repository: { name: 'bmad-installer' },
        release: {
          draft: false,
          prerelease: false,
          tag_name: 'v7.2.1',
          html_url: 'https://github.com/bmad-code-org/bmad-installer/releases/tag/v7.2.1',
          body: 'Bug fixes.',
        },
      },
    },
    {
      githubFeedWebhook: 'https://discord.invalid/feed',
      releasesWebhook: 'https://discord.invalid/releases',
      fetchImpl: fakeFetch,
    },
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://discord.invalid/showcase');
  assert.match(calls[0].body.content, /^🔥 `BMAD-METHOD` \*\*\[Show and tell #3398:/);
  assert.equal(calls[1].url, 'https://discord.invalid/releases');
  assert.match(calls[1].body.content, /^🚀 `bmad-installer` \*\*\[Release v7\.2\.1/);
});

test('buildDiscussionPayload ignores unsupported actions', () => {
  const ignored = buildDiscussionPayload({
    action: 'edited',
    discussion: { number: 1, title: 'x', html_url: 'https://example.com', user: { login: 'u' } },
  });
  assert.equal(ignored, null);
});
