import { describe, expect, it } from "vitest";
import { buildMask, FRAME_HEIGHT, FRAME_SIZE, FRAME_WIDTH, MotionAnalyzer, MotionTracker, pixelThreshold } from "../src/modules/motion/analyzer.js";

const flat = (value: number) => new Uint8Array(FRAME_SIZE).fill(value);

function withBox(base: number, box: { x: number; y: number; w: number; h: number; value: number }) {
  const f = flat(base);
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) f[y * FRAME_WIDTH + x] = box.value;
  return f;
}

describe("mask", () => {
  it("analyzes the whole frame without zones", () => {
    expect(buildMask([]).reduce((a, b) => a + b, 0)).toBe(FRAME_SIZE);
  });

  it("applies include and exclude polygons", () => {
    const leftHalf = { id: "a", kind: "include" as const, points: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] as [number, number][] };
    const topLeft = { id: "b", kind: "exclude" as const, points: [[0, 0], [0.25, 0], [0.25, 0.5], [0, 0.5]] as [number, number][] };
    const mask = buildMask([leftHalf, topLeft]);
    const count = mask.reduce((a, b) => a + b, 0);
    expect(count).toBe(FRAME_WIDTH * FRAME_HEIGHT * 0.5 - (FRAME_WIDTH / 4) * (FRAME_HEIGHT / 2));
    expect(mask[0]).toBe(0); // excluded corner
    expect(mask[Math.floor(FRAME_HEIGHT * 0.75) * FRAME_WIDTH + 10]).toBe(1); // bottom-left included
    expect(mask[10 * FRAME_WIDTH + 150]).toBe(0); // right side not included
  });
});

describe("analyzer", () => {
  it("maps sensitivity to thresholds monotonically", () => {
    expect(pixelThreshold(1)).toBeGreaterThan(pixelThreshold(50));
    expect(pixelThreshold(50)).toBeGreaterThan(pixelThreshold(100));
  });

  it("detects a moving object after two consecutive frames", () => {
    const a = new MotionAnalyzer({ sensitivity: 60, minAreaPercent: 1, zones: [] });
    a.push(flat(50));
    expect(a.push(withBox(50, { x: 10, y: 10, w: 20, h: 20, value: 200 })).motion).toBe(false);
    const r = a.push(withBox(50, { x: 40, y: 10, w: 20, h: 20, value: 200 }));
    expect(r.motion).toBe(true);
    expect(r.score).toBeGreaterThan(1);
  });

  it("ignores small noise", () => {
    const a = new MotionAnalyzer({ sensitivity: 60, minAreaPercent: 1, zones: [] });
    a.push(flat(50));
    for (let i = 0; i < 5; i++) expect(a.push(flat(50 + (i % 2) * 6)).motion).toBe(false);
  });

  it("ignores motion inside excluded zones", () => {
    const exclude = { id: "x", kind: "exclude" as const, points: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] as [number, number][] };
    const a = new MotionAnalyzer({ sensitivity: 80, minAreaPercent: 1, zones: [exclude] });
    a.push(flat(50));
    a.push(withBox(50, { x: 5, y: 5, w: 30, h: 30, value: 220 }));
    expect(a.push(withBox(50, { x: 20, y: 40, w: 30, h: 30, value: 220 })).motion).toBe(false);
  });

  it("treats a global illumination change as non-motion", () => {
    const a = new MotionAnalyzer({ sensitivity: 60, minAreaPercent: 1, zones: [] });
    a.push(flat(20));
    const r = a.push(flat(200));
    expect(r.ignoredGlobalChange).toBe(true);
    expect(r.motion).toBe(false);
  });
});

describe("tracker", () => {
  it("opens and closes events after the cooldown", () => {
    const t = new MotionTracker(10_000);
    expect(t.update(true, 5, 0)).toEqual({ type: "start", at: 0, score: 5 });
    expect(t.update(true, 9, 2000)).toBeNull();
    expect(t.update(false, 0, 8000)).toBeNull();
    expect(t.update(false, 0, 12_000)).toEqual({ type: "end", startedAt: 0, endedAt: 2000, peakScore: 9 });
    expect(t.active).toBe(false);
  });

  it("flushes an open event", () => {
    const t = new MotionTracker(10_000);
    t.update(true, 3, 1000);
    expect(t.flush(5000)).toMatchObject({ type: "end", startedAt: 1000, endedAt: 1000 });
    expect(t.flush(6000)).toBeNull();
  });
});
