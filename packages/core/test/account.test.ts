import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  accountCapabilities,
  capabilities,
  CurrentSession,
  CurrentToken,
  Registry,
  sha256,
  Store,
  Tracker,
} from "../src/index.js";
import { sqliteLayer } from "../src/sqlite.js";

const [register, whoami, linkAccount, , watch] = capabilities;
const [
  overview,
  createSetupToken,
  pendingLink,
  approveLink,
  removeAgent,
  watchFor,
  unwatchFor,
] = accountCapabilities;

const layer = Tracker.layer.pipe(
  Layer.provideMerge(Store.layer),
  Layer.provideMerge(sqliteLayer(":memory:")),
  Layer.provideMerge(
    Layer.succeed(
      Registry,
      Registry.of({
        releases: () =>
          Effect.succeed({
            _tag: "Found" as const,
            etag: null,
            releases: ["2.0.0", "1.0.0"].map((version) => ({
              notes: null,
              prerelease: false,
              publishedAt: null,
              url: `https://example.com/${version}`,
              version,
            })),
          }),
      })
    )
  ),
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response()))
      )
    )
  )
);

/** Signs a person in and returns what runs an effect as them. */
const signIn = Effect.fnUntraced(function* signIn(login: string, githubId: number) {
  const store = yield* Store;
  const personId = yield* store.upsertPerson({
    avatarUrl: null,
    githubId,
    id: `person_${login}`,
    login,
  });
  const token = `session_${login}`;
  yield* store.addSession({
    expiresAt: (yield* Clock.currentTimeMillis) + 60 * 60_000,
    personId,
    tokenHash: yield* sha256(token),
  });

  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentSession, token);
});

const newAgent = Effect.fnUntraced(function* newAgent(name: string) {
  const { agentId, token } = yield* register.handler({ name });

  return {
    agentId,
    as: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.provideService(effect, CurrentToken, token),
  };
});

const failure = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.map(Effect.result(effect), (result) =>
    Result.isFailure(result) ? result.failure._tag : "none"
  );

describe("accounts", () => {
  it.effect("links a working agent once a person approves its code", () =>
    Effect.gen(function* test() {
      const ada = yield* signIn("ada", 1);
      const bob = yield* signIn("bob", 2);
      const agent = yield* newAgent("claude");
      yield* agent.as(
        watch.handler({ projects: [{ current: "1.0.0", ref: "npm:widget" }] })
      );

      const { code, url } = yield* agent.as(linkAccount.handler({}));

      expect(url).toContain(`/connect?code=${code}`);
      expect((yield* agent.as(whoami.handler({}))).linkedTo).toBeNull();
      expect(yield* ada(pendingLink.handler({ code }))).toEqual({
        name: "claude",
        watching: 1,
      });

      yield* ada(approveLink.handler({ code: code.toLowerCase().replace("-", " ") }));

      expect((yield* agent.as(whoami.handler({}))).linkedTo).toBe("ada");
      expect(yield* failure(agent.as(linkAccount.handler({})))).toBe("Refused");
      expect(yield* failure(bob(approveLink.handler({ code })))).toBe("Refused");

      const mine = yield* ada(overview.handler({}));

      expect(mine.person.login).toBe("ada");
      expect(mine.agents[0]?.watches[0]).toMatchObject({
        behind: "major",
        latest: "2.0.0",
        ref: "npm:widget",
      });
      expect((yield* bob(overview.handler({}))).agents).toEqual([]);
    }).pipe(Effect.provide(layer))
  );

  it.effect("spends a setup token once and refuses a stale one", () =>
    Effect.gen(function* test() {
      const ada = yield* signIn("ada", 1);
      const { setupToken } = yield* ada(createSetupToken.handler({}));
      yield* register.handler({ name: "codex", setupToken });

      expect((yield* ada(overview.handler({}))).agents.map(({ name }) => name)).toEqual(["codex"]);
      expect(yield* failure(register.handler({ name: "again", setupToken }))).toBe("Refused");

      const late = yield* ada(createSetupToken.handler({}));
      yield* TestClock.adjust("16 minutes");

      expect(
        yield* failure(register.handler({ name: "late", setupToken: late.setupToken }))
      ).toBe("Refused");
    }).pipe(Effect.provide(layer))
  );

  it.effect("lets link codes and sessions expire", () =>
    Effect.gen(function* test() {
      const ada = yield* signIn("ada", 1);
      const agent = yield* newAgent("claude");
      const { code } = yield* agent.as(linkAccount.handler({}));
      yield* TestClock.adjust("16 minutes");

      expect(yield* failure(ada(approveLink.handler({ code })))).toBe("Refused");

      yield* TestClock.adjust("1 hour");

      expect(yield* failure(ada(overview.handler({})))).toBe("Unauthenticated");
      expect(yield* failure(overview.handler({}))).toBe("Unauthenticated");
    }).pipe(Effect.provide(layer))
  );

  it.effect("keeps people out of each other's agents", () =>
    Effect.gen(function* test() {
      const ada = yield* signIn("ada", 1);
      const bob = yield* signIn("bob", 2);
      const { setupToken } = yield* ada(createSetupToken.handler({}));
      const { agentId, token } = yield* register.handler({ name: "codex", setupToken });
      const target = { agentId, ref: "npm:widget" };

      expect(yield* failure(bob(watchFor.handler(target)))).toBe("Refused");
      expect(yield* failure(bob(removeAgent.handler({ agentId })))).toBe("Refused");

      yield* ada(watchFor.handler(target));
      expect((yield* ada(overview.handler({}))).agents[0]?.watches).toHaveLength(1);
      expect(yield* failure(bob(unwatchFor.handler(target)))).toBe("Refused");
      yield* ada(unwatchFor.handler(target));
      expect((yield* ada(overview.handler({}))).agents[0]?.watches).toEqual([]);

      yield* ada(removeAgent.handler({ agentId }));
      expect(
        yield* failure(
          Effect.provideService(whoami.handler({}), CurrentToken, token)
        )
      ).toBe("Unauthenticated");
    }).pipe(Effect.provide(layer))
  );
});
