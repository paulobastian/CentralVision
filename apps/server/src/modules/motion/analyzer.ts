import type { MotionZone } from "../../db/schema.js";

export const FRAME_WIDTH = 160;
export const FRAME_HEIGHT = 90;
export const FRAME_SIZE = FRAME_WIDTH * FRAME_HEIGHT;

function pointInPolygon(x: number, y: number, points: [number, number][]) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]!;
    const [xj, yj] = points[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Pixel mask (1 = analyzed) from normalized polygons. Without include zones the whole frame is analyzed;
 * exclude zones are always removed (e.g. a tree, a street, a clock on the wall).
 */
export function buildMask(zones: MotionZone[], width = FRAME_WIDTH, height = FRAME_HEIGHT): Uint8Array {
  const includes = zones.filter((z) => z.kind === "include" && z.points.length >= 3);
  const excludes = zones.filter((z) => z.kind === "exclude" && z.points.length >= 3);
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const nx = (x + 0.5) / width;
      let on = includes.length === 0 || includes.some((z) => pointInPolygon(nx, ny, z.points));
      if (on && excludes.some((z) => pointInPolygon(nx, ny, z.points))) on = false;
      mask[y * width + x] = on ? 1 : 0;
    }
  }
  return mask;
}

/** Sensitivity 1–100 → per-pixel luminance delta that counts as change (higher sensitivity, lower threshold). */
export const pixelThreshold = (sensitivity: number) => Math.round(60 - ((Math.min(100, Math.max(1, sensitivity)) - 1) * 52) / 99);

export type AnalyzerOptions = { sensitivity: number; minAreaPercent: number; zones: MotionZone[] };
export type AnalyzerResult = { score: number; motion: boolean; ignoredGlobalChange: boolean };

/**
 * Frame differencing against a slowly adapting background, requiring two consecutive positive frames
 * (filters single-frame compression noise) and ignoring near-total changes (IR switch, lights on/off).
 */
export class MotionAnalyzer {
  private background: Float32Array | null = null;
  private mask: Uint8Array;
  private maskCount: number;
  private positives = 0;
  private threshold: number;

  constructor(private options: AnalyzerOptions) {
    this.mask = buildMask(options.zones);
    this.maskCount = this.mask.reduce((a, b) => a + b, 0);
    this.threshold = pixelThreshold(options.sensitivity);
  }

  push(frame: Uint8Array): AnalyzerResult {
    if (frame.length !== FRAME_SIZE) throw new Error(`Quadro com tamanho inesperado: ${frame.length}`);
    if (!this.background) {
      this.background = Float32Array.from(frame);
      return { score: 0, motion: false, ignoredGlobalChange: false };
    }
    let changed = 0;
    const bg = this.background;
    for (let i = 0; i < FRAME_SIZE; i++) {
      const value = frame[i]!;
      if (this.mask[i] && Math.abs(value - bg[i]!) > this.threshold) changed++;
      bg[i] = bg[i]! * 0.7 + value * 0.3;
    }
    const score = this.maskCount ? (changed / this.maskCount) * 100 : 0;
    if (score > 85) {
      // The whole scene changed at once: reset instead of reporting motion.
      this.background = Float32Array.from(frame);
      this.positives = 0;
      return { score, motion: false, ignoredGlobalChange: true };
    }
    this.positives = score >= this.options.minAreaPercent ? this.positives + 1 : 0;
    return { score, motion: this.positives >= 2, ignoredGlobalChange: false };
  }
}

export type TrackerEvent = { type: "start"; at: number; score: number } | { type: "end"; startedAt: number; endedAt: number; peakScore: number };

/** Turns per-frame decisions into motion events that end after `cooldownMs` without motion. */
export class MotionTracker {
  private activeSince: number | null = null;
  private lastMotionAt = 0;
  private peak = 0;

  constructor(private cooldownMs: number) {}

  get active() {
    return this.activeSince !== null;
  }

  update(motion: boolean, score: number, now: number): TrackerEvent | null {
    if (motion) {
      this.lastMotionAt = now;
      this.peak = Math.max(this.peak, score);
      if (this.activeSince === null) {
        this.activeSince = now;
        return { type: "start", at: now, score };
      }
      return null;
    }
    if (this.activeSince !== null && now - this.lastMotionAt >= this.cooldownMs) {
      const event: TrackerEvent = { type: "end", startedAt: this.activeSince, endedAt: this.lastMotionAt, peakScore: this.peak };
      this.activeSince = null;
      this.peak = 0;
      return event;
    }
    return null;
  }

  /** Closes an open event (stream stopped, settings changed). */
  flush(now: number): TrackerEvent | null {
    if (this.activeSince === null) return null;
    const event: TrackerEvent = { type: "end", startedAt: this.activeSince, endedAt: Math.min(now, this.lastMotionAt || now), peakScore: this.peak };
    this.activeSince = null;
    this.peak = 0;
    return event;
  }
}
