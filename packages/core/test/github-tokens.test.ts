import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";

import { makeGithubTokens } from "../src/github-tokens.js";
import type { TokenAnswer } from "../src/github-tokens.js";

const healthy: TokenAnswer = {
  headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4000" },
  status: 200,
};

const pool = (tokens: string) =>
  makeGithubTokens.pipe(
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown({ GITHUB_TOKENS: tokens }))
    )
  );

const answering = (answers: Record<string, TokenAnswer>) => {
  const used: string[] = [];

  return {
    request: (token: Redacted.Redacted<string> | null) =>
      Effect.sync(() => {
        const name = token === null ? "anonymous" : Redacted.value(token);
        used.push(name);

        return answers[name] ?? healthy;
      }),
    used,
  };
};

describe("GITHUB_TOKENS", () => {
  it.effect("spreads projects over every token and keeps each project on one", () =>
    Effect.gen(function* test() {
      const tokens = yield* pool("a, b,c");
      const { request, used } = answering({});

      for (let index = 0; index < 60; index += 1) {
        yield* tokens.run(`github:o/r${index}`, "sweep", request);
      }

      expect(new Set(used)).toEqual(new Set(["a", "b", "c"]));
      yield* tokens.run("github:o/r0", "sweep", request);
      expect(used.at(-1)).toBe(used[0]);
    })
  );

  it.effect("rests a token at the reserve and returns to it after the reset", () =>
    Effect.gen(function* test() {
      const tokens = yield* pool("a");
      const { request, used } = answering({
        a: {
          headers: {
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "500",
            "x-ratelimit-reset": "600",
          },
          status: 200,
        },
      });

      expect((yield* tokens.run("k", "sweep", request))?.status).toBe(200);
      expect(yield* tokens.run("k", "sweep", request)).toBeUndefined();
      expect(used).toHaveLength(1);

      yield* TestClock.adjust("11 minutes");
      expect((yield* tokens.run("k", "sweep", request))?.status).toBe(200);
    })
  );

  it.effect("stops agents' lookups at half the allowance but keeps scheduled checks going", () =>
    Effect.gen(function* test() {
      const tokens = yield* pool("a");
      const { request } = answering({
        a: {
          headers: {
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "2500",
            "x-ratelimit-reset": "600",
          },
          status: 200,
        },
      });

      expect((yield* tokens.run("k", "agent", request))?.status).toBe(200);
      expect(yield* tokens.run("k", "agent", request)).toBeUndefined();
      expect((yield* tokens.run("k", "sweep", request))?.status).toBe(200);
    })
  );

  it.effect.each([
    [401, {}],
    [429, {}],
    [403, { "retry-after": "30" }],
    [403, { "x-ratelimit-remaining": "0" }],
  ] as const)("moves on after a %s refusal", ([status, headers]) =>
    Effect.gen(function* test() {
      const tokens = yield* pool("bad,good");
      const { request, used } = answering({ bad: { headers, status } });

      for (let index = 0; index < 20; index += 1) {
        expect((yield* tokens.run(`k${index}`, "sweep", request))?.status).toBe(200);
      }

      if (status !== 403 || "retry-after" in headers) {
        expect(used.filter((name) => name === "bad")).toHaveLength(1);
      }
    })
  );

  it.effect("does not blame the token for a repo it cannot see", () =>
    Effect.gen(function* test() {
      const tokens = yield* pool("a,b");
      const { request, used } = answering({
        a: { headers: {}, status: 404 },
        b: { headers: {}, status: 404 },
      });

      expect((yield* tokens.run("k", "sweep", request))?.status).toBe(404);
      expect(used).toHaveLength(1);
    })
  );
});
