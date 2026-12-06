// Shared org-wide GitHub -> Discord event router and formatter.
// Consumed by `.github/workflows/discord-bridge.yml` across bmad-code-org repositories.

export const DISCORD_MAX_CONTENT = 2000;
const SLEEP_CHUNK_MS = 30_000;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });
const MARKDOWN_SPECIAL_RE = /[[\]\\*_()`~]/g;
const WRAPPED_URL_RE = /<https?:\/\/[^\s<>]+>/g;
const URL_CANDIDATE_RE = /<https?:\/\/[^\s<>]+>|https?:\/\/[^\s<>]+/g;
const TRAILING_URL_RE = /<?https?:\/\/\S*$/;

const IGNORED_BOT_LOGINS = new Set([
  'dependabot[bot]',
  'renovate[bot]',
  'github-actions[bot]',
]);

const CONTRIBUTOR_CALLOUT_LABELS = new Map([
  ['help wanted', { icon: '🤝', heading: 'Help Wanted' }],
  ['good first issue', { icon: '🌱', heading: 'Good First Issue' }],
]);

export function splitGraphemes(text) {
  return Array.from(GRAPHEME_SEGMENTER.segment(text), (seg) => seg.segment);
}

export function clampToCharBudget(text, maxChars, suffix = '') {
  if (maxChars <= 0) {
    return { text: '', truncated: text.length > 0 };
  }
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const effectiveSuffix = suffix.length <= maxChars ? suffix : '';
  const budget = maxChars - effectiveSuffix.length;
  const kept = [];
  let charCount = 0;
  for (const grapheme of splitGraphemes(text)) {
    if (charCount + grapheme.length > budget) {
      break;
    }
    kept.push(grapheme);
    charCount += grapheme.length;
  }
  let out = kept.join('');
  while (out.endsWith('\\')) {
    let trailingSlashes = 0;
    for (let i = out.length - 1; i >= 0 && out[i] === '\\'; i -= 1) {
      trailingSlashes += 1;
    }
    if (trailingSlashes % 2 === 1) {
      out = out.slice(0, -1);
    } else {
      break;
    }
  }
  return { text: `${out}${effectiveSuffix}`, truncated: true };
}

export function truncateText(input, maxLen, maxChars = DISCORD_MAX_CONTENT) {
  const normalized = String(input ?? '').replaceAll(/[\r\n]+/g, ' ').trim();
  const graphemes = splitGraphemes(normalized);

  const kept = [];
  let charCount = 0;
  let truncated = false;
  for (const grapheme of graphemes) {
    if (kept.length >= maxLen || charCount + grapheme.length > maxChars) {
      truncated = true;
      break;
    }
    kept.push(grapheme);
    charCount += grapheme.length;
  }

  const spaces = kept.filter((g) => g === ' ').length;
  if (spaces < 3 && kept.length > 80) {
    kept.length = 80;
    truncated = true;
  }

  return { text: kept.join(''), truncated };
}

export function stripTrailingUrl(text) {
  return text.replace(TRAILING_URL_RE, '');
}

function extractBalancedUrl(raw) {
  let parenDepth = 0;
  let bracketDepth = 0;
  let end = 0;
  while (end < raw.length) {
    const ch = raw[end];
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth === 0) {
        break;
      }
      parenDepth -= 1;
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      if (bracketDepth === 0) {
        break;
      }
      bracketDepth -= 1;
    }
    end += 1;
  }
  return raw.slice(0, end);
}

export function wrapUrls(text) {
  const input = String(text ?? '');
  const re = new RegExp(URL_CANDIDATE_RE.source, 'g');
  let out = '';
  let lastIndex = 0;
  let match;
  while ((match = re.exec(input)) !== null) {
    const start = match.index;
    const token = match[0];
    out += input.slice(lastIndex, start);
    if (token.startsWith('<') && token.endsWith('>')) {
      out += token;
      lastIndex = start + token.length;
    } else {
      const url = extractBalancedUrl(token);
      out += `<${url}>`;
      lastIndex = start + url.length;
      re.lastIndex = lastIndex;
    }
  }
  out += input.slice(lastIndex);
  return out;
}

export function escapeDiscordMarkdown(text) {
  const input = String(text ?? '');
  let out = '';
  let lastIndex = 0;
  for (const match of input.matchAll(WRAPPED_URL_RE)) {
    const start = match.index ?? 0;
    out += input.slice(lastIndex, start).replaceAll(MARKDOWN_SPECIAL_RE, '\\$&');
    out += match[0];
    lastIndex = start + match[0].length;
  }
  out += input.slice(lastIndex).replaceAll(MARKDOWN_SPECIAL_RE, '\\$&');
  return out;
}

export function formatTitle(rawTitle, maxTitle = 100, maxChars = DISCORD_MAX_CONTENT) {
  const { text, truncated } = truncateText(rawTitle, maxTitle, maxChars);
  const escaped = escapeDiscordMarkdown(text);
  const candidate = truncated ? `${escaped}...` : escaped;
  return clampToCharBudget(candidate, maxChars, '...').text;
}

export function formatBody(rawBody, maxBody = 250, maxChars = DISCORD_MAX_CONTENT) {
  if (!rawBody || maxChars <= 3) {
    return '';
  }
  const prefix = ' · ';
  const innerBudget = maxChars - prefix.length;
  const { text, truncated } = truncateText(rawBody, maxBody, innerBudget);
  const cleaned = truncated ? stripTrailingUrl(text) : text;
  const escaped = escapeDiscordMarkdown(wrapUrls(cleaned));
  const candidate = truncated ? `${escaped}...` : escaped;
  const clamped = clampToCharBudget(candidate, innerBudget, '...').text;
  return clamped ? `${prefix}${clamped}` : '';
}

export function formatLabelPills(labels, repoName) {
  const pills = [];
  if (repoName) {
    pills.push(`\`${repoName}\``);
  }
  const names = (labels ?? [])
    .map((l) => (typeof l === 'string' ? l : l?.name))
    .filter(Boolean);
  const prioritized = [
    ...names.filter((n) => n.startsWith('area:')),
    ...names.filter((n) => n.startsWith('type:')),
    ...names.filter((n) => n === 'help wanted' || n === 'good first issue'),
  ].slice(0, 4);
  for (const tag of prioritized) {
    pills.push(`\`${tag}\``);
  }
  return pills.length > 0 ? `${pills.join(' ')} ` : '';
}

