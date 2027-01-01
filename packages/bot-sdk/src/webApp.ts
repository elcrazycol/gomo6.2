import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface WebAppUser {
  id: string;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  photo_url?: string;
}

/** Parsed initData fields. Validate with validateWebAppInitData before trusting. */
export interface WebAppInitData {
  query_id?: string;
  user?: WebAppUser;
  chat_instance?: string;
  chat_type?: string;
  start_param?: string;
  auth_date: string;
  exp?: string;
  aud?: string;
  jti?: string;
  bot_id?: string;
  bot_username?: string;
  hash: string;
  [key: string]: unknown;
}

export interface ValidateWebAppInitDataOptions {
  /** Reject initData older than this many seconds (default 900 when exp is absent). */
  maxAgeSeconds?: number;
  /** Reject initData issued for another Web App origin (compares the `aud` field). */
  expectedOrigin?: string;
  /** Reject initData issued in a chat with another bot (compares `bot_username`). */
  expectedBotUsername?: string;
  /** Reject initData issued in a chat with another bot (compares `bot_id`). */
  expectedBotId?: string;
  /** Override current time for tests. */
  nowSeconds?: number;
}

/**
 * Validates Web App initData offline using the bot token.
 *
 * Gomo6 signs initData with the 15-minute `exp` (and `aud` origin) extension;
 * the HMAC key is derived from sha256(botToken), so a bot server never needs a
 * round-trip to Gomo6:
 *
 *   tokenHash = sha256_hex(botToken)
 *   secret    = HMAC_SHA256("WebAppData", tokenHash)
 *   hash      = hex(HMAC_SHA256(secret, sorted `key=value` lines without hash))
 */
export function validateWebAppInitData(
  initData: string,
  botToken: string,
  options: ValidateWebAppInitDataOptions = {},
): WebAppInitData {
  if (!initData) throw new Error("initData is empty");
  if (!botToken) throw new Error("bot token is required");
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) throw new Error("initData hash is missing");
  const pairs = Array.from(params.entries())
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`);
  const dataCheckString = pairs.join("\n");
  const tokenHash = createHash("sha256").update(botToken).digest("hex");
  const secret = createHmac("sha256", "WebAppData").update(tokenHash).digest();
  const expected = createHmac("sha256", secret).update(dataCheckString).digest("hex");
  const gotBuf = Buffer.from(hash.toLowerCase(), "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (gotBuf.length !== expBuf.length || !timingSafeEqual(gotBuf, expBuf)) {
    throw new Error("initData signature is invalid");
  }
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expRaw = params.get("exp");
  if (expRaw) {
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || now > exp) throw new Error("initData has expired");
  } else {
    const auth = Number(params.get("auth_date"));
    const maxAge = options.maxAgeSeconds ?? 900;
    if (!Number.isFinite(auth) || now - auth > maxAge) throw new Error("initData has expired");
  }
  const aud = params.get("aud");
  if (options.expectedOrigin && aud && aud !== options.expectedOrigin) {
    throw new Error("initData audience mismatch");
  }
  if (options.expectedOrigin && !aud) {
    throw new Error("initData audience is missing");
  }
  if (options.expectedBotUsername && params.get("bot_username") !== options.expectedBotUsername) {
    throw new Error("initData bot username mismatch");
  }
  if (options.expectedBotId && params.get("bot_id") !== options.expectedBotId) {
    throw new Error("initData bot id mismatch");
  }
  const out: WebAppInitData = { auth_date: params.get("auth_date") ?? "", hash };
  for (const [key, value] of params.entries()) {
    if (key === "hash") continue;
    out[key] = value;
  }
  if (typeof out.user === "string") {
    try {
      out.user = JSON.parse(out.user) as WebAppUser;
    } catch {
      throw new Error("initData user is invalid");
    }
  }
  return out;
}
