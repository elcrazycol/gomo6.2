// ─── Telegram-style album geometry ──────────────────────────────────────────
// A photo album must never crop a picture into a square it does not fit. This
// module reproduces Telegram's approach: every row is *justified* to the full
// container width, so a tile's aspect ratio is exactly the photo's own
// (w = r * rowHeight, h = rowHeight → w / h = r). Nothing is stretched and
// nothing is cover-cropped unless the caller decides to.
//
// The result is expressed in fractions, so the renderer only needs
// `position: absolute` + percentages and stays independent of the pixel width
// of the chat column.

/** One tile of the mosaic, in fractions of the container box. */
export type AlbumTileRect = {
  /** Position of the attachment in the album's own order. */
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

export type AlbumLayout = {
  /** Container `width / height`. */
  aspectRatio: number;
  tiles: AlbumTileRect[];
};

// A 9:21 screenshot is 0.43 wide, a panorama 2.5 — outside these bounds a
// single photo would squash the whole row into a sliver.
const MIN_RATIO = 0.4;
const MAX_RATIO = 2.6;

// Rows are chosen to keep the whole album close to square and low: the total
// height dominates the cost, and every extra row costs a little more, so the
// layout prefers four photos per row over two (Telegram's 4+3+3 for ten).
const ROW_COST = 0.05;
/** A row holding a single photo looks broken next to full rows — avoid it. */
const LONE_ROW_PENALTY = 0.6;
const MAX_ROW_ITEMS = 4;

// Safety net for degenerate inputs (all photos ultra-wide, one 1:5 screenshot).
const MIN_ASPECT = 0.6;
const MAX_ASPECT = 2.6;

type UnitRect = { x: number; y: number; w: number; h: number };

/** Clamp an attachment's aspect ratio into the range the layout can handle. */
export function clampAlbumRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

/** Height of a justified row of photos whose widths must fill 1 unit. */
function rowHeight(ratios: number[]): number {
  const sum = ratios.reduce((total, ratio) => total + ratio, 0);
  return sum > 0 ? 1 / sum : 1;
}

/**
 * Lay photos out in rows: each row spans the full width, every photo keeps its
 * own ratio, and the rows stack downward.
 */
function rowsLayout(ratios: number[], rowSizes: number[]): { rects: UnitRect[]; height: number } {
  const rects: UnitRect[] = [];
  let y = 0;
  let cursor = 0;
  for (const size of rowSizes) {
    const row = ratios.slice(cursor, cursor + size);
    const height = rowHeight(row);
    let x = 0;
    for (const ratio of row) {
      const width = ratio * height;
      rects.push({ x, y, w: width, h: height });
      x += width;
    }
    y += height;
    cursor += size;
  }
  return { rects, height: y };
}

/**
 * One big tile on the left, the rest stacked in a column on the right — the
 * shape Telegram uses for a portrait first photo.
 */
function bigLeftLayout(ratios: number[]): { rects: UnitRect[]; height: number } {
  const [first, ...rest] = ratios;
  const inverseSum = rest.reduce((total, ratio) => total + 1 / ratio, 0);
  // Right column width W2 and total height H satisfy:
  //   H = W2 * inverseSum  (the column is filled by the stacked photos)
  //   W1 = H * r1, W1 + W2 = 1
  const height = inverseSum / (1 + first * inverseSum);
  const leftWidth = height * first;
  const rightWidth = 1 - leftWidth;
  const rects: UnitRect[] = [{ x: 0, y: 0, w: leftWidth, h: height }];
  let y = 0;
  for (const ratio of rest) {
    const tileHeight = rightWidth / ratio;
    rects.push({ x: leftWidth, y, w: rightWidth, h: tileHeight });
    y += tileHeight;
  }
  return { rects, height };
}

/**
 * Choose how to break N photos into rows of at most 4. Dynamic programming over
 * the whole album: a greedy "3 per row" would leave a lonely photo in the last
 * row, which is exactly the ugly shape this is fixing.
 *
 * Cost = total height + a small per-row penalty, so a wider, flatter album wins
 * (ten photos become 4+3+3, not five rows of two).
 */
function bestRowSizes(ratios: number[]): number[] {
  const count = ratios.length;
  const best: { cost: number; sizes: number[] }[] = Array.from(
    { length: count + 1 },
    () => ({ cost: Number.POSITIVE_INFINITY, sizes: [] }),
  );
  best[0] = { cost: 0, sizes: [] };

  for (let start = 0; start < count; start += 1) {
    if (!Number.isFinite(best[start].cost)) continue;
    // Larger rows first: on equal cost the album reads wider and calmer.
    for (let size = MAX_ROW_ITEMS; size >= 1; size -= 1) {
      const end = start + size;
      if (end > count) continue;
      let cost = rowHeight(ratios.slice(start, end)) + ROW_COST;
      if (size === 1 && count > 1) cost += LONE_ROW_PENALTY;
      const total = best[start].cost + cost;
      if (total < best[end].cost - 1e-9) {
        best[end] = { cost: total, sizes: [...best[start].sizes, size] };
      }
    }
  }

  return best[count].sizes.length > 0 ? best[count].sizes : [count];
}

/** Convert unit rects (width = 1) into fractions of the final container box. */
function finalize(rects: UnitRect[], height: number): AlbumLayout {
  const safeHeight = height > 0 ? height : 1;
  const aspectRatio = Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, 1 / safeHeight));
  // A clamped aspect means the container is not the shape the rows produced;
  // stretch the rows to fill it (photos are cover-cropped, as Telegram does)
  // instead of leaving a gap at the bottom.
  const scale = aspectRatio * safeHeight;
  return {
    aspectRatio,
    tiles: rects.map((rect, index) => ({
      index,
      left: rect.x,
      top: (rect.y / safeHeight) * scale,
      width: rect.w,
      height: (rect.h / safeHeight) * scale,
    })),
  };
}

/**
 * Compute the mosaic for an album of 1–10 photos.
 *
 * `ratios` are the attachments' `width / height`, in display order. The shapes
 * follow Telegram: two portraits sit side by side (nothing is cropped), two
 * landscapes stack, three/four photos get one hero tile plus the rest, and
 * anything larger is split into justified rows.
 */
export function calculateAlbumLayout(input: number[]): AlbumLayout {
  const ratios = (input.length > 0 ? input : [1]).map(clampAlbumRatio);
  const count = ratios.length;

  if (count === 1) {
    return { aspectRatio: ratios[0], tiles: [{ index: 0, left: 0, top: 0, width: 1, height: 1 }] };
  }

  if (count === 2) {
    const [first, second] = ratios;
    // Two wide shots stack (a side-by-side pair of landscapes would be a thin
    // letterbox strip); everything else — two portraits, squares, a mix — sits
    // side by side at the same height.
    const stacked = first > 1.4 && second > 1.4;
    const { rects, height } = rowsLayout(ratios, stacked ? [1, 1] : [2]);
    return finalize(rects, height);
  }

  if (count === 3) {
    const { rects, height } = ratios[0] < 1
      ? bigLeftLayout(ratios)
      : rowsLayout(ratios, [1, 2]);
    return finalize(rects, height);
  }

  if (count === 4) {
    const layout = ratios[0] >= 1.25
      ? rowsLayout(ratios, [1, 3])
      : ratios[0] < 0.85
        ? bigLeftLayout(ratios)
        : rowsLayout(ratios, [2, 2]);
    return finalize(layout.rects, layout.height);
  }

  const { rects, height } = rowsLayout(ratios, bestRowSizes(ratios));
  return finalize(rects, height);
}
