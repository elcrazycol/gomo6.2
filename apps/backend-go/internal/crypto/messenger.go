package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"

	"golang.org/x/crypto/hkdf"
)

// ParseMessengerKey parses the messenger encryption key from either a raw
// 32-byte string or a 64-character hex-encoded string (as produced by
// `openssl rand -hex 32`). It returns the decoded 32-byte key.
func ParseMessengerKey(key string) ([]byte, error) {
	if len(key) == 64 {
		decoded, err := hex.DecodeString(key)
		if err == nil && len(decoded) == 32 {
			return decoded, nil
		}
		if err != nil {
			return nil, fmt.Errorf("invalid hex key: %w", err)
		}
		return nil, fmt.Errorf("invalid hex key length after decode: %d", len(decoded))
	}
	if len(key) == 32 {
		return []byte(key), nil
	}
	return nil, fmt.Errorf("key must be exactly 32 bytes or 64 hex chars, got %d", len(key))
}

// Messenger encryption provides AES-256-GCM field-level encryption for messenger content.
//
// Keyring model (v3):
//   - one or more 256-bit master keys, addressed by a short key id;
//   - `MESSENGER_ENCRYPTION_KEYS` (comma/semicolon separated `id=<key>`)
//     plus `MESSENGER_ENCRYPTION_KEY_ID` selects the active key;
//   - the single-key env vars `MESSENGER_ENCRYPTION_KEY` / `ENCRYPTION_KEY`
//     remain supported (active id = MESSENGER_ENCRYPTION_KEY_ID or "k1");
//   - per-purpose keys are derived per conversation via HKDF and every
//     v3 ciphertext carries its key id + purpose and is bound with AAD.
//
// Legacy raw ciphertexts (no `gomo6enc3:` envelope) stay decryptable so the
// data written before the keyring rollout keeps working; new writes never use
// the legacy format.

var (
	mu          sync.Mutex
	masterKey   []byte
	keyring     map[string][]byte
	activeKeyID string
)

// DefaultKeyID is the key id used when only the single-key env var is set.
const DefaultKeyID = "k1"

// Key derivation versions.
const (
	// KeyVersionLegacy uses the original HMAC-SHA256 derivation.
	// Kept for decrypting existing messages.
	KeyVersionLegacy = 1
	// KeyVersionHKDF uses RFC-5869 HKDF-SHA256 for deriving per-conversation keys.
	KeyVersionHKDF = 2
)

// DecryptionFailedPlaceholder replaces ciphertext whenever a message cannot be
// decrypted (wrong key version, corrupted payload, etc.). It is returned to
// clients instead of the raw encrypted blob so the ciphertext is never exposed
// through the API or WebSocket broadcasts.
const DecryptionFailedPlaceholder = "🔒 Сообщение недоступно"

// loadKeyLocked re-reads the keyring from the environment, clearing it when
// the variables are absent or invalid. The keyring is re-read on every call
// instead of being cached with sync.Once: handler tests deliberately set and
// clear MESSENGER_ENCRYPTION_KEY around individual cases, and a once-guarded
// load made the whole package's behavior depend on which test ran first —
// crypto operations must be order-independent in test binaries. Locked by mu.
func loadKeyLocked() {
	masterKey = nil
	keyring = nil
	activeKeyID = ""

	entries := make(map[string][]byte)
	order := make([]string, 0, 4)
	active := strings.TrimSpace(os.Getenv("MESSENGER_ENCRYPTION_KEY_ID"))

	if raw := strings.TrimSpace(os.Getenv("MESSENGER_ENCRYPTION_KEYS")); raw != "" {
		parts := strings.FieldsFunc(raw, func(r rune) bool {
			return r == ',' || r == ';' || r == '\n'
		})
		for _, part := range parts {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			id, value, found := strings.Cut(part, "=")
			id = strings.TrimSpace(id)
			value = strings.TrimSpace(value)
			if !found || !validKeyID(id) || value == "" {
				return // invalid keyring: fail closed (all keys cleared)
			}
			if _, dup := entries[id]; dup {
				return
			}
			key, err := ParseMessengerKey(value)
			if err != nil {
				return
			}
			entries[id] = key
			order = append(order, id)
		}
	}

	if len(entries) == 0 {
		key := os.Getenv("MESSENGER_ENCRYPTION_KEY")
		if key == "" {
			key = os.Getenv("ENCRYPTION_KEY")
		}
		if key == "" {
			return
		}
		parsed, err := ParseMessengerKey(key)
		if err != nil {
			return
		}
		if active == "" {
			active = DefaultKeyID
		}
		if !validKeyID(active) {
			return
		}
		entries[active] = parsed
		order = append(order, active)
	}

	if active == "" {
		active = order[0]
	}
	if _, ok := entries[active]; !ok || !validKeyID(active) {
		return
	}

	keyring = entries
	activeKeyID = active
	masterKey = entries[active]
}

