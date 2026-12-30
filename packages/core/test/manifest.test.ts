import { Result } from "effect";
import { describe, expect, it } from "vitest";

import { Manifest } from "../src/manifest.js";

const read = (filename: string, content: string) =>
  Result.getOrThrow(Manifest.parse(filename, content)).map(
    ({ current, ref }) => `${ref} ${current ?? "?"}`
  );

describe("Manifest.parse", () => {
  it("reads package.json and leaves out non-registry specifiers", () => {
    const content = JSON.stringify({
      dependencies: { a: "^1.2.0", b: "workspace:*", c: "npm:@x/real@2.0.0" },
      devDependencies: { d: "~3.1.0-beta.1", e: "github:o/r" },
    });

    expect(read("app/package.json", content).toSorted()).toEqual([
      "npm:@x/real 2.0.0",
      "npm:a 1.2.0",
      "npm:d 3.1.0-beta.1",
    ]);
  });

  it("reads requirements.txt", () => {
    expect(
      read(
        "requirements.txt",
        "# note\nhttpx[http2]==0.28.1 ; python_version > '3'\nrich\n-r other.txt\n"
      )
    ).toEqual(["pypi:httpx 0.28.1", "pypi:rich ?"]);
  });

  it("reads only dependency tables in Cargo.toml", () => {
    expect(
      read(
        "Cargo.toml",
        '[package]\nversion = "9.9.9"\n[dependencies]\nserde = { version = "1.0.2", features = ["derive"] }\nlocal = { path = "../x" }\n[dev-dependencies]\ninsta = "1.4"\n'
      )
    ).toEqual(["crates:serde 1.0.2", "crates:insta 1.4"]);
  });

  it("reads go.mod and skips the module line", () => {
    expect(
      read(
        "go.mod",
        "module example.com/me\n\ngo 1.25\n\nrequire (\n\tgithub.com/go-chi/chi/v5 v5.2.0\n)\n"
      )
    ).toEqual(["go:github.com/go-chi/chi/v5 v5.2.0"]);
  });

  it("explains unsupported and broken files", () => {
    expect(Result.isFailure(Manifest.parse("yarn.lock", ""))).toBe(true);
    expect(Result.isFailure(Manifest.parse("package.json", "{"))).toBe(true);
  });
});
