# Messenger media pipeline (photo / video loading)

How a photo or clip travels from the server to the screen, and why it behaves
the way it does. This replaces the old "one derivative, one cache, retry
forever" path that left pictures blurred until the chat was nudged.

## The three tiers

Every visual attachment is shown in three steps, Telegram's model:

| Tier | What | Size | When |
|------|------|------|------|
| 0 · placeholder | `meta.thumb_hash` (ThumbHash, ~30 bytes, also for **video posters**) or the legacy inline `lqip` | ~0 (already in the message JSON) | Synchronously on the first render, behind a blurred box sized from `meta.width/height` |
| 1 · feed derivative | `<key>.preview.jpg` for photos, `<key>.poster.jpg` for clips — JPEG, long side ≤ 1280 px | ~80–200 KB | Starts when the row comes within **1200 px** of the viewport; a byte-progress ring appears if it takes longer than 140 ms |
| 2 · original / clip | the full-size photo, or the `.mp4` | up to 50 MB | Only on demand: opening the lightbox (photos) or tapping play (clips) |

Server side (`internal/media`):

- `image_variants.go` — preview capped at **1280×1280**, JPEG quality 78.
  A 640 CSS-px bubble is 1280 physical pixels at DPR 2; the old 720×480
  derivative was visibly soft.
- `video_variants.go` — poster capped at 1280 px wide, and its **ThumbHash is
  derived from the encoded poster** (`thumbHashOfJPEG`), so a clip's tile paints
  a real colour blur instead of a grey box.
- `storage/handlers/upload.go` — returns `video.thumb_hash`; both `.preview.jpg`
  and `.poster.jpg` are served with `Cache-Control: private, immutable`, so the
  browser's HTTP cache also holds them.

## Client pieces

- `attachmentBlobCache.ts` — the two-tier LRU. **Preview** entries
  (`.preview.jpg` / `.poster.jpg`) live up to 240 items / 48 MB and are never
  transient; **heavy** entries (originals, clips) are capped at 32 / 64 MB, and
  anything over 16 MB is held only while something displays it. Loads are
  single-flight per key, go through a small scheduler (4 previews / 2 heavy at a
  time — an album must not open 20 sockets) and publish byte progress to
  subscribers.
- `attachmentMedia.ts` — `useAttachmentSource()` resolves a key to
  `{ url, progress, loading, instant, ready }`. Two rules matter:
  1. a URL already in the cache is used **synchronously on mount**
     (`instant`), so a remounted row paints sharp in the first frame;
  2. once a URL exists it is **never dropped** while the row is mounted.
     `useLazyVisible()` is a one-way latch, not a live visibility flag —
     scrolling away must not abort a download the reader is scrolling toward.
- `VideoBubble.tsx` — a clip shows its poster + play button + length, and the
  `.mp4` is fetched only after the tap (soundless short clips autoplay as
  "GIF").
- `MessageContent.tsx` / `MessageMediaMosaic.tsx` — a media box is `is-loaded`
  as soon as a decoded URL exists. The `<img>` deliberately has **no
  `loading="lazy"`**: the native hint could withhold `onLoad` for an element
  that starts at `opacity: 0`, which is exactly how a photo used to stay
  blurred until the list was scrolled.

## Albums: justified rows, never squares

An album (2–10 visual attachments, `MAX_ALBUM_ATTACHMENTS`) is laid out by
`albumLayout.ts` → `calculateAlbumLayout(ratios)`, which returns the container's
`aspectRatio` plus one absolute rect per tile (fractions of the box). The
renderer applies them inline; `messenger.css` has no per-count grid templates.

The rule is Telegram's: **every row is justified to the full width**, so a tile's
on-screen ratio is exactly the photo's (`w = r · rowHeight`). Nothing is cropped
unless the container had to be clamped.

- **2 photos** — side by side at equal height (`r1 + r2` wide) unless both are
  landscape (> 1.4), in which case they stack. Two vertical photos therefore
  render whole in a taller box; the old fixed 2×1 grid cut half of each away.
- **3 / 4 photos** — a hero tile plus the rest: a portrait first photo gets
  `hero-left` (rest stacked on the right), a landscape one gets a full-width hero
  row above/below the others; four near-square photos become a 2×2 grid.
- **5–10 photos** — a DP picks the row sizes: cost = total height + a small
  per-row penalty (and a big one for a lonely photo in a row), so ten photos
  become 4 + 3 + 3, not five rows of two.
- Photos without `meta.width/height` (legacy) are laid out from a guess and
  re-flow once their preview decodes and reports the real ratio.
- Gaps are 2 px, carved out of the tiles' boxes, never at the album's outer edge.

## Lightbox chrome

`Lightbox.tsx` is shared by the whole site. Its chrome follows Telegram mobile:

- a tap anywhere on the stage **toggles** the top bar and the filmstrip — there
  is no idle timer, and a tap on the backdrop no longer closes the viewer;
- closing is the **back arrow** in the top-left corner (the counter sits right
  next to it) or `Escape`;
- the left/right **edges of the screen** (full height, 16 %) page the album —
  there are no chevron buttons and no magnifier/zoom-reset button;
- the photo's cursor is `default` (zooming is a double click, wheel or pinch);
- the current thumbnail is visibly larger than the others.

## Rules for future work

1. **Never** put `loading="lazy"` on a `blob:` preview we fetched ourselves.
2. **Never** hand a JPEG poster (or an `.mp4`) to a `<video>` element to draw a
   still frame — the tile is an `<img>`.
3. A new read path that shows media must go through `useAttachmentSource` (or at
   least `useAuthenticatedAttachmentUrl`), so it shares the cache and the
   scheduler.
4. A new derivative type must be recognised by `tierOf()` in
   `attachmentBlobCache.ts` (or it will be treated as a heavy original) and by
   `isImmutableDerivative()` on the server (or it will be served `no-store`).
5. Progress rings go through `useDelayedFlag` — a 40 ms cache hit must not flash
   a spinner.
