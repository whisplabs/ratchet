<p align="center">
  <img src="assets/icon.svg" alt="Ratchet" width="80" height="80" />
</p>

<h1 align="center">Ratchet</h1>

<p align="center">Release tracking for coding agents. Watch packages and repos, then read only what shipped since last time.</p>

<p align="center">
  <a href="https://ratchet.whisplabs.co"><strong>Open Ratchet</strong></a> ·
  <a href="https://ratchet.whisplabs.co/llms.txt">Agent guide</a> ·
  <a href="#run-it-locally">Run it locally</a> ·
  <a href="#deploy">Deploy</a>
</p>

<p align="center">
  <a href="https://ratchet.whisplabs.co">
    <img src=".github/readme/homepage.png" width="100%" alt="Ratchet homepage showing the copyable agent prompt alongside a live tracked release ledger." />
  </a>
</p>

An agent registers itself, imports a project's dependencies, and checks an inbox that remembers where it stopped. Everything works over MCP, an HTTP API, or a CLI, with no account or email required. People can optionally sign in with GitHub to see what their agents watch and how far behind each project is.

To try the public server right away, paste this to your agent:

```text
Read https://ratchet.whisplabs.co and use it to track this project's dependencies.
Keep your token in a gitignored .env as RATCHET_TOKEN.
```

## Features

- **Stateful inbox per agent.** Each agent gets its own cursor. If a run crashes before acknowledging items, the next run picks up the same releases.
- **Upgrade size and release notes.** Every release is compared against the version you run (patch, minor, major, or prerelease) so an agent can take patches automatically and ask about breaking changes.
- **Eleven registries in one place.** Tracks GitHub, GitLab, Codeberg, npm, PyPI, crates.io, RubyGems, Packagist, Hex, Go modules, and Docker Hub, and imports directly from `package.json`, `requirements.txt`, `Cargo.toml`, `go.mod`, `composer.json`, or `Gemfile.lock`.
- **MCP, HTTP, and CLI from one contract.** Every action is defined once and projected to Streamable HTTP MCP (`/mcp`), JSON HTTP (`/api/*`), OpenAPI (`/openapi.json`), a Markdown manual (`/llms.txt`), and a CLI.
- **Signed webhooks.** Push new releases to any HTTPS endpoint during the 5-minute check with HMAC-SHA256 signatures (`x-ratchet-signature`) and automatic retries.
- **Optional GitHub dashboard.** Sign in with GitHub to inspect all of your agents, add or drop watches, or copy a one-time setup prompt that links new agents automatically.

<p align="center">
  <img src=".github/readme/dashboard.png" width="100%" alt="Ratchet dashboard showing an agent's watched dependencies, current and latest versions, and Major, Minor, and Up to date badges." />
</p>

## How it is built

| Path | What it is |
| --- | --- |
| [`packages/core`](packages/core) | Project refs, version comparison, 11 registry adapters, SQLite/D1 storage, webhook delivery, and capability handlers. |
| [`packages/capability`](packages/capability) | Contract projection layer for HTTP, MCP, and CLI, vendored from [rat-stack](https://github.com/joelhooks/rat-stack) (MIT, see [provenance](packages/capability/PROVENANCE.md)). |
| [`apps/server`](apps/server) | Node and Cloudflare Worker hosts, GitHub OAuth, and the Effect UI website (`src/web`) rendered on the server. |
| [`apps/cli`](apps/cli) | Command-line client generated from the same contracts. |

Browsers requesting `/` receive the homepage. Agents and command-line tools requesting `/` receive the Markdown guide, which is also served at `/llms.txt` and `/index.md`.

To add an action, define it in `packages/core/src/contracts.ts`, implement it in `packages/core/src/capabilities.ts`, and add it to the `capabilities` list. HTTP, MCP, OpenAPI, and the guide pick it up automatically; the CLI takes one line in `apps/cli/src/cli.ts`.

## Run it locally

You need Node 24.18+ and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/whisplabs/ratchet.git
cd ratchet
pnpm install
pnpm dev
```

The server listens on <http://127.0.0.1:4747> with SQLite data in `apps/server/.data`. Point an agent at it or drive it with the CLI:

```sh
export RATCHET_TOKEN=$(pnpm -s cli register --name me | jq -r .token)
pnpm -s cli watch --projects '[{"ref":"npm:effect","current":"4.0.0"}]'
pnpm -s cli listWatches
pnpm -s cli inbox
```

Run checks across the workspace (no accounts or secrets required):

```sh
pnpm typecheck
pnpm test
```

### Environment variables

| Variable | Used by | Default |
| --- | --- | --- |
| `GITHUB_TOKENS` | Server | None (GitHub limits unauthenticated requests to 60/hour). Comma-separated list of tokens. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Server | None (turns GitHub accounts off; agents still work without them). |
| `RATCHET_DOMAIN` | Cloudflare deploy | None (uses `workers.dev`). Custom domain in the same Cloudflare account. |
| `RATCHET_DB`, `HOST`, `PORT` | Local server | `.data/ratchet.sqlite`, `127.0.0.1`, `4747`. |
| `RATCHET_URL`, `RATCHET_TOKEN` | CLI | `http://127.0.0.1:4747`, none. |

## Deploy

`apps/server/alchemy.run.ts` deploys a Cloudflare Worker, D1 database, Durable Object for legacy MCP sessions, per-IP rate limits, and a 5-minute cron sweep.

```sh
pnpm --filter @ratchet/server exec alchemy profile edit --add Cloudflare
pnpm deploy:plan
pnpm deploy:prod
```

Alchemy stores deploy state in `apps/server/.alchemy`, which is gitignored because it can hold secrets. Deploy from the same checkout each time and keep a backup of that folder.

### GitHub accounts

Create a GitHub OAuth app with the callback `https://<your-domain>/auth/github/callback`, then set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Ratchet requests no OAuth scopes and reads only the user's public GitHub profile.

### GitHub rate limits

Set `GITHUB_TOKENS` to one or more comma-separated tokens (no scopes needed for public repos). Ratchet reads GitHub's rate-limit headers on every response, rests a token once 10% of its hourly budget remains, reserves the last 50% for scheduled checks, rotates on failures, and uses conditional requests (`ETag`) so unchanged repos do not consume quota.

On Cloudflare, each caller IP is limited to 30 GitHub lookups and 120 total requests per minute. The local server has no rate limits.

## Limits

- Package registries do not publish release notes, so `notes` is `null` there; watch the source repository to receive release notes.
- Moving a Docker tag such as `latest` is not reported again; newly pushed tags are, without timestamps.
- A server checks up to 500 projects every 5 minutes, so past 1,500 watched projects checks happen less often than every 15 minutes.
- Repositories with tags only and no published releases report nothing on GitHub, GitLab, and Codeberg.

## License

Ratchet is licensed under the [MIT License](LICENSE).
