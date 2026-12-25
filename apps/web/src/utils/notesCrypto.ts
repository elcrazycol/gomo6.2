// ─── Client-side end-to-end encryption for the personal "Заметки" (Notes) chat ──
//
// Security model: a random 256-bit AES-GCM data key (DEK) is generated on the
// device and stored in localStorage. Every note and every note metadata blob is
// encrypted locally before upload; the server stores opaque ciphertext verbatim
// and never holds the key, so it cannot decrypt a note.
//
// Cross-device access: the device key can be wrapped by a key derived from a
// user-chosen passphrase (PBKDF2-SHA256 → AES-GCM) and stored on the server as
// an opaque `e2ekey1:` backup. A second independent wrap of the same DEK is
// produced for a one-time recovery code. On another device the user enters the
// passphrase (or recovery code), the client unwraps the DEK locally, and the
// server never learns either secret. Changing the passphrase only rewraps the
// same DEK, so existing notes do not need re-encryption.
//
// Payload format: `e2enote1:` + base64(iv (12 bytes) || ciphertext + GCM tag).
// The conversation id is bound as authenticated additional data (AAD), so a
// ciphertext can never be replayed into another conversation.

const KEY_STORAGE = "gomo6:notes:key:v1";
const NOTES_MARKER = "e2enote1:";
const IV_LENGTH = 12;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const RECOVERY_BYTES = 20;

export const NOTES_MARKER_PREFIX = NOTES_MARKER;
export const NOTES_KEY_BACKUP_MARKER = "e2ekey1:";
/** PBKDF2-SHA256 work factor for passphrase/recovery wrapping. */
export const NOTES_KDF_ITERATIONS = 600_000;

/** Shown when a note cannot be decrypted (missing/wrong key on this device). */
export const NOTES_LOCKED = "Заметки зашифрованы — ключ недоступен на этом устройстве";

const WRAP_AAD = new TextEncoder().encode("gomo6:notes-key:v1");

let cachedKey: CryptoKey | null = null;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function cryptoAvailable(): boolean {
  return typeof crypto !== "undefined" && typeof crypto.subtle !== "undefined" && typeof localStorage !== "undefined";
}

function encodeAad(conversationId: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`gomo6:notes:${conversationId}`);
}

// Loads the device key without ever creating one. Reading notes must never
// silently mint a key: on a fresh device that only wants to restore a backup,
// auto-creation would hide the "restore" banner and leave a useless local key
// in the way (which is exactly what made cross-device restore confusing).
// Returns null when no key is stored yet.
async function loadKey(): Promise<CryptoKey | null> {
  if (cachedKey) return cachedKey;
  if (!cryptoAvailable()) return null;
  try {
    const stored = localStorage.getItem(KEY_STORAGE);
    if (stored) {
      const raw = hexToBytes(stored);
      if (raw && raw.length === KEY_BYTES) {
        cachedKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
        return cachedKey;
      }
    }
  } catch {
    // Corrupted key — treat as missing.
  }
  return null;
}

// Creates the device key on first use. Called only when the user actually
// WRITES a note (encryptNote / encryptNotesMeta) or explicitly asks for a key
// (ensureNotesKey / createNotesKeyBackup) — never from decrypt or fingerprint
// paths.
async function loadOrCreateKey(): Promise<CryptoKey | null> {
  const existing = await loadKey();
  if (existing) return existing;

  const raw = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
  try {
    localStorage.setItem(KEY_STORAGE, bytesToHex(raw));
  } catch {
    // Private browsing may block storage; the session key still works.
  }
  cachedKey = key;
  return key;
}

async function rawKeyFromHex(hex: string): Promise<{ key: CryptoKey; raw: Uint8Array<ArrayBuffer> } | null> {
  if (!cryptoAvailable()) return null;
  const raw = hexToBytes(hex.trim());
  if (!raw || raw.length !== KEY_BYTES) return null;
  try {
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
    return { key, raw };
  } catch {
    return null;
  }
}

async function encryptWithKey(key: CryptoKey, plaintext: string, aad: Uint8Array<ArrayBuffer>): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    new TextEncoder().encode(plaintext),
  );
  const blob = new Uint8Array(IV_LENGTH + ciphertext.byteLength);
  blob.set(iv, 0);
  blob.set(new Uint8Array(ciphertext), IV_LENGTH);
  return bytesToBase64(blob);
}

