package crypto

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"strings"

	"golang.org/x/crypto/hkdf"
)

// v3 ciphertext envelope:
//
//	gomo6enc3:<key_id>:<purpose>:<base64(nonce || ciphertext || tag)>
//
// The purpose selects an independent per-conversation key
// (HKDF(master, salt="gomo6-messenger-hkdf-v3", info=purpose || 0x00 || conv)),
// and the AAD binds purpose + key id + conversation + field selector so a
// ciphertext cannot be moved to another conversation, field, or message.
const (
	envelopePrefix = "gomo6enc3:"

	// PurposeMessage is the per-conversation key for message bodies.
	PurposeMessage = "message"
	// PurposePreview is the independent key for chat-list previews.
	PurposePreview = "preview"
)

// IsEnvelope reports whether a stored value uses the v3 envelope format.
func IsEnvelope(s string) bool {
	return strings.HasPrefix(s, envelopePrefix)
}

func validPurpose(purpose string) bool {
	if purpose == "" || len(purpose) > 32 {
		return false
	}
	for _, r := range purpose {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' {
			continue
		}
		return false
	}
	return true
}

// deriveV3Key derives the 32-byte AES key for (master key, purpose, conversation).
func deriveV3Key(master []byte, purpose, conversationID string) []byte {
	salt := []byte("gomo6-messenger-hkdf-v3")
	info := []byte(purpose + "\x00" + conversationID)
	r := hkdf.New(sha256.New, master, salt, info)
	out := make([]byte, 32)
	if _, err := io.ReadFull(r, out); err != nil {
		// HKDF-Extract/Expand with SHA-256 cannot fail for 32 bytes.
		panic("crypto: HKDF failed: " + err.Error())
	}
	return out
}

func v3AAD(purpose, keyID, conversationID, field string) []byte {
	return []byte("gomo6:v3:" + purpose + ":" + keyID + ":" + conversationID + ":" + field)
}

func encryptEnvelope(conversationID, purpose, field, plaintext string) (string, error) {
	if !validPurpose(purpose) {
		return "", fmt.Errorf("invalid encryption purpose")
	}
	keyID, master, err := activeKey()
	if err != nil {
		return "", err
	}
	key := deriveV3Key(master, purpose, conversationID)
	blob, err := sealGCM(key, []byte(plaintext), v3AAD(purpose, keyID, conversationID, field))
	if err != nil {
		return "", err
	}
	return envelopePrefix + keyID + ":" + purpose + ":" + base64.RawStdEncoding.EncodeToString(blob), nil
}

func decryptEnvelope(conversationID, expectedPurpose, field, encoded string) (string, error) {
	if !IsEnvelope(encoded) {
		return "", fmt.Errorf("not an envelope")
	}
	rest := strings.TrimPrefix(encoded, envelopePrefix)
	keyID, rest, ok := strings.Cut(rest, ":")
	if !ok || !validKeyID(keyID) {
		return "", fmt.Errorf("malformed envelope key id")
	}
	purpose, body, ok := strings.Cut(rest, ":")
	if !ok || !validPurpose(purpose) || body == "" {
		return "", fmt.Errorf("malformed envelope")
	}
	if purpose != expectedPurpose {
		return "", fmt.Errorf("envelope purpose mismatch")
	}
	master, ok := keyByID(keyID)
	if !ok {
		return "", fmt.Errorf("unknown encryption key id")
	}
	blob, err := base64.RawStdEncoding.DecodeString(body)
	if err != nil {
		return "", fmt.Errorf("malformed envelope payload")
	}
	key := deriveV3Key(master, purpose, conversationID)
	plain, err := openGCM(key, blob, v3AAD(purpose, keyID, conversationID, field))
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

// EncryptMessageContent encrypts a message body bound to conversation + row id.
func EncryptMessageContent(conversationID, messageID, plaintext string) (string, error) {
	return encryptEnvelope(conversationID, PurposeMessage, messageField(messageID), plaintext)
}

func messageField(messageID string) string {
	if messageID == "" {
		return ""
	}
	return "msg:" + messageID
}

// DecryptMessageContent decrypts a v3 message envelope bound to the message
// row (or the legacy default field for pre-field-binding envelopes), falling
// back to legacy raw per-conversation/master ciphertexts for old rows.
func DecryptMessageContent(conversationID, messageID, encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	if IsEnvelope(encoded) {
		if messageID != "" {
			if plain, err := decryptEnvelope(conversationID, PurposeMessage, messageField(messageID), encoded); err == nil {
				return plain, nil
			}
		}
		if plain, err := decryptEnvelope(conversationID, PurposeMessage, "", encoded); err == nil {
			return plain, nil
		}
		return "", fmt.Errorf("decryption failed")
	}
	blob, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("not encrypted (base64 decode failed)")
	}
	if plain, err := legacyDecryptForConversation(conversationID, blob); err == nil {
		return plain, nil
	}
	// Legacy fallback: master-key ciphertext from the pre-conversation era.
	Init()
	mu.Lock()
	keys := keyCandidatesLocked()
	mu.Unlock()
	for _, key := range keys {
		if plain, err := openGCM(key, blob, nil); err == nil {
			return string(plain), nil
		}
	}
	return "", fmt.Errorf("decryption failed")
}

// EncryptPreview encrypts the chat-list preview with an independent purpose key.
func EncryptPreview(conversationID, plaintext string) (string, error) {
	return encryptEnvelope(conversationID, PurposePreview, "", plaintext)
}

// DecryptPreview decrypts a v3 preview envelope or a legacy raw preview.
func DecryptPreview(conversationID, encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	if IsEnvelope(encoded) {
		return decryptEnvelope(conversationID, PurposePreview, "", encoded)
	}
	blob, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("not encrypted (base64 decode failed)")
	}
	if plain, err := legacyDecryptForConversation(conversationID, blob); err == nil {
		return plain, nil
	}
	Init()
	mu.Lock()
	keys := keyCandidatesLocked()
	mu.Unlock()
	for _, key := range keys {
		if plain, err := openGCM(key, blob, nil); err == nil {
			return string(plain), nil
		}
	}
	return "", fmt.Errorf("decryption failed")
}
