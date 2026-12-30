import { describe, expect, it } from "vitest";

import { NpmDocument } from "../src/npm-document.js";

const reduce = (text: string, size: number): unknown => {
  const bytes = new TextEncoder().encode(text);
  const reader = NpmDocument.makeReader();

  for (let start = 0; start < bytes.length; start += size) {
    reader.push(bytes.subarray(start, start + size));
  }

  return JSON.parse(reader.finish());
};

const DOCUMENT = {
  _id: "widget",
  "dist-tags": { latest: "1.1.0" },
  keywords: ["versions", "time", "{", '"'],
  versions: {
    "1.0.0": {
      bugs: { url: "a\\\"}{" },
      dependencies: { versions: "1", time: "2" },
      files: [{ time: { "9.9.9": "no" } }, "é漢字🎉", []],
    },
    "1.1.0-béta.1": {},
    "1.1.0": { scripts: { test: 'echo "}" && exit 1' }, versions: { nested: 1 } },
  },
  time: {
    created: "2026-01-01T00:00:00.000Z",
    "1.0.0": "2026-01-01T00:00:00.000Z",
    "1.1.0-béta.1": "2026-01-02T00:00:00.000Z",
    "1.1.0": "2026-01-03T00:00:00.000Z",
  },
  readme: 'Set "time": { "0.0.0": "x" } and "versions": {}',
};

const EXPECTED = {
  time: DOCUMENT.time,
  versions: { "1.0.0": {}, "1.1.0-béta.1": {}, "1.1.0": {} },
};

describe("NpmDocument", () => {
  it.each([1, 2, 3, 7, 64, 100_000])(
    "keeps version names and dates only, in chunks of %s bytes",
    (size) => {
      expect(reduce(JSON.stringify(DOCUMENT), size)).toEqual(EXPECTED);
      expect(reduce(JSON.stringify(DOCUMENT, null, 2), size)).toEqual(EXPECTED);
    }
  );

  it("copes with the time section coming first or missing", () => {
    const { time, versions, ...rest } = DOCUMENT;

    expect(reduce(JSON.stringify({ time, versions, ...rest }), 5)).toEqual(EXPECTED);
    expect(reduce(JSON.stringify({ versions }), 5)).toEqual({ ...EXPECTED, time: null });
  });
});