export function buildWebhookPayload(content, { allowedRoles = [] } = {}) {
  const { text } = clampToCharBudget(String(content ?? ''), DISCORD_MAX_CONTENT, '...');
  return {
    content: text,
    allowed_mentions: allowedRoles.length > 0 ? { parse: [], roles: allowedRoles } : { parse: [] },
  };
}

export function isIgnoredBot(login) {
  return IGNORED_BOT_LOGINS.has(String(login ?? '').toLowerCase());
}

export function buildPullRequestPayload(event, { maxTitle = 100, maxBody = 250 } = {}) {
  const pr = event.pull_request;
  if (isIgnoredBot(pr?.user?.login)) {
    return null;
  }
  let icon = '❌';
  let label = 'Closed';
  if (event.action === 'opened') {
    icon = '🔀';
    label = 'New PR';
  } else if (event.action === 'closed' && pr.merged) {
    icon = '🎉';
    label = 'Merged';
  }
  const repoName = event.repository?.name;
  const pills = formatLabelPills(pr.labels, repoName);
  const user = escapeDiscordMarkdown(pr.user?.login ?? 'unknown');
  const shell = `${icon} ${pills}**[${label} #${pr.number}: ](<${pr.html_url}>)**\nby @${user}`;
  const title = formatTitle(pr.title, maxTitle, Math.max(0, DISCORD_MAX_CONTENT - shell.length));
  const header = `${icon} ${pills}**[${label} #${pr.number}: ${title}](<${pr.html_url}>)**\nby @${user}`;
  const body = formatBody(pr.body, maxBody, Math.max(0, DISCORD_MAX_CONTENT - header.length));
  return buildWebhookPayload(`${header}${body}`);
}

