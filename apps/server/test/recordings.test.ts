import path from "node:path";
import { describe, expect, it } from "vitest";
import { cameraIdFromDir, isInside, mergeSpans, overlaps, parseSegmentStart } from "../src/modules/recordings/files.js";

describe("segment file names", () => {
  it("parses MediaMTX names as UTC", () => {
    expect(parseSegmentStart("2026-09-16_20-19-32-181792.mp4")?.toISOString()).toBe("2026-09-16T20:19:32.181Z");
  });

  it("ignores foreign files", () => {
    expect(parseSegmentStart(".cv-write-test-1")).toBeNull();
    expect(parseSegmentStart("2026-09-16_20-19-32.mp4")).toBeNull();
    expect(parseSegmentStart("../../etc/passwd")).toBeNull();
  });

  it("extracts camera ids from directory names", () => {
    expect(cameraIdFromDir("cam-5f26b179-ec21-4eb3-b13b-53c32c71f372")).toBe("5f26b179-ec21-4eb3-b13b-53c32c71f372");
    expect(cameraIdFromDir("cam-5f26b179-ec21-4eb3-b13b-53c32c71f372-sub")).toBeNull();
  });
});

describe("path safety", () => {
  const root = path.resolve("/recordings");
  it("accepts files inside the recordings root", () => {
    expect(isInside(root, path.join(root, "cam-x", "a.mp4"))).toBe(true);
  });
  it("rejects traversal and the root itself", () => {
    expect(isInside(root, path.join(root, "..", "etc", "passwd"))).toBe(false);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(root, path.resolve("/recordings-evil/a.mp4"))).toBe(false);
  });
});

describe("span merging", () => {
  const d = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

  it("merges contiguous segments and bridges small gaps", () => {
    const spans = mergeSpans([
      { start: d(0), end: d(60) },
      { start: d(62), end: d(120) },
      { start: d(200), end: d(260) },
    ]);
    expect(spans).toEqual([
      { start: d(0), end: d(120) },
      { start: d(200), end: d(260) },
    ]);
  });

  it("handles unsorted and nested segments", () => {
    expect(mergeSpans([{ start: d(10), end: d(20) }, { start: d(0), end: d(100) }])).toEqual([{ start: d(0), end: d(100) }]);
  });

  it("detects overlaps (touching intervals do not overlap)", () => {
    expect(overlaps({ start: d(0), end: d(10) }, { start: d(5), end: d(15) })).toBe(true);
    expect(overlaps({ start: d(0), end: d(10) }, { start: d(10), end: d(15) })).toBe(false);
  });
});
