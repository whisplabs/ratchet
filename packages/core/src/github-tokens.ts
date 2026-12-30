import { Clock, Config, Effect, Option, Redacted } from "effect";

type Token = Redacted.Redacted<string> | null;

/** Who a request is for. Scheduled checks serve every watcher, so they may spend more of the allowance. */
export type Purpose = "agent" | "sweep";

interface Slot {
  readonly token: Token;
  readonly blockedUntil: Record<Purpose, number>;
}

export interface TokenAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

/** Share of each token's hourly allowance left unspent, so agents' lookups cannot starve scheduled checks. */
const RESERVE: Record<Purpose, number> = { agent: 0.5, sweep: 0.1 };
const REJECTED_FOR = 60 * 60 * 1000;
const DEFAULT_PAUSE = 60 * 1000;

const numeric = (value: string | undefined) => {
  const parsed = value === undefined ? Number.NaN : Number(value);

  return Number.isFinite(parsed) ? parsed : undefined;
};

/** When a token may be used again, or undefined if this answer says nothing against it. */
const blockedUntil = (
  { headers, status }: TokenAnswer,
  purpose: Purpose,
  now: number
) => {
  if (status === 401) {
    return now + REJECTED_FOR;
  }

  const limit = numeric(headers["x-ratelimit-limit"]);
  const remaining = numeric(headers["x-ratelimit-remaining"]);
  const reset = numeric(headers["x-ratelimit-reset"]);
  const retryAfter = numeric(headers["retry-after"]);

  if (retryAfter !== undefined && (status === 403 || status === 429)) {
    return now + retryAfter * 1000;
  }

  if (limit !== undefined && remaining !== undefined && remaining <= limit * RESERVE[purpose]) {
    return reset === undefined ? now + DEFAULT_PAUSE : reset * 1000;
  }

  return status === 429 ? now + DEFAULT_PAUSE : undefined;
};

/** True when the same request is worth repeating with another token. */
const wasRefused = ({ headers, status }: TokenAnswer) =>
  status === 401 ||
  status === 429 ||
  (status === 403 &&
    (headers["retry-after"] !== undefined ||
      headers["x-ratelimit-remaining"] === "0"));

const hash = (text: string) => {
  let value = 5381;

  for (const character of text) {
    value = (value * 33 + (character.codePointAt(0) ?? 0)) % 2 ** 32;
  }

  return value;
};

/**
 * Spreads GitHub requests over every token in GITHUB_TOKENS (comma separated).
 * A project keeps the same token while that token is healthy, because GitHub may
 * vary ETags by caller. Limits are per account, so two tokens of one account add nothing.
 */
export const makeGithubTokens = Effect.gen(function* makeGithubTokens() {
  const configured = yield* Config.option(Config.Redacted("GITHUB_TOKENS"));

  const tokens = Option.match(configured, {
    onNone: () => [],
    onSome: (value) =>
      Redacted.value(value)
        .split(",")
        .map((token) => token.trim())
        .filter((token) => token !== "")
        .map((token) => Redacted.make(token)),
  });

  const slots: readonly Slot[] = (tokens.length === 0 ? [null] : tokens).map(
    (token): Slot => ({
      blockedUntil: { agent: 0, sweep: 0 },
      token,
    })
  );

  /** Runs a request with a healthy token, moving on when one is refused. Undefined means none is healthy. */
  const run = Effect.fnUntraced(function* run<A extends TokenAnswer, E, R>(
    key: string,
    purpose: Purpose,
    request: (token: Token) => Effect.Effect<A, E, R>
  ) {
    const start = hash(key) % slots.length;

    for (const slot of [...slots.slice(start), ...slots.slice(0, start)]) {
      const now = yield* Clock.currentTimeMillis;

      if (slot.blockedUntil[purpose] > now) {
        continue;
      }

      const answer = yield* request(slot.token);

      for (const each of ["agent", "sweep"] as const) {
        slot.blockedUntil[each] =
          blockedUntil(answer, each, now) ?? slot.blockedUntil[each];
      }

      if (answer.status === 401) {
        yield* Effect.logWarning(
          `GitHub rejected token ${slots.indexOf(slot) + 1} of ${slots.length} in GITHUB_TOKENS. It is skipped for an hour. Replace it if it has expired.`
        );
      }

      if (!wasRefused(answer)) {
        return answer;
      }
    }

    return undefined;
  });

  return { count: tokens.length, run } as const;
});