export function buildIssuePayload(event, { maxTitle = 100, maxBody = 250 } = {}) {
  const issue = event.issue;
  if (isIgnoredBot(issue?.user?.login)) {
    return null;
  }
  const repoName = event.repository?.name;
  const user = escapeDiscordMarkdown(issue.user?.login ?? 'unknown');

  if (event.action === 'labeled') {
    const addedName = String(event.label?.name ?? '').toLowerCase();
    const callout = CONTRIBUTOR_CALLOUT_LABELS.get(addedName);
    if (!callout) {
      return null;
    }
    const pills = formatLabelPills(issue.labels, repoName);
    const shell = `${callout.icon} ${pills}**[${callout.heading} #${issue.number}: ](<${issue.html_url}>)**\nOpen for community PRs (opened by @${user})`;
    const title = formatTitle(issue.title, maxTitle, Math.max(0, DISCORD_MAX_CONTENT - shell.length));
    const header = `${callout.icon} ${pills}**[${callout.heading} #${issue.number}: ${title}](<${issue.html_url}>)**\nOpen for community PRs (opened by @${user})`;
    const body = formatBody(issue.body, maxBody, Math.max(0, DISCORD_MAX_CONTENT - header.length));
    return buildWebhookPayload(`${header}${body}`);
  }

  if (event.action && event.action !== 'opened') {
    return null;
  }

  const pills = formatLabelPills(issue.labels, repoName);
  const shell = `🐛 ${pills}**[Issue #${issue.number}: ](<${issue.html_url}>)**\nby @${user}`;
  const title = formatTitle(issue.title, maxTitle, Math.max(0, DISCORD_MAX_CONTENT - shell.length));
  const header = `🐛 ${pills}**[Issue #${issue.number}: ${title}](<${issue.html_url}>)**\nby @${user}`;
  const body = formatBody(issue.body, maxBody, Math.max(0, DISCORD_MAX_CONTENT - header.length));
  return buildWebhookPayload(`${header}${body}`);
}

export function buildReleasePayload(event, { maxBody = 600, releaseAlertsRoleId = '' } = {}) {
  const release = event.release;
  if (!release || release.draft) {
    return null;
  }
  const repoName = event.repository?.name ?? 'BMAD-METHOD';
  const tag = release.tag_name ?? '';
  const releaseTitle = release.name && release.name !== tag ? `${tag} (${release.name})` : tag || 'New Release';
  const escapedTitle = escapeDiscordMarkdown(releaseTitle);
  const prereleaseBadge = release.prerelease ? '`prerelease` ' : '';
  const ping = !release.prerelease && releaseAlertsRoleId ? `<@&${releaseAlertsRoleId}> ` : '';
  const allowedRoles = !release.prerelease && releaseAlertsRoleId ? [releaseAlertsRoleId] : [];
  const header = `🚀 ${ping}\`${repoName}\` ${prereleaseBadge}**[Release ${escapedTitle}](<${release.html_url}>)**`;
  const notes = formatBody(release.body, maxBody, Math.max(0, DISCORD_MAX_CONTENT - header.length));
  return buildWebhookPayload(`${header}${notes}`, { allowedRoles });
}

export function buildDiscussionPayload(event, { maxTitle = 100, maxBody = 250 } = {}) {
  const discussion = event.discussion;
  if (!discussion) {
    return null;
  }
  if (event.action !== 'created' && event.action !== 'answered') {
    return null;
  }
  const repoName = event.repository?.name;
  const category = discussion.category?.name ?? 'Discussion';
  const isShowAndTell = category.toLowerCase() === 'show and tell';
  const icon = event.action === 'answered' ? '✅' : isShowAndTell ? '🔥' : '💬';
  const verb = event.action === 'answered' ? 'Answered' : category;
  const user = escapeDiscordMarkdown(discussion.user?.login ?? 'unknown');
  const repoPill = repoName ? `\`${repoName}\` ` : '';
  const shell = `${icon} ${repoPill}**[${verb} #${discussion.number}: ](<${discussion.html_url}>)**\nby @${user}`;
  const title = formatTitle(discussion.title, maxTitle, Math.max(0, DISCORD_MAX_CONTENT - shell.length));
  const header = `${icon} ${repoPill}**[${verb} #${discussion.number}: ${title}](<${discussion.html_url}>)**\nby @${user}`;
  const body = formatBody(discussion.body, maxBody, Math.max(0, DISCORD_MAX_CONTENT - header.length));
  return {
    channel: isShowAndTell && event.action === 'created' ? 'showcase' : 'github_feed',
    payload: buildWebhookPayload(`${header}${body}`),
  };
}