async function decryptWithKey(key: CryptoKey, payload: string, aad: Uint8Array<ArrayBuffer>): Promise<string | null> {
  try {
    const blob = base64ToBytes(payload);
    if (!blob || blob.length <= IV_LENGTH) return null;
    const iv = new Uint8Array(blob.slice(0, IV_LENGTH));
    const ciphertext = new Uint8Array(blob.slice(IV_LENGTH));
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}

/** True if a notes key exists on this device (including an in-memory session key). */
export function hasNotesKey(): boolean {
  if (cachedKey) return true;
  if (typeof localStorage === "undefined") return false;
  try {
    return Boolean(localStorage.getItem(KEY_STORAGE));
  } catch {
    return false;
  }
}

/** Ensures a key exists (generates one on first use) and returns it. */
export async function ensureNotesKey(): Promise<CryptoKey | null> {
  return loadOrCreateKey();
}

/**
 * Encrypts note plaintext for the given conversation. Returns the wire
 * payload (`e2enote1:` prefix + base64) that the server stores verbatim.
 * Throws if the Web Crypto API is unavailable.
 */
export async function encryptNote(plaintext: string, conversationId: string): Promise<string> {
  const key = await loadOrCreateKey();
  if (!key) throw new Error("Web Crypto API недоступен");
  return NOTES_MARKER + await encryptWithKey(key, plaintext, encodeAad(conversationId));
}

/**
 * Decrypts a notes payload. Returns the plaintext, or null when the payload is
 * not a note or cannot be decrypted (missing key, wrong key, tampered blob).
 */
export async function decryptNote(payload: string, conversationId: string): Promise<string | null> {
  if (!payload.startsWith(NOTES_MARKER)) return null;
  const key = await loadKey();
  if (!key) return null;
  return decryptWithKey(key, payload.slice(NOTES_MARKER.length), encodeAad(conversationId));
}

/** Encrypts a note payload with an explicit raw key (used while migrating keys). */
export async function encryptNoteWithRawKey(plaintext: string, conversationId: string, rawHex: string): Promise<string | null> {
  const imported = await rawKeyFromHex(rawHex);
  if (!imported) return null;
  return NOTES_MARKER + await encryptWithKey(imported.key, plaintext, encodeAad(conversationId));
}

/** Decrypts a note payload with an explicit raw key (used while migrating keys). */
export async function decryptNoteWithRawKey(payload: string, conversationId: string, rawHex: string): Promise<string | null> {
  if (!payload.startsWith(NOTES_MARKER)) return null;
  const imported = await rawKeyFromHex(rawHex);
  if (!imported) return null;
  return decryptWithKey(imported.key, payload.slice(NOTES_MARKER.length), encodeAad(conversationId));
}

/** Exports the device key as a 64-char hex string for backup/restore. */
export async function exportNotesKey(): Promise<string | null> {
  // Never mint a key just to export one — a fresh device without a key should
  // restore a backup, not silently generate a new one.
  const key = await loadKey();
  if (!key) return null;
  const raw = await crypto.subtle.exportKey("raw", key);
  return bytesToHex(new Uint8Array(raw));
}

/**
 * Imports a hex key (from a legacy backup or key backup unlock) and makes it
 * the active device key. Returns false when the input is not a valid 32-byte
 * hex key.
 */
export async function importNotesKey(hex: string): Promise<boolean> {
  if (!cryptoAvailable()) return false;
  const raw = hexToBytes(hex.trim());
  if (!raw || raw.length !== KEY_BYTES) return false;
  try {
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
    try {
      localStorage.setItem(KEY_STORAGE, bytesToHex(raw));
    } catch {
      // Storage blocked — import still applies for this session.
    }
    cachedKey = key;
    return true;
  } catch {
    return false;
  }
}

/** Forgets the local device key (the server backup stays untouched). */
export function clearNotesKey(): void {
  cachedKey = null;
  try {
    localStorage.removeItem(KEY_STORAGE);
  } catch {
    // Storage blocked — nothing to remove.
  }
}

// ─── Passphrase + recovery wrapped key backup ───────────────────────────────

export type NotesKeyWrap = {
  /** Base64 of the 16-byte PBKDF2 salt. */
  salt: string;
  /** PBKDF2-SHA256 iteration count. */
  iterations: number;
  /** Base64 of iv (12 bytes) || AES-GCM ciphertext of the raw 32-byte DEK. */
  wrapped: string;
};

export type NotesKeyBackup = {
  v: 1;
  /** First 8 hex chars of SHA-256(DEK) — lets the UI detect a mismatched device key. */
  fingerprint?: string;
  passphrase: NotesKeyWrap;
  recovery?: NotesKeyWrap;
};

export type NotesSecretKind = "passphrase" | "recovery";

function normalizePassphrase(passphrase: string): string {
  return passphrase.trim();
}

export function normalizeRecoveryCode(code: string): string {
  return code.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
}

/** Generates a human-friendly 160-bit recovery code in groups of four hex chars. */
export function generateRecoveryCode(): string {
  const raw = crypto.getRandomValues(new Uint8Array(RECOVERY_BYTES));
  const hex = bytesToHex(raw);
  return hex.match(/.{1,4}/g)?.join("-") ?? hex;
}

export function isValidRecoveryCode(code: string): boolean {
  return normalizeRecoveryCode(code).length === RECOVERY_BYTES * 2;
}

function isValidWrap(value: unknown): value is NotesKeyWrap {
  if (!value || typeof value !== "object") return false;
  const wrap = value as Record<string, unknown>;
  if (typeof wrap.salt !== "string" || typeof wrap.wrapped !== "string") return false;
  if (typeof wrap.iterations !== "number" || !Number.isInteger(wrap.iterations)) return false;
  if (wrap.iterations < 10_000 || wrap.iterations > 5_000_000) return false;
  const salt = base64ToBytes(wrap.salt);
  const wrapped = base64ToBytes(wrap.wrapped);
  return Boolean(salt && salt.length >= 8 && wrapped && wrapped.length > IV_LENGTH);
}

/** Parses and validates an `e2ekey1:` backup payload. */
export function parseNotesKeyBackup(payload: string | null | undefined): NotesKeyBackup | null {
  if (!payload || !payload.startsWith(NOTES_KEY_BACKUP_MARKER)) return null;
  const bytes = base64ToBytes(payload.slice(NOTES_KEY_BACKUP_MARKER.length));
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (parsed.v !== 1) return null;
    if (!isValidWrap(parsed.passphrase)) return null;
    if (parsed.recovery !== undefined && !isValidWrap(parsed.recovery)) return null;
    return {
      v: 1,
      ...(typeof parsed.fingerprint === "string" ? { fingerprint: parsed.fingerprint } : {}),
      passphrase: parsed.passphrase,
      ...(parsed.recovery ? { recovery: parsed.recovery as NotesKeyWrap } : {}),
    };
  } catch {
    return null;
  }
}

