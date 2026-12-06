# GitHub Labels and Discord Bridge

This repository holds the canonical label taxonomy and reusable GitHub-to-Discord workflow shared across `bmad-code-org`.

## Org-Wide Label Sync

`labels.json` defines shared `type:*`, `status:*`, `priority:*`, and contributor labels (`good first issue`, `help wanted`) alongside repo-scoped `area:*` labels.

Run a dry-run preview against any repository before applying changes:

```bash
node scripts/sync-labels.mjs --repo bmad-code-org/BMAD-METHOD
```

Apply renames and missing labels (preserving all existing open and closed issue links):

```bash
node scripts/sync-labels.mjs --repo bmad-code-org/BMAD-METHOD --apply
```

Retire legacy labels listed under `retire` once open issues are migrated:

```bash
node scripts/sync-labels.mjs --repo bmad-code-org/BMAD-METHOD --apply --prune
```

You can also run the same workflow from GitHub Actions (`Sync Org Labels`), which defaults to dry-run mode.

To run `Sync Org Labels` with `apply` checked (or to target private repositories), add a repository secret named `ORG_LABEL_SYNC_TOKEN` in `bmad-code-org/.github` Settings -> Secrets and variables -> Actions. Use a fine-grained personal access token or GitHub App token with `Issues: Read and write` (which covers label writes) across every target repository listed in `labels.json`. Dry-run mode falls back to `GITHUB_TOKEN` for read-only previews of public repositories, while `apply` fails fast if `ORG_LABEL_SYNC_TOKEN` is missing.

## Org-Level Discord Webhooks

Configure these GitHub organization Actions secrets once in `bmad-code-org` Settings -> Secrets and variables -> Actions:

- `DISCORD_GITHUB_FEED_WEBHOOK`: webhook targeting `#🔔┃github-feed` (issues, PRs, help-wanted callouts, non-showcase discussions).
- `DISCORD_RELEASES_WEBHOOK`: webhook targeting `#🚀┃releases-changelog` (published releases only).
- `DISCORD_SHOWCASE_WEBHOOK` (optional): webhook targeting `#🔥┃showcase` (routes GitHub Discussions in `Show and tell`; falls back to `#🔔┃github-feed` if unset).

## Wiring Any Repository to the Bridge

Add `.github/workflows/discord.yaml` in any `bmad-code-org` repository to route issues, PRs, releases, and discussions through the shared workflow. Use `pull_request_target` so external fork PR notifications receive organization webhook secrets; the reusable workflow only checks out `bmad-code-org/.github@main` and never checks out or executes PR code:

```yaml
name: Discord Bridge

on:
  issues:
    types: [opened, labeled]
  pull_request_target:
    types: [opened, closed]
  release:
    types: [published]
  discussion:
    types: [created, answered]

permissions:
  contents: read

jobs:
  bridge:
    uses: bmad-code-org/.github/.github/workflows/discord-bridge.yml@main
    with:
      release_alerts_role_id: ${{ vars.DISCORD_RELEASE_ALERTS_ROLE_ID }}
    secrets:
      DISCORD_GITHUB_FEED_WEBHOOK: ${{ secrets.DISCORD_GITHUB_FEED_WEBHOOK }}
      DISCORD_RELEASES_WEBHOOK: ${{ secrets.DISCORD_RELEASES_WEBHOOK }}
      DISCORD_SHOWCASE_WEBHOOK: ${{ secrets.DISCORD_SHOWCASE_WEBHOOK }}
```

For repositories whose automated release workflow publishes releases with `GITHUB_TOKEN` (which suppresses downstream `on: release` workflows), invoke the same reusable workflow from a post-publish job with `release_tag` set to the newly created tag.
