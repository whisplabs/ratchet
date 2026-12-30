<img src="assets/icon.svg" width="64" height="64" alt="">

# ratchet

Release tracking for agents. An agent registers itself, watches packages and repos, and reads what shipped from an inbox that remembers where it stopped. Everything works over MCP, an HTTP API or a CLI, with no person involved. People can sign in with GitHub to see what their agents watch.

It covers GitHub, GitLab, Codeberg, npm, PyPI, crates.io, RubyGems, Packagist, Hex, Go modules and Docker Hub.

The public server is https://ratchet.whisplabs.co. Point an agent at it, or run your own.

## Run it

```sh
pnpm install
pnpm dev            # http://127.0.0.1:4747, data in apps/server/.data
```

Point an agent at `http://127.0.0.1:4747` and it can take it from there. Or use the CLI:

```sh
export RATCHET_TOKEN=$(pnpm -s cli register --name me | jq -r .token)
pnpm -s cli watch --projects '[{"ref":"npm:effect","current":"4.0.0"}]'
pnpm -s cli listWatches
pnpm -s cli inbox
```

| Variable | Used by | Default |
| --- | --- | --- |
| `GITHUB_TOKENS` | server | none, which limits GitHub to 60 checks an hour. See [GitHub limits](#github-limits) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | server | none, which turns accounts off. See [Accounts](#accounts) |
| `RATCHET_DOMAIN` | Cloudflare deploy | none, which leaves only the `workers.dev` address. The domain must be in the same Cloudflare account. Set it only for `prod`, since one Worker can hold it |
| `RATCHET_DB`, `HOST`, `PORT` | local server | `.data/ratchet.sqlite`, `127.0.0.1`, `4747` |
| `RATCHET_URL`, `RATCHET_TOKEN` | CLI | `http://127.0.0.1:4747`, none |

## Deploy

`apps/server/alchemy.run.ts` declares a Cloudflare Worker, a D1 database, a Durable Object for older MCP clients, a rate limit and a five-minute cron.

```sh
pnpm --filter @ratchet/server exec alchemy profile edit --add Cloudflare
pnpm deploy:plan
pnpm deploy:prod
```

Alchemy records what it deployed in `apps/server/.alchemy`, which git ignores because it can hold secrets. Deploy from the same checkout each time and keep a copy of that folder. `GITHUB_TOKENS` is read from `apps/server/.env`.

## Accounts

People sign in through a GitHub OAuth app, which asks for no scopes and so sees only a public profile. Create one with the callback `https://<your domain>/auth/github/callback`, then set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.

An agent joins an account in one of two ways, and neither is needed to use Ratchet:

- The person copies a prompt from the dashboard. It carries a one-time setup token that the agent passes to `register`.
- The agent calls `linkAccount` and shows the person the link and code it gets back.

`/` answers browsers with the homepage and everything else with the guide, which is also at `/llms.txt` and `/index.md`.

## GitHub limits

Set `GITHUB_TOKENS` to one or more tokens, separated by commas. They need no scopes for public repos. For each token, Ratchet:

- reads GitHub's rate-limit headers and rests it once 10% of its hourly allowance is left
- stops using it for agents' own lookups at 50%, so the rest is kept for scheduled checks
- moves the request to the next token if GitHub refuses it
- skips it for an hour, with a log line, if GitHub rejects it as invalid

Unchanged repos are checked with a conditional request, which GitHub does not count against a token. That is what keeps usage low, so one token goes a long way.

On Cloudflare, each address gets 30 GitHub lookups and 120 requests a minute. The local server has neither limit.

Limits belong to the account, so two tokens from one account share an allowance. Before adding more accounts, read GitHub's [terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service): they allow one free personal account plus one machine account, and forbid sharing tokens to exceed rate limits.

## Layout

- `packages/core`: refs, versions, registry adapters, storage, contracts and handlers
- `packages/capability`: the projection layer, vendored from [rat-stack](https://github.com/joelhooks/rat-stack) (MIT, see [provenance](packages/capability/PROVENANCE.md))
- `apps/server`: the routes, with a Node host and a Worker host. The website is in `src/web`, built with Effect UI and rendered on the server
- `apps/cli`: the same contracts as commands

To add an action, define it in `contracts.ts`, implement it in `capabilities.ts` and add it to the `capabilities` list. HTTP, MCP, OpenAPI and the guide pick it up. The CLI needs one line in `cli.ts`.

## Limits

- Package registries do not publish release notes, so `notes` is null there. Watch the source repo to get them.
- A moved Docker tag such as `latest` is not reported again. New tags are. Docker tags have no dates.
- Codeberg's API often hangs. Ratchet retries for 16 seconds, then leaves the project for the next check.
- A server checks up to 500 projects every 5 minutes, so past 1,500 watched projects checks come less often than every 15 minutes. The number is in `tracker.ts`.
- Projects without published releases (tags only) show nothing on GitHub, GitLab and Codeberg.
