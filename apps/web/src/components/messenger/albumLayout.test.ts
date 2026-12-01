import { describe, expect, it } from "vitest";
import { calculateAlbumLayout, clampAlbumRatio } from "./albumLayout";

const RATIO = 3 / 4; // a portrait photo, like the two cats in the bug report
const WIDE = 16 / 9;

/**
 * Covered area in *pixel* terms: `width` is a fraction of the container width
 * while `height` is a fraction of its height, so the fractions themselves must
 * tile the unit box exactly.
 */
function coverage(ratios: number[]): number {
  return calculateAlbumLayout(ratios).tiles.reduce((total, tile) => total + tile.width * tile.height, 0);
}

/** A tile's on-screen aspect ratio. */
function tileRatio(tile: { width: number; height: number }, aspectRatio: number): number {
  return (tile.width / tile.height) * aspectRatio;
}

describe("clampAlbumRatio", () => {
  it("keeps sane ratios and clamps the extremes", () => {
    expect(clampAlbumRatio(1)).toBe(1);
    expect(clampAlbumRatio(0.1)).toBe(0.4);
    expect(clampAlbumRatio(9)).toBe(2.6);
    expect(clampAlbumRatio(Number.NaN)).toBe(1);
  });
});

describe("calculateAlbumLayout", () => {
  it("shows two portrait photos side by side without cropping them", () => {
    const layout = calculateAlbumLayout([RATIO, RATIO]);

    // The bug report: two vertical cats were forced into two squares and half
    // of each photo was cut off. Side by side at equal height keeps them whole,
    // and the container becomes as tall as the photos require.
    expect(layout.aspectRatio).toBeCloseTo(RATIO + RATIO, 5);
    expect(layout.tiles).toHaveLength(2);
    expect(layout.tiles[0]).toMatchObject({ left: 0, top: 0, width: 0.5, height: 1 });
    expect(layout.tiles[1]).toMatchObject({ left: 0.5, top: 0, width: 0.5, height: 1 });
    // A tile's own on-screen ratio must match the photo's ratio.
    const [first] = layout.tiles;
    expect(tileRatio(first, layout.aspectRatio)).toBeCloseTo(RATIO, 5);
  });

  it("stacks two landscape photos instead of making a letterbox strip", () => {
    const layout = calculateAlbumLayout([WIDE, WIDE]);
    expect(layout.tiles[0].top).toBe(0);
    expect(layout.tiles[1].top).toBeCloseTo(0.5, 5);
    expect(layout.tiles[0].height).toBeCloseTo(0.5, 5);
    expect(layout.aspectRatio).toBeLessThan(1);
  });

  it("splits two mixed photos side by side", () => {
    const layout = calculateAlbumLayout([RATIO, WIDE]);
    expect(layout.tiles[0].width).toBeCloseTo(RATIO / (RATIO + WIDE), 5);
    expect(layout.tiles[1].width).toBeCloseTo(WIDE / (RATIO + WIDE), 5);
    expect(layout.tiles.every((tile) => tile.height === 1)).toBe(true);
  });

  it("gives a portrait first photo the hero-left shape with three tiles", () => {
    const layout = calculateAlbumLayout([RATIO, RATIO, WIDE]);
    const [hero, ...rest] = layout.tiles;

    expect(hero.left).toBe(0);
    expect(hero.top).toBe(0);
    expect(hero.height).toBe(1);
    expect(rest).toHaveLength(2);
    // The two right tiles stack without overlapping and share the hero's height.
    expect(rest[0].left).toBeCloseTo(hero.width, 5);
    expect(rest[1].left).toBeCloseTo(hero.width, 5);
    expect(rest[0].top).toBeCloseTo(0, 5);
    expect(rest[1].top).toBeCloseTo(rest[0].height, 5);
    expect(rest[0].height + rest[1].height).toBeCloseTo(1, 5);
  });

  it("gives a landscape first photo a hero row above two tiles", () => {
    const layout = calculateAlbumLayout([WIDE, RATIO, RATIO]);
    const [hero, ...rest] = layout.tiles;

    expect(hero.width).toBe(1);
    expect(hero.top).toBe(0);
    expect(rest).toHaveLength(2);
    expect(rest[0].top).toBeCloseTo(hero.height, 5);
    expect(rest[1].top).toBeCloseTo(hero.height, 5);
    expect(rest[0].width + rest[1].width).toBeCloseTo(1, 5);
  });

  it("lays four square photos out as a 2×2 grid", () => {
    const layout = calculateAlbumLayout([1, 1, 1, 1]);
    expect(layout.aspectRatio).toBeCloseTo(1, 5);
    expect(layout.tiles.map((tile) => tile.top)).toEqual([0, 0, 0.5, 0.5]);
    expect(layout.tiles.map((tile) => tile.left)).toEqual([0, 0.5, 0, 0.5]);
  });

  it("packs ten photos into three wide rows, not five tall ones", () => {
    // Telegram's album for ten: 4 + 3 + 3. The old row picker chose five rows of
    // two, which made the message a 640×1100 tower.
    const layout = calculateAlbumLayout(Array.from({ length: 10 }, () => 1));
    const rows = new Map<number, number>();
    for (const tile of layout.tiles) {
      const key = Math.round(tile.top * 1000);
      rows.set(key, (rows.get(key) ?? 0) + 1);
    }
    expect([...rows.values()].sort((a, b) => b - a)).toEqual([4, 3, 3]);
    expect(layout.aspectRatio).toBeGreaterThan(0.9);
  });

  it("never leaves a lonely photo in the last row of a big album", () => {
    for (const count of [5, 6, 7, 8, 9, 10]) {
      const layout = calculateAlbumLayout(Array.from({ length: count }, () => 1));
      const rows = new Set(layout.tiles.map((tile) => Math.round(tile.top * 1000)));
      expect(rows.size).toBeGreaterThan(1);
      // No row may hold a single tile.
      const perRow = new Map<number, number>();
      for (const tile of layout.tiles) {
        const key = Math.round(tile.top * 1000);
        perRow.set(key, (perRow.get(key) ?? 0) + 1);
      }
      for (const tilesInRow of perRow.values()) expect(tilesInRow).toBeGreaterThan(1);
    }
  });

  it("keeps every album fully covered and inside the box", () => {
    const albums = [
      [1], [RATIO, RATIO], [WIDE, WIDE], [RATIO, WIDE], [1, 1, 1],
      [RATIO, RATIO, RATIO], [WIDE, WIDE, WIDE], [1, 1, 1, 1], [RATIO, WIDE, 1, WIDE],
      [1, 1, 1, 1, 1], [RATIO, WIDE, 1, RATIO, WIDE], [1, 1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    ];

    for (const ratios of albums) {
      const layout = calculateAlbumLayout(ratios);
      expect(layout.tiles).toHaveLength(ratios.length);
      expect(layout.aspectRatio).toBeGreaterThanOrEqual(0.6);
      expect(layout.aspectRatio).toBeLessThanOrEqual(2.6);

      for (const tile of layout.tiles) {
        expect(tile.left).toBeGreaterThanOrEqual(-1e-6);
        expect(tile.top).toBeGreaterThanOrEqual(-1e-6);
        expect(tile.left + tile.width).toBeLessThanOrEqual(1 + 1e-6);
        expect(tile.top + tile.height).toBeLessThanOrEqual(1 + 1e-6);
      }

      // No two tiles may overlap (a hero tile spans rows, so this is checked
      // pairwise rather than row by row).
      for (let a = 0; a < layout.tiles.length; a += 1) {
        for (let b = a + 1; b < layout.tiles.length; b += 1) {
          const first = layout.tiles[a];
          const second = layout.tiles[b];
          const overlapX = Math.min(first.left + first.width, second.left + second.width) - Math.max(first.left, second.left);
          const overlapY = Math.min(first.top + first.height, second.top + second.height) - Math.max(first.top, second.top);
          expect(overlapX <= 1e-6 || overlapY <= 1e-6).toBe(true);
        }
      }

      // Justified rows preserve each photo's own ratio (no crop, no stretch).
      expect(coverage(ratios)).toBeCloseTo(1, 4);
    }
  });
});
