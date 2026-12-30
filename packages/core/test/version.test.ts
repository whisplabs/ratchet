import { describe, expect, it } from "vitest";

import { Version } from "../src/version.js";

describe("Version", () => {
  it.each([
    ["1.2.3", "1.10.0", -1],
    ["v2.0.0", "2.0.0", 0],
    ["1.0.0-beta.2", "1.0.0-beta.10", -1],
    ["1.0.0-rc.1", "1.0.0", -1],
    ["2.0rc1", "2.0", -1],
    ["bun-v1.5.0", "bun-v1.4.9", 1],
    ["1.0.0+build.5", "1.0.0", 0],
  ])("orders %s against %s", (left, right, expected) => {
    expect(Version.compare(left, right)).toBe(expected);
  });

  it("does not guess an order for names without a number", () => {
    expect(Version.compare("latest", "1.0.0")).toBeUndefined();
  });

  it.each([
    ["tilt-80e3567756fa1008", false],
    ["master-1a2b3c4-ubuntu", false],
    ["release-20260101", true],
    ["19", true],
    ["11.3.0-80e3567", true],
  ])("finds a version number in %s: %s", (text, expected) => {
    expect(Version.parse(text) !== undefined).toBe(expected);
  });

  it.each([
    ["1.2.3", "2.0.0", "major"],
    ["1.2.3", "1.3.0", "minor"],
    ["1.2.3", "1.2.4", "patch"],
    ["0.2.3", "0.3.0", "major"],
    ["1.0.0-rc.1", "1.0.0", "prerelease"],
    ["2.0.0", "1.0.0", "none"],
    ["1.0.0", "nightly", "unknown"],
  ])("sizes the step from %s to %s", (from, to, expected) => {
    expect(Version.bump(from, to)).toBe(expected);
  });

  it.each([
    ["1.0.0-canary.1", true],
    ["2.0rc1", true],
    ["0.0.0-snapshot-6ebc752", true],
    ["1.0.0", false],
    ["v5.2.3", false],
  ])("reads %s as prerelease=%s", (version, expected) => {
    expect(Version.isPrerelease(version)).toBe(expected);
  });
});