export function parseRetryAfterMs(response, defaultDelayMs, maxDelayMs = Number.POSITIVE_INFINITY) {
  const raw = response?.headers?.get?.('retry-after') ?? response?.headers?.get?.('x-ratelimit-reset-after');
  if (!raw) {
    return defaultDelayMs;
  }
  const trimmed = String(raw).trim();
  const seconds = Number(trimmed);
  if (trimmed !== '' && Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.ceil(seconds * 1000), maxDelayMs);
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.min(Math.max(0, parsedDate - Date.now()), maxDelayMs);
  }
  return defaultDelayMs;
}

async function sleepFullDelay(totalMs, sleepImpl, chunkMs = SLEEP_CHUNK_MS) {
  let remaining = totalMs;
  while (remaining > 0) {
    const step = chunkMs > 0 ? Math.min(remaining, chunkMs) : remaining;
    await sleepImpl(step);
    remaining -= step;
  }
}

export async function postDiscordWebhook(
  webhook,
  payload,
  {
    retries = 2,
    retryDelayMs = 1000,
    maxRetryDelayMs = Number.POSITIVE_INFINITY,
    sleepChunkMs = SLEEP_CHUNK_MS,
    fetchImpl = fetch,
    sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  if (!webhook || !payload) {
    return { sent: false };
  }
  const serialized = JSON.stringify(payload);
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let waitMs = retryDelayMs;
    try {
      const response = await fetchImpl(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serialized,
      });
      if (response.ok) {
        return { sent: true, status: response.status };
      }
      lastError = new Error(`Discord webhook returned HTTP ${response.status}`);
      if (response.status === 429) {
        waitMs = parseRetryAfterMs(response, retryDelayMs, maxRetryDelayMs);
      } else if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        throw lastError;
      }
    } catch (error) {
      if (error === lastError) {
        throw error;
      }
      lastError = error;
    }
    if (attempt < retries && waitMs > 0) {
      await sleepFullDelay(waitMs, sleepImpl, sleepChunkMs);
    }
  }
  throw lastError;
}

export async function routeGitHubEvent(
  context,
  {
    githubFeedWebhook = '',
    releasesWebhook = '',
    showcaseWebhook = '',
    releaseAlertsRoleId = '',
    maxTitle = 100,
    maxBody = 250,
    fetchImpl = fetch,
    sleepImpl,
  } = {},
) {
  const { eventName, payload } = context;
  let targetWebhook = githubFeedWebhook;
  let body = null;

  if (eventName === 'pull_request' || eventName === 'pull_request_target') {
    body = buildPullRequestPayload(payload, { maxTitle, maxBody });
  } else if (eventName === 'issues') {
    body = buildIssuePayload(payload, { maxTitle, maxBody });
  } else if (eventName === 'release') {
    targetWebhook = releasesWebhook || githubFeedWebhook;
    body = buildReleasePayload(payload, { maxBody: Math.max(maxBody, 600), releaseAlertsRoleId });
  } else if (eventName === 'discussion') {
    const built = buildDiscussionPayload(payload, { maxTitle, maxBody });
    if (built) {
      targetWebhook = built.channel === 'showcase' && showcaseWebhook ? showcaseWebhook : githubFeedWebhook;
      body = built.payload;
    }
  } else {
    throw new Error(`Unsupported event for Discord bridge: ${eventName}`);
  }

  if (!body || !targetWebhook) {
    return { sent: false };
  }
  return postDiscordWebhook(targetWebhook, body, { fetchImpl, ...(sleepImpl ? { sleepImpl } : {}) });
}
