export const LAYOUTS = [1, 4, 9, 16, 25] as const;
export type Layout = (typeof LAYOUTS)[number];

export const columnsFor = (layout: Layout) => Math.sqrt(layout);

export function paginate<T>(items: T[], layout: Layout, page: number) {
  const pages = Math.max(1, Math.ceil(items.length / layout));
  const current = Math.min(Math.max(0, page), pages - 1);
  return { pages, page: current, items: items.slice(current * layout, current * layout + layout) };
}

/** Applies a saved ordering (ids) to the current list; unknown cameras go to the end in their natural order. */
export function applyOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  const index = new Map(order.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (index.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (index.get(b.id) ?? Number.MAX_SAFE_INTEGER));
}

export function moveItem(ids: string[], from: string, to: string): string[] {
  const a = ids.indexOf(from);
  const b = ids.indexOf(to);
  if (a === -1 || b === -1 || a === b) return ids;
  const next = [...ids];
  const [moved] = next.splice(a, 1);
  next.splice(b, 0, moved!);
  return next;
}

export type ZoomState = { scale: number; x: number; y: number };
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 8;

/** Keeps the zoomed content covering the viewport (no empty borders while panning). */
export function clampZoom(z: ZoomState, width: number, height: number): ZoomState {
  const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z.scale));
  const minX = width - width * scale;
  const minY = height - height * scale;
  return { scale, x: Math.min(0, Math.max(minX, z.x)), y: Math.min(0, Math.max(minY, z.y)) };
}

/** Zooms around a focal point (cursor position relative to the viewport). */
export function zoomAt(z: ZoomState, factor: number, fx: number, fy: number, width: number, height: number): ZoomState {
  const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z.scale * factor));
  const ratio = scale / z.scale;
  return clampZoom({ scale, x: fx - (fx - z.x) * ratio, y: fy - (fy - z.y) * ratio }, width, height);
}
