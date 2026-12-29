package messenger

import "github.com/gomo6/backend/internal/crypto"

// AES-256-GCM helpers for messenger content. Message bodies are encrypted
// server-side with the per-conversation message key (v3 envelope, keyed by
// purpose), previews use an independent preview key, and legacy attachment
// helpers remain for old data. The server holds the keys and can decrypt.

// EncryptContentForConversation encrypts a message body with the v3
// per-conversation message key (bound to conversation via AAD + key derivation).
func EncryptContentForConversation(conversationID, plaintext string) (string, error) {
	return crypto.EncryptForConversation(conversationID, plaintext)
}

// EncryptPreviewForConversation encrypts a chat-list preview with the
// independent preview purpose key.
func EncryptPreviewForConversation(conversationID, plaintext string) (string, error) {
	return crypto.EncryptPreview(conversationID, plaintext)
}

func decryptContent(encoded string) (string, error) {
	return crypto.DecryptMaster(encoded)
}

func decryptContentForConversation(conversationID, encoded string) (string, error) {
	return crypto.DecryptForConversation(conversationID, encoded)
}

func decryptPreviewForConversation(conversationID, encoded string) (string, error) {
	return crypto.DecryptPreview(conversationID, encoded)
}

// decryptAndVerifyContent returns plaintext for an encrypted message body,
// handling v3 envelopes plus legacy HKDF/HMAC/master ciphertexts.
func decryptAndVerifyContent(conversationID, encoded string) (string, error) {
	return crypto.DecryptMessageContent(conversationID, "", encoded)
}
