# Provenance

The files in `src/` are copied unmodified from `packages/capability/src` in
[rat-stack](https://github.com/joelhooks/rat-stack) at `a63e5284245bd3f23bb65d57b52f768941749ce0`, except `index.ts`,
which is ours. `tsconfig.base.json` at the repo root comes from the same commit.
They are MIT licensed, see [LICENSE](./LICENSE).

Only the import closure of the HTTP, MCP and CLI projections is here, plus the session bridge
for older MCP clients (`legacy-mcp`).
