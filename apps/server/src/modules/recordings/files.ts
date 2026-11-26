import path from "node:path";

// MediaMTX writes %Y-%m-%d_%H-%M-%S-%f in UTC (its container runs with TZ=UTC).
const SEGMENT_RE = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})-(\d{6})\.mp4$/;

export function parseSegmentStart(fileName: string): Date | null {
  const m = SEGMENT_RE.exec(fileName);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, us] = m.map(Number) as number[];
  const date = new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!, Math.floor(us! / 1000)));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function cameraIdFromDir(dirName: string): string | null {
  const m = /^cam-([0-9a-f-]{36})$/.exec(dirName);
  return m ? m[1]! : null;
}

/** Guards every filesystem operation driven by database content against path traversal. */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export type Span = { start: Date; end: Date };

/** Merges segments into continuous spans; gaps shorter than toleranceMs are bridged. */
export function mergeSpans(segments: Span[], toleranceMs = 5000): Span[] {
  const sorted = [...segments].sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start.getTime() <= last.end.getTime() + toleranceMs) {
      if (s.end > last.end) last.end = s.end;
    } else {
      out.push({ start: new Date(s.start), end: new Date(s.end) });
    }
  }
  return out;
}

export const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
