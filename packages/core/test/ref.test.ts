import { Result } from "effect";
import { describe, expect, it } from "vitest";

import { ProjectRef } from "../src/ref.js";

const key = (input: string) =>
  Result.match(ProjectRef.parse(input), {
    onFailure: (error) => error._tag,
    onSuccess: (ref) => ref.key,
  });

describe("ProjectRef.parse", () => {
  it.each([
    ["npm:@effect/vitest", "npm:@effect/vitest"],
    ["github:Oven-SH/Bun", "github:oven-sh/bun"],
    ["pypi:Typing_Extensions", "pypi:typing-extensions"],
    ["docker:redis", "docker:library/redis"],
    ["https://github.com/oven-sh/bun/releases", "github:oven-sh/bun"],
    ["https://github.com/oven-sh/bun.git", "github:oven-sh/bun"],
    ["https://www.npmjs.com/package/@effect/vitest", "npm:@effect/vitest"],
    ["https://gitlab.com/gitlab-org/cli/-/releases", "gitlab:gitlab-org/cli"],
    ["https://pkg.go.dev/github.com/go-chi/chi/v5", "go:github.com/go-chi/chi/v5"],
    ["https://hub.docker.com/_/redis", "docker:library/redis"],
  ])("reads %s", (input, expected) => {
    expect(key(input)).toBe(expected);
  });

  it.each([
    "effect",
    "nope:thing",
    "github:just-an-owner",
    "github:../..",
    "npm:a?b=c",
    "https://example.com/a/b",
    "https://github.com/%E0%A4%A/x",
  ])("refuses %s", (input) => {
    expect(key(input)).toBe("InvalidRef");
  });
});