// validKeyID restricts key ids to a short printable, separator-free token so
// they can be embedded in the ciphertext envelope safely.
func validKeyID(id string) bool {
	if len(id) == 0 || len(id) > 32 {
		return false
	}
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}

// Init loads the master encryption keyring from the environment.
// In production a missing or invalid key is a fatal misconfiguration — the
// process must not serve messenger content it cannot decrypt — so Init exits
// the process, matching the historical fail-fast contract. In test binaries
// the same condition must never kill the suite: many handler tests exercise
// encryption paths while deliberately leaving the env key unset, and the
// failure is expected to surface as an ordinary encryption error instead.
func Init() {
	mu.Lock()
	defer mu.Unlock()
	loadKeyLocked()
	if testing.Testing() {
		return
	}
	if keyring == nil {
		if strings.TrimSpace(os.Getenv("MESSENGER_ENCRYPTION_KEYS")) != "" {
			log.Fatalf("[Crypto] FATAL: invalid MESSENGER_ENCRYPTION_KEYS / MESSENGER_ENCRYPTION_KEY_ID")
		}
		key := os.Getenv("MESSENGER_ENCRYPTION_KEY")
		if key == "" {
			key = os.Getenv("ENCRYPTION_KEY")
		}
		if key == "" {
			log.Fatalf("[Crypto] FATAL: MESSENGER_ENCRYPTION_KEY is required. Generate with: openssl rand -hex 32")
		}
		if _, err := ParseMessengerKey(key); err != nil {
			log.Fatalf("[Crypto] FATAL: invalid MESSENGER_ENCRYPTION_KEY: %v", err)
		}
		log.Fatalf("[Crypto] FATAL: messenger keyring failed to initialize")
	}
}

// GetMasterKey returns the active master key. It is nil when no valid key is
// configured (test binaries only — production Init exits instead); callers
// treat nil as "encryption unavailable", which surfaces as a clear error.
func GetMasterKey() []byte {
	Init()
	mu.Lock()
	defer mu.Unlock()
	return masterKey
}

// ActiveKeyID returns the id of the key used for new ciphertexts ("" when no
// key is configured).
func ActiveKeyID() string {
	Init()
	mu.Lock()
	defer mu.Unlock()
	return activeKeyID
}

// KeyIDs returns the configured key ids in sorted order (for diagnostics and
// rotation jobs).
func KeyIDs() []string {
	Init()
	mu.Lock()
	defer mu.Unlock()
	ids := make([]string, 0, len(keyring))
	for id := range keyring {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func keyByID(id string) ([]byte, bool) {
	Init()
	mu.Lock()
	defer mu.Unlock()
	key, ok := keyring[id]
	return key, ok
}

func activeKey() (string, []byte, error) {
	Init()
	mu.Lock()
	defer mu.Unlock()
	if activeKeyID == "" || len(masterKey) == 0 {
		return "", nil, fmt.Errorf("messenger encryption key is not configured")
	}
	return activeKeyID, masterKey, nil
}

// DeriveConversationKey derives a 32-byte key for a conversation using the
// requested KDF version with the active master key. New encryption uses the
// v3 envelope derivation (see envelope.go); this helper is kept for legacy
// decrypt/encrypt compatibility and tests.
func DeriveConversationKey(version int, conversationID string) []byte {
	switch version {
	case KeyVersionHKDF:
		return deriveConversationKeyHKDF(GetMasterKey(), conversationID)
	default:
		return deriveConversationKeyLegacy(GetMasterKey(), conversationID)
	}
}

func deriveConversationKeyLegacy(key []byte, conversationID string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("gomo6-messenger-v1"))
	mac.Write([]byte(conversationID))
	mac.Write([]byte{0x01})
	return mac.Sum(nil)
}

func deriveConversationKeyHKDF(key []byte, conversationID string) []byte {
	salt := []byte("gomo6-messenger-hkdf-v2")
	info := []byte(conversationID)
	r := hkdf.New(sha256.New, key, salt, info)
	out := make([]byte, 32)
	if _, err := io.ReadFull(r, out); err != nil {
		// HKDF-Extract/Expand with SHA-256 cannot fail in practice for 32 bytes.
		return deriveConversationKeyLegacy(key, conversationID)
	}
	return out
}

// Encrypt encrypts plaintext using AES-256-GCM with the given key.
func Encrypt(key []byte, plaintext string) (string, error) {
	blob, err := sealGCM(key, []byte(plaintext), nil)
	if err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(blob), nil
}

// Decrypt decrypts AES-256-GCM encrypted content using the given key.
func Decrypt(key []byte, encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	blob, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("not encrypted (base64 decode failed)")
	}
	plaintext, err := openGCM(key, blob, nil)
	if err != nil {
		return "", err
	}
	return string(plaintext), nil
}

