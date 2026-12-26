/**
 * Blackjack (21) mini-game for Demo Echo Bot.
 *
 * Everything is rendered into a PNG on the fly and sent as a photo; every
 * button tap edits that same message photo (dealer/player cards, totals, bet,
 * result). Stakes are paid through the bot drops API: selecting a stake creates
 * a payment request, the user confirms it in the shell, and once paid the game
 * deals the cards.
 */
import { deflateSync } from "node:zlib";
import type { Bot, CallbackContext, Update } from "../src/index.js";

// ── Tiny PNG canvas ─────────────────────────────────────────────────────────

type RGB = [number, number, number];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// 5x7 bitmap font (uppercase + digits + punctuation).
const FONT: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
};

const COLORS = {
  felt: [10, 62, 46] as RGB,
  feltDark: [6, 43, 33] as RGB,
  feltLine: [24, 102, 76] as RGB,
  gold: [246, 196, 83] as RGB,
  cream: [246, 243, 232] as RGB,
  muted: [170, 204, 188] as RGB,
  red: [216, 52, 60] as RGB,
  black: [25, 28, 32] as RGB,
  white: [250, 249, 245] as RGB,
  cardBorder: [205, 202, 192] as RGB,
  cardBack: [39, 69, 128] as RGB,
  cardBackLight: [63, 99, 170] as RGB,
  shadow: [3, 28, 21] as RGB,
  chip: [22, 86, 65] as RGB,
};

class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Buffer;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4, 255);
  }

  set(x: number, y: number, color: RGB, alpha = 255): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    if (alpha >= 255) {
      this.data[i] = color[0];
      this.data[i + 1] = color[1];
      this.data[i + 2] = color[2];
      this.data[i + 3] = 255;
    } else {
      const a = alpha / 255;
      this.data[i] = Math.round(this.data[i] * (1 - a) + color[0] * a);
      this.data[i + 1] = Math.round(this.data[i + 1] * (1 - a) + color[1] * a);
      this.data[i + 2] = Math.round(this.data[i + 2] * (1 - a) + color[2] * a);
      this.data[i + 3] = 255;
    }
  }

  fillRect(x: number, y: number, w: number, h: number, color: RGB, alpha = 255): void {
    for (let yy = Math.round(y); yy < Math.round(y + h); yy++) {
      for (let xx = Math.round(x); xx < Math.round(x + w); xx++) this.set(xx, yy, color, alpha);
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, color: RGB, width = 1): void {
    this.fillRect(x, y, w, width, color);
    this.fillRect(x, y + h - width, w, width, color);
    this.fillRect(x, y, width, h, color);
    this.fillRect(x + w - width, y, width, h, color);
  }

  fillRoundedRect(x: number, y: number, w: number, h: number, r: number, color: RGB): void {
    const radius = Math.min(r, w / 2, h / 2);
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const cx = xx < radius ? radius - 0.5 : xx >= w - radius ? w - radius - 0.5 : xx;
        const cy = yy < radius ? radius - 0.5 : yy >= h - radius ? h - radius - 0.5 : yy;
        const dx = xx - cx;
        const dy = yy - cy;
        if (dx * dx + dy * dy <= radius * radius) this.set(x + xx, y + yy, color);
      }
    }
  }

  fillCircle(cx: number, cy: number, r: number, color: RGB): void {
    const r2 = r * r;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) this.set(x, y, color);
      }
    }
  }

  fillPolygon(points: Array<[number, number]>, color: RGB): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of points) {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        if ((y1 <= y + 0.5 && y2 > y + 0.5) || (y2 <= y + 0.5 && y1 > y + 0.5)) {
          xs.push(x1 + ((y + 0.5 - y1) / (y2 - y1)) * (x2 - x1));
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        for (let x = Math.round(xs[i]); x <= Math.round(xs[i + 1]); x++) this.set(x, y, color);
      }
    }
  }

  textWidth(text: string, scale = 2, spacing = 1): number {
    const n = [...text].length;
    return n === 0 ? 0 : (n * 5 + (n - 1) * spacing) * scale;
  }

  drawText(text: string, x: number, y: number, color: RGB, scale = 2, align: "left" | "center" | "right" = "left"): void {
    const upper = text.toUpperCase();
    const w = this.textWidth(upper, scale);
    let startX = x;
    if (align === "center") startX = x - w / 2;
    if (align === "right") startX = x - w;
    let cursor = startX;
    for (const ch of upper) {
      const glyph = FONT[ch] ?? FONT["?"];
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (glyph[gy][gx] === "1") {
            this.fillRect(cursor + gx * scale, y + gy * scale, scale, scale, color);
          }
        }
      }
      cursor += (5 + 1) * scale;
    }
  }

  drawSuit(suit: number, cx: number, cy: number, size: number, color: RGB): void {
    const s = size;
    if (suit === 1) {
      // Hearts
      this.fillCircle(cx - s * 0.24, cy - s * 0.16, s * 0.3, color);
      this.fillCircle(cx + s * 0.24, cy - s * 0.16, s * 0.3, color);
      this.fillPolygon(
        [
          [cx - s * 0.5, cy - s * 0.04],
          [cx + s * 0.5, cy - s * 0.04],
          [cx, cy + s * 0.55],
        ],
        color,
      );
    } else if (suit === 2) {
      // Diamonds
      this.fillPolygon(
        [
          [cx, cy - s * 0.55],
          [cx + s * 0.42, cy],
          [cx, cy + s * 0.55],
          [cx - s * 0.42, cy],
        ],
        color,
      );
    } else if (suit === 3) {
      // Clubs
      this.fillCircle(cx, cy - s * 0.3, s * 0.28, color);
      this.fillCircle(cx - s * 0.32, cy + s * 0.08, s * 0.28, color);
      this.fillCircle(cx + s * 0.32, cy + s * 0.08, s * 0.28, color);
      this.fillRect(cx - s * 0.1, cy + s * 0.1, s * 0.2, s * 0.45, color);
    } else {
      // Spades
      this.fillCircle(cx - s * 0.24, cy + s * 0.16, s * 0.3, color);
      this.fillCircle(cx + s * 0.24, cy + s * 0.16, s * 0.3, color);
      this.fillPolygon(
        [
          [cx - s * 0.5, cy + s * 0.04],
          [cx + s * 0.5, cy + s * 0.04],
          [cx, cy - s * 0.55],
        ],
        color,
      );
      this.fillRect(cx - s * 0.1, cy + s * 0.1, s * 0.2, s * 0.45, color);
    }
  }
}

