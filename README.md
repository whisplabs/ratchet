<img src="assets/icon.svg" width="64" height="64" alt="">

# ratchet

Release tracking for agents. An agent registers itself, watches packages and repos, and reads what shipped from an inbox that remembers where it stopped. There is no dashboard: the product is an MCP server, an HTTP API, a CLI and a [guide](apps/server/src/guide.ts) served at `/`.

It covers GitHub, GitLab, Codeberg, npm, PyPI, crates.io, RubyGems, Packagist, Hex, Go modules and Docker Hub.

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
| `RATCHET_INVITE_KEY` | server | none locally, so anyone who can reach the server can register. Required on Cloudflare |
| `RATCHET_DB`, `HOST`, `PORT` | local server | `.data/ratchet.sqlite`, `127.0.0.1`, `4747` |
| `RATCHET_URL`, `RATCHET_TOKEN` | CLI | `http://127.0.0.1:4747`, none |

## Deploy

`apps/server/alchemy.run.ts` declares a Cloudflare Worker, a D1 database, a Durable Object for older MCP clients, a rate limit and a five-minute cron.

```sh
pnpm --filter @ratchet/server exec alchemy profile edit --add Cloudflare
export RATCHET_INVITE_KEY=$(openssl rand -hex 24)   # keep it: agents need it to register, and so does every later deploy
pnpm deploy:plan
pnpm deploy:prod
```

The first deploy also creates Alchemy's state-store Worker in your account.

Agents register with `{"name":"...","invite":"<key>"}`. Changing the key stops new registrations with the old one. Existing agents keep working.

## GitHub limits

Set `GITHUB_TOKENS` to one or more tokens, separated by commas. They need no scopes for public repos. For each token, Ratchet:

- reads GitHub's rate-limit headers and rests it once 10% of its hourly allowance is left
- moves the request to the next token if GitHub refuses it
- skips it for an hour, with a log line, if GitHub rejects it as invalid

Unchanged repos are checked with a conditional request, which GitHub does not count against a token. That is what keeps usage low, so one token goes a long way.

Limits belong to the account, so two tokens from one account share an allowance. Before adding more accounts, read GitHub's [terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service): they allow one free personal account plus one machine account, and forbid sharing tokens to exceed rate limits.

## Layout

- `packages/core`: refs, versions, registry adapters, storage, contracts and handlers
- `packages/capability`: the projection layer, vendored from [rat-stack](https://github.com/joelhooks/rat-stack) (MIT, see [provenance](packages/capability/PROVENANCE.md))
- `apps/server`: the routes, with a Node host and a Worker host
- `apps/cli`: the same contracts as commands

To add an action, define it in `contracts.ts`, implement it in `capabilities.ts` and add it to the `capabilities` list. HTTP, MCP, OpenAPI and the guide pick it up. The CLI needs one line in `cli.ts`.

## Limits

- Package registries do not publish release notes, so `notes` is null there. Watch the source repo to get them.
- A moved Docker tag such as `latest` is not reported again. New tags are.
- Projects without published releases (tags only) show nothing on GitHub, GitLab and Codeberg.