func sealGCM(key, plaintext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("cipher init: %w", err)
	}
	aesGCM, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("GCM init: %w", err)
	}
	nonce := make([]byte, aesGCM.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("nonce gen: %w", err)
	}
	return aesGCM.Seal(nonce, nonce, plaintext, aad), nil
}

func openGCM(key, blob, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("cipher init: %w", err)
	}
	aesGCM, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("GCM init: %w", err)
	}
	nonceSize := aesGCM.NonceSize()
	if len(blob) < nonceSize {
		return nil, fmt.Errorf("ciphertext too short (%d bytes)", len(blob))
	}
	nonce, ciphertext := blob[:nonceSize], blob[nonceSize:]
	plaintext, err := aesGCM.Open(nil, nonce, ciphertext, aad)
	if err != nil {
		return nil, fmt.Errorf("decryption failed")
	}
	return plaintext, nil
}

// EncryptMaster encrypts using the active master key (legacy raw format).
func EncryptMaster(plaintext string) (string, error) {
	_, key, err := activeKey()
	if err != nil {
		return "", err
	}
	return Encrypt(key, plaintext)
}

// DecryptMaster decrypts legacy master-key ciphertext, trying the active key
// first and then any other key in the ring (rotation compatibility).
func DecryptMaster(encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	blob, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("not encrypted (base64 decode failed)")
	}
	Init()
	mu.Lock()
	keys := keyCandidatesLocked()
	mu.Unlock()
	for _, k := range keys {
		if plain, err := openGCM(k, blob, nil); err == nil {
			return string(plain), nil
		}
	}
	return "", fmt.Errorf("decryption failed")
}

// keyCandidatesLocked returns the active key first, then the remaining keys in
// a stable order. Caller holds mu.
func keyCandidatesLocked() [][]byte {
	if len(keyring) == 0 {
		if len(masterKey) > 0 {
			return [][]byte{masterKey}
		}
		return nil
	}
	ids := make([]string, 0, len(keyring))
	for id := range keyring {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([][]byte, 0, len(ids))
	if key, ok := keyring[activeKeyID]; ok {
		out = append(out, key)
	}
	for _, id := range ids {
		if id == activeKeyID {
			continue
		}
		out = append(out, keyring[id])
	}
	return out
}

func legacyDecryptForConversation(conversationID string, blob []byte) (string, error) {
	Init()
	mu.Lock()
	keys := keyCandidatesLocked()
	mu.Unlock()
	for _, key := range keys {
		if plain, err := openGCM(deriveConversationKeyHKDF(key, conversationID), blob, nil); err == nil {
			return string(plain), nil
		}
		if plain, err := openGCM(deriveConversationKeyLegacy(key, conversationID), blob, nil); err == nil {
			return string(plain), nil
		}
	}
	return "", fmt.Errorf("decryption failed")
}

// EncryptForConversation encrypts using the active v3 per-conversation key
// with the default (empty) field selector. Prefer EncryptMessageContent /
// EncryptPreview so the ciphertext is bound to its row/field via AAD.
func EncryptForConversation(conversationID, plaintext string) (string, error) {
	return encryptEnvelope(conversationID, PurposeMessage, "", plaintext)
}

// DecryptForConversation decrypts either a v3 envelope (default field) or a
// legacy raw per-conversation ciphertext (HKDF v2 / HMAC v1, any key in the
// ring for rotation compatibility).
func DecryptForConversation(conversationID, encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	if IsEnvelope(encoded) {
		return decryptEnvelope(conversationID, PurposeMessage, "", encoded)
	}
	blob, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("not encrypted (base64 decode failed)")
	}
	return legacyDecryptForConversation(conversationID, blob)
}

// EncryptBytes encrypts raw bytes using AES-256-GCM with the active master
// key (legacy object format). New attachment writes use EncryptAttachment.
func EncryptBytes(plaintext []byte) ([]byte, error) {
	_, key, err := activeKey()
	if err != nil {
		return nil, err
	}
	return sealGCM(key, plaintext, nil)
}

// DecryptBytes decrypts legacy raw bytes using the master keyring.
func DecryptBytes(data []byte) ([]byte, error) {
	if len(data) == 0 {
		return data, nil
	}
	Init()
	mu.Lock()
	keys := keyCandidatesLocked()
	mu.Unlock()
	for _, key := range keys {
		if plain, err := openGCM(key, data, nil); err == nil {
			return plain, nil
		}
	}
	return nil, fmt.Errorf("decryption failed")
}