function encodeNotesKeyBackup(data: NotesKeyBackup): string {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return NOTES_KEY_BACKUP_MARKER + bytesToBase64(bytes);
}

async function keyFingerprintFromRaw(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return bytesToHex(new Uint8Array(digest)).slice(0, 8);
}

/** Fingerprint of the key wrapped inside a backup payload (or null). */
export function notesKeyBackupFingerprint(payload: string | null | undefined): string | null {
  return parseNotesKeyBackup(payload)?.fingerprint ?? null;
}

async function deriveKek(secret: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function wrapRawKey(raw: Uint8Array<ArrayBuffer>, secret: string): Promise<NotesKeyWrap> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iterations = NOTES_KDF_ITERATIONS;
  const kek = await deriveKek(secret, salt, iterations);
  const wrapped = await encryptWithKey(kek, bytesToHex(raw), WRAP_AAD);
  return {
    salt: bytesToBase64(salt),
    iterations,
    wrapped,
  };
}

async function unwrapRawKey(wrap: NotesKeyWrap, secret: string): Promise<string | null> {
  const salt = base64ToBytes(wrap.salt);
  if (!salt) return null;
  try {
    const kek = await deriveKek(secret, salt, wrap.iterations);
    const hex = await decryptWithKey(kek, wrap.wrapped, WRAP_AAD);
    if (!hex) return null;
    const raw = hexToBytes(hex);
    if (!raw || raw.length !== KEY_BYTES) return null;
    return bytesToHex(raw);
  } catch {
    return null;
  }
}