// ── Cards & blackjack rules ─────────────────────────────────────────────────

interface Card {
  rank: number; // 1 = Ace, 11 J, 12 Q, 13 K
  suit: number; // 0 spade, 1 heart, 2 diamond, 3 club
}

const RANK_LABELS: Record<number, string> = {
  1: "A",
  2: "2",
  3: "3",
  4: "4",
  5: "5",
  6: "6",
  7: "7",
  8: "8",
  9: "9",
  10: "10",
  11: "J",
  12: "Q",
  13: "K",
};

function makeDeck(): Card[] {
  const cards: Card[] = [];
  for (let deck = 0; deck < 6; deck++) {
    for (let suit = 0; suit < 4; suit++) {
      for (let rank = 1; rank <= 13; rank++) cards.push({ rank, suit });
    }
  }
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function handTotal(cards: Card[]): number {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === 1) {
      total += 11;
      aces++;
    } else if (c.rank >= 10) {
      total += 10;
    } else {
      total += c.rank;
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return total;
}

// ── Rendering ───────────────────────────────────────────────────────────────

type GamePhase = "bet" | "awaiting_payment" | "player" | "dealer" | "done";

interface Game {
  id: string;
  chatId: string;
  messageId: string;
  userId: string;
  phase: GamePhase;
  stake: number;
  deck: Card[];
  player: Card[];
  dealer: Card[];
  dealerRevealed: boolean;
  paymentId?: string;
  betSeq: number;
  round: number;
  result?: "win" | "lose" | "push" | "bust" | "blackjack";
  payout?: number;
  payoutError?: string;
  note?: string;
}

const WIDTH = 820;
const HEIGHT = 470;
const CARD_W = 92;
const CARD_H = 132;

function drawCard(canvas: Canvas, card: Card, x: number, y: number, faceDown = false): void {
  // Shadow
  canvas.fillRoundedRect(x + 4, y + 6, CARD_W, CARD_H, 10, COLORS.shadow);
  if (faceDown) {
    canvas.fillRoundedRect(x, y, CARD_W, CARD_H, 10, COLORS.cardBack);
    canvas.strokeRect(x + 2, y + 2, CARD_W - 4, CARD_H - 4, COLORS.cardBackLight, 2);
    for (let k = 0; k < 4; k++) {
      const cx = x + CARD_W / 2;
      const cy = y + CARD_H / 2;
      const r = 26 - k * 4;
      canvas.fillPolygon(
        [
          [cx, cy - r],
          [cx + r * 0.7, cy],
          [cx, cy + r],
          [cx - r * 0.7, cy],
        ],
        COLORS.cardBackLight,
      );
    }
    return;
  }
  const red = card.suit === 1 || card.suit === 2;
  const ink = red ? COLORS.red : COLORS.black;
  canvas.fillRoundedRect(x, y, CARD_W, CARD_H, 10, COLORS.white);
  canvas.strokeRect(x + 1, y + 1, CARD_W - 2, CARD_H - 2, COLORS.cardBorder, 2);
  const label = RANK_LABELS[card.rank];
  canvas.drawText(label, x + 9, y + 9, ink, 2);
  canvas.drawSuit(card.suit, x + 16, y + 42, 14, ink);
  canvas.drawSuit(card.suit, x + CARD_W / 2, y + CARD_H / 2 + 8, 42, ink);
  // bottom-right corner label
  const bw = canvas.textWidth(label, 2);
  canvas.drawText(label, x + CARD_W - 9 - bw, y + CARD_H - 9 - 7 * 2, ink, 2);
}

function drawHand(canvas: Canvas, cards: Card[], y: number, faceDownIndex = -1): void {
  if (cards.length === 0) return;
  const maxWidth = 640;
  const step = cards.length === 1 ? CARD_W : Math.min(CARD_W - 8, Math.floor((maxWidth - CARD_W) / (cards.length - 1)));
  const totalW = CARD_W + step * (cards.length - 1);
  const startX = Math.round((WIDTH - totalW) / 2);
  for (let i = 0; i < cards.length; i++) {
    drawCard(canvas, cards[i], startX + i * step, y, i === faceDownIndex);
  }
}

function renderGame(game: Game): Buffer {
  const canvas = new Canvas(WIDTH, HEIGHT);
  // Felt background + bottom status strip; no top title block — the cards and
  // labels are the whole picture, so the photo stays compact.
  canvas.fillRect(0, 0, WIDTH, HEIGHT, COLORS.felt);
  canvas.fillRect(0, HEIGHT - 76, WIDTH, 76, COLORS.feltDark);
  canvas.fillRect(0, HEIGHT - 78, WIDTH, 2, COLORS.gold);
  // Subtle table frame.
  canvas.strokeRect(18, 16, WIDTH - 36, HEIGHT - 104, COLORS.feltLine, 1);
  canvas.strokeRect(24, 22, WIDTH - 48, HEIGHT - 116, COLORS.feltLine, 1);

  const playerTotal = handTotal(game.player);
  const dealerTotal = handTotal(game.dealer);
  const visibleDealer = game.dealerRevealed ? dealerTotal : game.dealer.length > 0 ? handTotal(game.dealer.slice(0, 1)) : 0;

  // Dealer area
  canvas.drawText(
    game.dealer.length > 0 ? `DEALER  ${visibleDealer}${game.dealerRevealed ? "" : "+"}` : "DEALER",
    WIDTH / 2,
    34,
    COLORS.cream,
    2,
    "center",
  );
  if (game.dealer.length > 0) {
    drawHand(canvas, game.dealer, 62, game.dealerRevealed ? -1 : 1);
  } else if (game.phase === "bet" || game.phase === "awaiting_payment") {
    for (let i = 0; i < 2; i++) {
      const x = WIDTH / 2 - CARD_W - 14 + i * (CARD_W + 28);
      canvas.strokeRect(x, 62, CARD_W, CARD_H, COLORS.feltLine, 2);
    }
  }

  // Player area
  canvas.drawText(
    game.player.length > 0 ? `YOU  ${playerTotal}` : "YOU",
    WIDTH / 2,
    214,
    COLORS.gold,
    2,
    "center",
  );
  if (game.player.length > 0) {
    drawHand(canvas, game.player, 242, -1);
  } else if (game.phase === "bet" || game.phase === "awaiting_payment") {
    for (let i = 0; i < 2; i++) {
      const x = WIDTH / 2 - CARD_W - 14 + i * (CARD_W + 28);
      canvas.strokeRect(x, 242, CARD_W, CARD_H, COLORS.feltLine, 2);
    }
  }

  // Bottom status strip
  let line1 = "";
  let line2 = "";
  if (game.phase === "bet") {
    line1 = game.note ? game.note : "PLACE YOUR BET";
    line2 = "CHOOSE STAKE BELOW";
  } else if (game.phase === "awaiting_payment") {
    line1 = `BET ${game.stake} DROPS`;
    line2 = "WAITING FOR PAYMENT";
  } else if (game.phase === "player") {
    line1 = `BET ${game.stake} DROPS`;
    line2 = playerTotal === 21 ? "BLACKJACK!" : "HIT OR STAND";
  } else if (game.phase === "done") {
    line1 = `BET ${game.stake} DROPS`;
    if (game.result === "blackjack") line2 = `BLACKJACK! WIN +${game.payout ? game.payout - game.stake : 0}`;
    else if (game.result === "win") line2 = `YOU WIN +${game.payout ? game.payout - game.stake : 0}`;
    else if (game.result === "push") line2 = "PUSH - STAKE RETURNED";
    else if (game.result === "bust") line2 = `BUST! YOU LOSE ${game.stake}`;
    else line2 = `DEALER WINS - YOU LOSE ${game.stake}`;
  }
  canvas.drawText(line1, WIDTH / 2, HEIGHT - 58, COLORS.cream, 2, "center");
  if (line2) {
    canvas.drawText(line2, WIDTH / 2, HEIGHT - 34, game.phase === "done" && (game.result === "win" || game.result === "blackjack") ? COLORS.gold : COLORS.muted, 2, "center");
  }

  return encodePng(WIDTH, HEIGHT, canvas.data);
}

// ── Bot controller ──────────────────────────────────────────────────────────

const games = new Map<string, Game>();

function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function keyboardFor(game: Game): any {
  if (game.phase === "bet") {
    return {
      inline_keyboard: [
        [
          { text: "5 дропсов", callback_data: `bj:bet:${game.id}:5` },
          { text: "10 дропсов", callback_data: `bj:bet:${game.id}:10` },
        ],
        [
          { text: "25 дропсов", callback_data: `bj:bet:${game.id}:25` },
          { text: "50 дропсов", callback_data: `bj:bet:${game.id}:50` },
        ],
      ],
    };
  }
  if (game.phase === "awaiting_payment") {
    return {
      inline_keyboard: [
        [{ text: `Оплатить ${game.stake} дропсов`, drops_payment_id: game.paymentId }],
        [{ text: "Отмена", callback_data: `bj:cancel:${game.id}` }],
      ],
    };
  }
  if (game.phase === "player") {
    return {
      inline_keyboard: [
        [
          { text: "🃏 Ещё", callback_data: `bj:hit:${game.id}` },
          { text: "✋ Хватит", callback_data: `bj:stand:${game.id}` },
        ],
      ],
    };
  }
  return {
    inline_keyboard: [[{ text: "🔄 Играть ещё", callback_data: `bj:again:${game.id}` }]],
  };
}

function pngBlob(game: Game): Blob {
  return new Blob([renderGame(game) as unknown as BlobPart], { type: "image/png" });
}

async function editOrSend(bot: Bot, game: Game): Promise<void> {
  const media = {
    type: "photo" as const,
    media: pngBlob(game),
  };
  const keyboard = keyboardFor(game);
  try {
    await bot.editMessageMedia({
      chat_id: game.chatId,
      message_id: game.messageId,
      media,
      reply_markup: keyboard,
    });
  } catch (err) {
    // Message could have been deleted — send a fresh one and remember it.
    console.log("[blackjack] edit failed, resending:", (err as Error).message);
    const msg = await bot.sendPhoto({
      chat_id: game.chatId,
      photo: pngBlob(game),
      reply_markup: keyboard,
    });
    game.messageId = msg.message_id;
  }
}

function drawCardFromDeck(game: Game): Card {
  if (game.deck.length === 0) game.deck = makeDeck();
  return game.deck.pop() as Card;
}

export function setupBlackjack(bot: Bot) {
  const touch = (g: Game) => {
    if (games.size > 300) {
      const oldest = games.keys().next().value as string | undefined;
      if (oldest) games.delete(oldest);
    }
    games.set(g.id, g);
  };

  const startBet = async (chatId: string, userId: string, replyTo?: string): Promise<Game> => {
    const game: Game = {
      id: randomId(),
      chatId,
      messageId: "",
      userId,
      phase: "bet",
      stake: 0,
      deck: [],
      player: [],
      dealer: [],
      dealerRevealed: false,
      betSeq: 0,
      round: 0,
    };
    touch(game);
    const msg = await bot.sendPhoto({
      chat_id: chatId,
      photo: pngBlob(game),
      reply_to_message_id: replyTo,
      reply_markup: keyboardFor(game),
    });
    game.messageId = msg.message_id;
    return game;
  };

  const startRound = async (game: Game, stake: number): Promise<void> => {
    game.stake = stake;
    game.round++;
    game.deck = makeDeck();
    game.player = [drawCardFromDeck(game), drawCardFromDeck(game)];
    game.dealer = [drawCardFromDeck(game), drawCardFromDeck(game)];
    game.dealerRevealed = false;
    game.phase = "player";
    game.paymentId = undefined;
    game.result = undefined;
    game.payout = undefined;
    game.payoutError = undefined;
    game.note = undefined;
    if (handTotal(game.player) === 21) {
      await settle(game, true);
      return;
    }
    await editOrSend(bot, game);
  };

  const settle = async (game: Game, natural = false): Promise<void> => {
    game.dealerRevealed = true;
    while (handTotal(game.dealer) < 17) game.dealer.push(drawCardFromDeck(game));
    const pt = handTotal(game.player);
    const dt = handTotal(game.dealer);
    let payout = 0;
    if (pt > 21) {
      game.result = "bust";
    } else if (dt > 21 || pt > dt) {
      game.result = natural && pt === 21 ? "blackjack" : "win";
      payout = game.stake * 2;
    } else if (pt === dt) {
      game.result = "push";
      payout = game.stake;
    } else {
      game.result = "lose";
    }
    game.phase = "done";
    game.payout = payout;
    if (payout > 0) {
      try {
        await bot.transferDrops({
          chat_id: game.chatId,
          amount: payout,
          description: `Блэкджек: выплата (ставка ${game.stake})`,
          idempotency_key: `blackjack:${game.id}:round:${game.round}:payout`,
        });
      } catch (err) {
        game.payoutError = (err as Error).message;
        console.log("[blackjack] payout failed:", game.payoutError);
      }
    }
    await editOrSend(bot, game);
  };

  const findGame = (ctx: CallbackContext, id: string): Game | null => {
    const game = games.get(id);
    if (!game) return null;
    if (game.chatId !== ctx.chatId) return null;
    if (game.userId && ctx.from?.id && game.userId !== ctx.from.id) return null;
    return game;
  };

  const handleCallback = async (ctx: CallbackContext): Promise<boolean> => {
    const data = ctx.data || "";
    if (!data.startsWith("bj:")) return false;
    const [, action, id, arg] = data.split(":");
    const game = findGame(ctx, id || "");
    if (!game) {
      await ctx.answer("Игра не найдена — запусти /blackjack", { show_alert: true });
      return true;
    }
    if (action === "bet") {
      const amount = parseInt(arg || "", 10);
      if (![5, 10, 25, 50].includes(amount) || game.phase !== "bet") {
        await ctx.answer("Сейчас нельзя выбрать эту ставку");
        return true;
      }
      await ctx.answer(`Ставка ${amount} — готовлю оплату…`);
      if (game.paymentId) {
        try {
          await bot.cancelDropsPayment({ payment_id: game.paymentId });
        } catch {
          /* already resolved/expired */
        }
      }
      game.betSeq++;
      try {
        const payment = await bot.createDropsPayment({
          chat_id: game.chatId,
          amount,
          description: `Блэкджек — ставка ${amount} дропсов`,
          payload: { game: "blackjack", gameId: game.id, stake: amount },
          idempotency_key: `blackjack:${game.id}:bet:${game.betSeq}`,
          expires_in: 600,
        });
        game.phase = "awaiting_payment";
        game.stake = amount;
        game.paymentId = payment.id;
        game.note = undefined;
        await editOrSend(bot, game);
      } catch (err) {
        game.phase = "bet";
        game.note = `Не удалось создать оплату: ${(err as Error).message}`;
        await editOrSend(bot, game);
      }
      return true;
    }
    if (action === "cancel") {
      await ctx.answer("Отменено");
      if (game.paymentId) {
        try {
          await bot.cancelDropsPayment({ payment_id: game.paymentId });
        } catch {
          /* ignore */
        }
      }
      game.phase = "bet";
      game.paymentId = undefined;
      await editOrSend(bot, game);
      return true;
    }
    if (action === "hit") {
      if (game.phase !== "player") {
        await ctx.answer("Сейчас не твой ход");
        return true;
      }
      await ctx.answer("Ещё карту!");
      game.player.push(drawCardFromDeck(game));
      if (handTotal(game.player) > 21) {
        await settle(game);
      } else if (handTotal(game.player) === 21) {
        await settle(game);
      } else {
        await editOrSend(bot, game);
      }
      return true;
    }
    if (action === "stand") {
      if (game.phase !== "player") {
        await ctx.answer("Сейчас не твой ход");
        return true;
      }
      await ctx.answer("Хватит — ход дилера");
      await settle(game);
      return true;
    }
    if (action === "again") {
      await ctx.answer("Новая ставка");
      game.phase = "bet";
      game.stake = 0;
      game.player = [];
      game.dealer = [];
      game.dealerRevealed = false;
      game.paymentId = undefined;
      game.result = undefined;
      game.payout = undefined;
      game.payoutError = undefined;
      game.note = undefined;
      await editOrSend(bot, game);
      return true;
    }
    await ctx.answer("Неизвестное действие");
    return true;
  };

  const handleUpdate = async (update: Update): Promise<void> => {
    const dp = (update as any).drops_payment;
    if (!dp || typeof dp !== "object") return;
    const payload = dp.payload;
    if (!payload || typeof payload !== "object" || payload.game !== "blackjack") return;
    const game = games.get(String(payload.gameId || ""));
    if (!game) return;
    if (game.paymentId && dp.id !== game.paymentId) return;
    if (dp.status === "paid") {
      if (game.phase === "awaiting_payment") {
        await startRound(game, Number(payload.stake) || game.stake);
      }
      return;
    }
    if (dp.status === "declined" || dp.status === "expired" || dp.status === "cancelled") {
      if (game.phase === "awaiting_payment") {
        game.phase = "bet";
        game.paymentId = undefined;
        game.note =
          dp.status === "expired"
            ? "Срок оплаты истёк — выбери ставку заново."
            : "Оплата отменена — выбери ставку заново.";
        await editOrSend(bot, game);
      }
    }
  };

  return { startBet, handleCallback, handleUpdate };
}

export type BlackjackController = ReturnType<typeof setupBlackjack>;
