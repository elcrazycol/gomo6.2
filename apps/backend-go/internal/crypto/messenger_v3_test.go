package crypto

import (
	"bytes"
	"strings"
	"testing"
)

const (
	keyA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	keyB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

func TestEnvelopeV3_RoundTripAndShape(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "old="+keyA+",new="+keyB)
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "new")

	enc, err := EncryptMessageContent("conv-1", "msg-1", "secret text")
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	if !strings.HasPrefix(enc, envelopePrefix+"new:"+PurposeMessage+":") {
		t.Fatalf("unexpected envelope: %q", enc)
	}
	dec, err := DecryptMessageContent("conv-1", "msg-1", enc)
	if err != nil || dec != "secret text" {
		t.Fatalf("decrypt: %q, %v", dec, err)
	}
	// The old default field selector (pre-field-binding) still opens the
	// envelope via the compatibility path, but a wrong conversation never does.
	if _, err := DecryptMessageContent("conv-2", "msg-1", enc); err == nil {
		t.Fatal("envelope must be bound to the conversation via AAD/key derivation")
	}
}

func TestEnvelopeV3_PurposeSeparation(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", keyA)
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "")
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "")

	msg, err := EncryptMessageContent("conv-1", "m1", "message body")
	if err != nil {
		t.Fatal(err)
	}
	prev, err := EncryptPreview("conv-1", "preview text")
	if err != nil {
		t.Fatal(err)
	}
	if msg == prev {
		t.Fatal("two encryptions must differ (random nonce)")
	}
	if strings.HasPrefix(prev, envelopePrefix) == false || !strings.Contains(prev, ":"+PurposePreview+":") {
		t.Fatalf("unexpected preview envelope: %q", prev)
	}
	if _, err := DecryptPreview("conv-1", msg); err == nil {
		t.Fatal("a message ciphertext must not open as a preview")
	}
	if _, err := DecryptMessageContent("conv-1", "m1", prev); err == nil {
		t.Fatal("a preview ciphertext must not open as a message")
	}
}

func TestKeyringRotation_OldEnvelopeAndLegacyStillDecrypt(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "old="+keyA)
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "old")

	legacy, err := EncryptForConversation("conv-rot", "legacy ciphertext")
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a legacy raw HKDF-v2 row written before v3 envelopes existed.
	legacyRaw, err := Encrypt(deriveConversationKeyHKDF(mustKey(t, keyA), "conv-rot"), "old raw row")
	if err != nil {
		t.Fatal(err)
	}

	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "old="+keyA+",new="+keyB)
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "new")
	rotated, err := EncryptMessageContent("conv-rot", "m2", "new row")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rotated, ":"+"new"+":") {
		t.Fatalf("expected active key id new, got %q", rotated)
	}

	// New ciphertext decrypts while both keys are in the ring; old v3/raw
	// ciphertexts stay readable after the rotation.
	if got, err := DecryptMessageContent("conv-rot", "m2", rotated); err != nil || got != "new row" {
		t.Fatalf("rotated decrypt: %q, %v", got, err)
	}
	if got, err := DecryptForConversation("conv-rot", legacy); err != nil || got != "legacy ciphertext" {
		t.Fatalf("old v3 decrypt: %q, %v", got, err)
	}
	if got, err := DecryptMessageContent("conv-rot", "legacy", legacyRaw); err != nil || got != "old raw row" {
		t.Fatalf("legacy raw decrypt: %q, %v", got, err)
	}

	// Removing the old key makes the old ciphertext unreadable (fails closed).
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "new="+keyB)
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "new")
	if _, err := DecryptForConversation("conv-rot", legacy); err == nil {
		t.Fatal("old envelope must fail once its key id leaves the ring")
	}
}

func TestKeyring_InvalidConfigClearsKeys(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "bad id="+keyA)
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "")
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "")
	t.Setenv("ENCRYPTION_KEY", "")
	if _, err := EncryptMessageContent("c", "m", "x"); err == nil {
		t.Fatal("invalid keyring must not encrypt")
	}
}

func TestAttachmentEnvelope_RoundTripAndBinding(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", keyA)
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "")
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "")

	payload := []byte("photo bytes \x00\x01\xff")
	enc, err := EncryptAttachment("uploads", "user1/messenger/photo.jpg", payload)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(enc, attachmentMagic) {
		t.Fatal("attachment must carry the v3 magic header")
	}
	dec, err := DecryptAttachment("uploads", "user1/messenger/photo.jpg", enc)
	if err != nil || !bytes.Equal(dec, payload) {
		t.Fatalf("roundtrip: %q, %v", dec, err)
	}
	if _, err := DecryptAttachment("uploads", "user2/messenger/photo.jpg", enc); err == nil {
		t.Fatal("attachment ciphertext must be bound to its object key")
	}
	if _, err := DecryptAttachment("other-bucket", "user1/messenger/photo.jpg", enc); err == nil {
		t.Fatal("attachment ciphertext must be bound to its bucket")
	}
	if _, err := DecryptAttachment("uploads", "user1/messenger/photo.jpg", []byte("plain text file")); err == nil {
		t.Fatal("plaintext objects must be rejected, not served")
	}
}

func TestAttachmentEnvelope_LegacyStillDecrypts(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", keyA)
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "")
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "")

	legacy, err := EncryptBytes([]byte("old attachment"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.HasPrefix(legacy, attachmentMagic) {
		t.Fatal("EncryptBytes is the legacy format")
	}
	dec, err := DecryptAttachment("uploads", "u/messenger/old.bin", legacy)
	if err != nil || string(dec) != "old attachment" {
		t.Fatalf("legacy attachment: %q, %v", dec, err)
	}
}

func mustKey(t *testing.T, hexKey string) []byte {
	t.Helper()
	k, err := ParseMessengerKey(hexKey)
	if err != nil {
		t.Fatal(err)
	}
	return k
}