function secretFor(kind: NotesSecretKind, value: string): string {
  return kind === "recovery" ? normalizeRecoveryCode(value) : normalizePassphrase(value);
}

/**
 * Creates a fresh wrapped backup of the active device key (minting a key if
 * none exists yet) and a new recovery code. Returns null without Web Crypto.
 */
export async function createNotesKeyBackup(
  passphrase: string,
  options?: { recoveryCode?: string },
): Promise<{ payload: string; recoveryCode: string } | null> {
  if (!cryptoAvailable()) return null;
  const phrase = normalizePassphrase(passphrase);
  if (!phrase) return null;
  const key = await loadOrCreateKey();
  if (!key) return null;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const recoveryCode = options?.recoveryCode ?? generateRecoveryCode();
  const normalizedRecovery = normalizeRecoveryCode(recoveryCode);
  if (normalizedRecovery.length !== RECOVERY_BYTES * 2) return null;
  const passphraseWrap = await wrapRawKey(raw, phrase);
  const recoveryWrap = await wrapRawKey(raw, normalizedRecovery);
  const data: NotesKeyBackup = {
    v: 1,
    fingerprint: await keyFingerprintFromRaw(raw),
    passphrase: passphraseWrap,
    recovery: recoveryWrap,
  };
  return { payload: encodeNotesKeyBackup(data), recoveryCode };
}

/**
 * Unwraps the backup with a passphrase or recovery code and returns the raw
 * DEK hex without changing the active device key.
 */
export async function unwrapNotesKeyBackup(
  payload: string,
  secret: string,
  kind: NotesSecretKind,
): Promise<string | null> {
  const data = parseNotesKeyBackup(payload);
  if (!data) return null;
  if (kind === "recovery" && !data.recovery) return null;
  const wrap = kind === "recovery" ? data.recovery! : data.passphrase;
  const value = secretFor(kind, secret);
  if (!value) return null;
  return unwrapRawKey(wrap, value);
}

/** Unwraps the backup and makes the DEK the active key on this device. */
export async function unlockNotesKeyBackup(
  payload: string,
  secret: string,
  kind: NotesSecretKind,
): Promise<boolean> {
  const hex = await unwrapNotesKeyBackup(payload, secret, kind);
  if (!hex) return false;
  return importNotesKey(hex);
}

/**
 * Rewraps the active device key with a new passphrase, keeping existing notes
 * and the existing recovery wrap untouched. Generates a recovery code only if
 * the old payload had none.
 */
export async function rewrapNotesKeyPassphrase(
  payload: string,
  newPassphrase: string,
): Promise<{ payload: string; recoveryCode?: string } | null> {
  if (!cryptoAvailable()) return null;
  const phrase = normalizePassphrase(newPassphrase);
  if (!phrase) return null;
  const key = await loadKey();
  if (!key) return null;
  const existing = parseNotesKeyBackup(payload);
  if (!existing) return null;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const fingerprint = await keyFingerprintFromRaw(raw);
  // Never mix two different data keys in one backup (passphrase wrapping one
  // DEK while recovery still wraps another): refuse when the local key does
  // not match the saved backup fingerprint.
  if (existing.fingerprint && existing.fingerprint !== fingerprint) return null;
  const passphraseWrap = await wrapRawKey(raw, phrase);
  let recovery = existing.recovery;
  let recoveryCode: string | undefined;
  if (!recovery) {
    recoveryCode = generateRecoveryCode();
    recovery = await wrapRawKey(raw, normalizeRecoveryCode(recoveryCode));
  }
  const data: NotesKeyBackup = {
    v: 1,
    fingerprint,
    passphrase: passphraseWrap,
    recovery,
  };
  return {
    payload: encodeNotesKeyBackup(data),
    ...(recoveryCode ? { recoveryCode } : {}),
  };
}

/**
 * Replaces the recovery wrap with a fresh recovery code, preserving the
 * passphrase wrap. The old code stops working immediately.
 */
