import { describe, expect, it } from "vitest";
import { applyOrder, clampZoom, moveItem, paginate, zoomAt } from "./grid";

describe("grid pagination", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: String(i) }));

  it("splits cameras into pages of the layout size", () => {
    expect(paginate(items, 4, 0).items.map((i) => i.id)).toEqual(["0", "1", "2", "3"]);
    expect(paginate(items, 4, 2)).toMatchObject({ pages: 3, page: 2 });
    expect(paginate(items, 4, 2).items).toHaveLength(2);
  });

  it("clamps out-of-range pages", () => {
    expect(paginate(items, 9, 5).page).toBe(1);
    expect(paginate([], 4, 3)).toMatchObject({ pages: 1, page: 0 });
  });
});

describe("ordering", () => {
  it("applies saved order and appends new cameras", () => {
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(applyOrder(list, ["c", "a"]).map((x) => x.id)).toEqual(["c", "a", "b"]);
  });

  it("moves items for drag and drop", () => {
    expect(moveItem(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b"], "x", "a")).toEqual(["a", "b"]);
  });
});

describe("digital zoom", () => {
  it("keeps content covering the viewport", () => {
    expect(clampZoom({ scale: 2, x: 50, y: -1000 }, 100, 100)).toEqual({ scale: 2, x: 0, y: -100 });
    expect(clampZoom({ scale: 0.5, x: 0, y: 0 }, 100, 100).scale).toBe(1);
  });

  it("zooms around the focal point", () => {
    const z = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 50, 50, 100, 100);
    expect(z).toEqual({ scale: 2, x: -50, y: -50 });
  });
});
