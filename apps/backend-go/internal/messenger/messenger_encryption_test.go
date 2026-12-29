package messenger

import (
	"encoding/hex"
	"strings"
	"testing"

	"github.com/gomo6/backend/internal/crypto"
)

func TestEncryptDecryptRoundTrip(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")

	plaintext := "Hello, World! Привет мир! 🎉"
	encrypted, err := EncryptContentForConversation("conv-1", plaintext)
	if err != nil {
		t.Fatalf("EncryptContentForConversation failed: %v", err)
	}
	if encrypted == plaintext {
		t.Fatal("encrypted text should differ from plaintext")
	}
	if !crypto.IsEnvelope(encrypted) {
		t.Fatalf("expected v3 envelope, got %q", encrypted)
	}
	decrypted, err := decryptAndVerifyContent("conv-1", encrypted)
	if err != nil {
		t.Fatalf("decrypt failed: %v", err)
	}
	if decrypted != plaintext {
		t.Errorf("decrypted %q, want %q", decrypted, plaintext)
	}
}

func TestParseMessengerKey(t *testing.T) {
	tests := []struct {
		name    string
		key     string
		wantLen int
		wantErr bool
	}{
		{"raw 32 bytes", "0123456789abcdef0123456789abcdef", 32, false},
		{"hex 64 chars", hex.EncodeToString([]byte("0123456789abcdef0123456789abcdef")), 32, false},
		{"short", "short", 0, true},
		{"63 chars", strings.Repeat("a", 63), 0, true},
		{"65 chars", strings.Repeat("a", 65), 0, true},
		{"invalid hex 64 chars", strings.Repeat("g", 64), 0, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := crypto.ParseMessengerKey(tt.key)
			if tt.wantErr {
				if err == nil {
					t.Errorf("expected error for key %q", tt.key)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if len(got) != tt.wantLen {
				t.Errorf("got length %d, want %d", len(got), tt.wantLen)
			}
		})
	}
}

func TestEncryptWithHexKey(t *testing.T) {
	rawKey := "0123456789abcdef0123456789abcdef"
	t.Setenv("MESSENGER_ENCRYPTION_KEY", hex.EncodeToString([]byte(rawKey)))

	encrypted, err := EncryptContentForConversation("conv-hex", "hex key test")
	if err != nil {
		t.Fatalf("encrypt failed: %v", err)
	}
	decrypted, err := decryptAndVerifyContent("conv-hex", encrypted)
	if err != nil {
		t.Fatalf("decrypt failed: %v", err)
	}
	if decrypted != "hex key test" {
		t.Errorf("decrypted %q, want hex key test", decrypted)
	}
}

func TestEncryptWithoutKeyFails(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "")
	t.Setenv("ENCRYPTION_KEY", "")
	t.Setenv("MESSENGER_ENCRYPTION_KEYS", "")
	t.Setenv("MESSENGER_ENCRYPTION_KEY_ID", "")
	if _, err := EncryptContentForConversation("conv-none", "x"); err == nil {
		t.Fatal("encryption without a key must fail")
	}
}

func TestDecryptEmptyString(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	msg := &MessageResponse{Content: ""}
	decryptMessageContent("conv-1", msg)
	if msg.Content != "" {
		t.Fatalf("empty content must stay empty, got %q", msg.Content)
	}
}

func TestDecryptNonEncryptedDataReturnsPlaceholder(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	msg := &MessageResponse{Content: "short", ConversationID: "conv-1"}
	decryptMessageContent("conv-1", msg)
	if msg.Content != crypto.DecryptionFailedPlaceholder {
		t.Fatalf("expected placeholder, got %q", msg.Content)
	}
}

func TestEncryptDecryptMultipleMessages(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	messages := []string{"", "a", "Hello!", strings.Repeat("x", 4096), "Unicode: привет мир 🎉"}
	for i, msg := range messages {
		enc, err := EncryptContentForConversation("conv-multi", msg)
		if err != nil {
			t.Fatalf("encrypt[%d] failed: %v", i, err)
		}
		dec, err := decryptAndVerifyContent("conv-multi", enc)
		if err != nil {
			t.Fatalf("decrypt[%d] failed: %v", i, err)
		}
		if dec != msg {
			t.Errorf("decrypt[%d]: got %q, want %q", i, dec, msg)
		}
	}
}

func TestEncryptDifferentNonces(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	enc1, _ := EncryptContentForConversation("conv-nonce", "same message")
	enc2, _ := EncryptContentForConversation("conv-nonce", "same message")
	if enc1 == enc2 {
		t.Error("two encryptions of same text should produce different ciphertexts (random nonce)")
	}
}

// ─── decryptMessageContent: never leak ciphertext ──────────────────────────

func TestDecryptMessageContent_Success(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	encrypted, err := EncryptContentForConversation("conv-1", "secret message")
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	msg := &MessageResponse{Content: encrypted}
	decryptMessageContent("conv-1", msg)
	if msg.Content != "secret message" {
		t.Errorf("expected decrypted message, got %q", msg.Content)
	}
}

func TestDecryptMessageContent_NoCiphertextLeak(t *testing.T) {
	t.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	ciphertext := "not-a-valid-ciphertext!"
	msg := &MessageResponse{Content: ciphertext}
	decryptMessageContent("conv-1", msg)
	if msg.Content == ciphertext {
		t.Error("ciphertext must never be returned to the client")
	}
	if msg.Content != crypto.DecryptionFailedPlaceholder {
		t.Errorf("expected placeholder %q, got %q", crypto.DecryptionFailedPlaceholder, msg.Content)
	}
}

func TestDecryptMessageContent_DeletedMessageUntouched(t *testing.T) {
	msg := &MessageResponse{Content: "raw-ciphertext", IsDeleted: true}
	decryptMessageContent("conv-1", msg)
	if msg.Content != "raw-ciphertext" {
		t.Errorf("deleted messages should keep empty content untouched, got %q", msg.Content)
	}
}

func TestDecryptMessageContent_EmptyContentUntouched(t *testing.T) {
	msg := &MessageResponse{Content: "", IsDeleted: false}
	decryptMessageContent("conv-1", msg)
	if msg.Content != "" {
		t.Errorf("empty content should stay empty, got %q", msg.Content)
	}
}