export async function rewrapNotesRecovery(
  payload: string,
): Promise<{ payload: string; recoveryCode: string } | null> {
  if (!cryptoAvailable()) return null;
  const key = await loadKey();
  if (!key) return null;
  const existing = parseNotesKeyBackup(payload);
  if (!existing) return null;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const fingerprint = await keyFingerprintFromRaw(raw);
  if (existing.fingerprint && existing.fingerprint !== fingerprint) return null;
  const recoveryCode = generateRecoveryCode();
  const recovery = await wrapRawKey(raw, normalizeRecoveryCode(recoveryCode));
  const data: NotesKeyBackup = {
    v: 1,
    fingerprint,
    passphrase: existing.passphrase,
    recovery,
  };
  return { payload: encodeNotesKeyBackup(data), recoveryCode };
}

// ─── Notes organization metadata (pin / reaction tags) ──────────────────────
// The same E2E scheme protects the per-note metadata: a small JSON object is
// encrypted with the device key + conversation AAD, and the server stores the
// opaque blob verbatim. Pinned state and emoji reaction tags are just as
// unreadable to the server as the note bodies themselves.
//
// Tags are the note's reactions: `reactions` is the ordered list of emoji the
// user attached. Legacy folder/text-tag fields are deliberately ignored.

export type NotesMeta = {
  pinned?: boolean;
  reactions?: string[];
};

function normalizeMeta(meta: NotesMeta): NotesMeta {
  const normalized: NotesMeta = {};
  if (typeof meta.pinned === "boolean") normalized.pinned = meta.pinned;
  if (Array.isArray(meta.reactions)) {
    const seen = new Set<string>();
    const reactions: string[] = [];
    for (const value of meta.reactions) {
      if (typeof value !== "string") continue;
      const emoji = value.trim();
      if (!emoji || seen.has(emoji)) continue;
      seen.add(emoji);
      reactions.push(emoji);
    }
    if (reactions.length > 0) normalized.reactions = reactions;
  }
  return normalized;
}

function parseMetaPlain(plain: string): NotesMeta | null {
  try {
    const parsed = JSON.parse(plain) as Record<string, unknown>;
    const meta: NotesMeta = {};
    if (typeof parsed.pinned === "boolean") meta.pinned = parsed.pinned;
    if (Array.isArray(parsed.reactions)) {
      meta.reactions = parsed.reactions
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim())
        .filter((tag) => tag !== "");
    }
    return meta;
  } catch {
    return null;
  }
}

/** Encrypts notes metadata for server storage. Returns the wire payload. */
export async function encryptNotesMeta(meta: NotesMeta, conversationId: string): Promise<string> {
  return encryptNote(JSON.stringify(normalizeMeta(meta)), conversationId);
}

/**
 * Decrypts notes metadata. Returns null when absent, not a notes payload, or
 * unreadable (missing/wrong key, tampered blob).
 */
export async function decryptNotesMeta(
  payload: string | null | undefined,
  conversationId: string,
): Promise<NotesMeta | null> {
  if (!payload) return null;
  const plain = await decryptNote(payload, conversationId);
  if (!plain) return null;
  return parseMetaPlain(plain);
}

/** Encrypts notes metadata with an explicit raw key. */
export async function encryptNotesMetaWithRawKey(
  meta: NotesMeta,
  conversationId: string,
  rawHex: string,
): Promise<string | null> {
  return encryptNoteWithRawKey(JSON.stringify(normalizeMeta(meta)), conversationId, rawHex);
}

/** Decrypts notes metadata with an explicit raw key. */
export async function decryptNotesMetaWithRawKey(
  payload: string | null | undefined,
  conversationId: string,
  rawHex: string,
): Promise<NotesMeta | null> {
  if (!payload) return null;
  const plain = await decryptNoteWithRawKey(payload, conversationId, rawHex);
  if (!plain) return null;
  return parseMetaPlain(plain);
}

/** Short fingerprint of the active key (first 8 hex chars of SHA-256). */
export async function notesKeyFingerprint(): Promise<string | null> {
  const key = await loadKey();
  if (!key) return null;
  const raw = await crypto.subtle.exportKey("raw", key);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return bytesToHex(new Uint8Array(digest)).slice(0, 8);
}
