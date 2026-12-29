package crypto

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"

	"golang.org/x/crypto/hkdf"
)

// v3 attachment object format:
//
//	magic(8) || key_id_len(1) || key_id || nonce(12) || ciphertext || tag(16)
//
// Per-object key = HKDF(master, salt="gomo6-attachment-hkdf-v3",
// info=bucket || 0x00 || object_key), AAD binds key id + bucket + object key.
// The object key is known to the server when serving the object, so an object
// cannot be moved to another key/bucket without failing authentication.
var attachmentMagic = []byte{'G', '6', 'E', 'N', 'C', 3, 0, 1}

// ErrAttachmentNotEncrypted is returned when an object has neither a valid v3
// header nor a legacy authenticated-master-key ciphertext. Callers must never
// serve such bytes.
var ErrAttachmentNotEncrypted = errors.New("attachment object is not encrypted or damaged")

func attachmentKey(master []byte, bucket, objectKey string) []byte {
	salt := []byte("gomo6-attachment-hkdf-v3")
	info := []byte(bucket + "\x00" + objectKey)
	r := hkdf.New(sha256.New, master, salt, info)
	out := make([]byte, 32)
	if _, err := io.ReadFull(r, out); err != nil {
		panic("crypto: HKDF failed: " + err.Error())
	}
	return out
}

func attachmentAAD(keyID, bucket, objectKey string) []byte {
	return []byte("gomo6:attachment:v3:" + keyID + ":" + bucket + ":" + objectKey)
}

// EncryptAttachment encrypts an object for the private uploads bucket.
func EncryptAttachment(bucket, objectKey string, data []byte) ([]byte, error) {
	keyID, master, err := activeKey()
	if err != nil {
		return nil, err
	}
	if !validKeyID(keyID) || len(keyID) > 255 {
		return nil, fmt.Errorf("invalid key id")
	}
	key := attachmentKey(master, bucket, objectKey)
	sealed, err := sealGCM(key, data, attachmentAAD(keyID, bucket, objectKey))
	if err != nil {
		return nil, err
	}
	out := make([]byte, 0, len(attachmentMagic)+1+len(keyID)+len(sealed))
	out = append(out, attachmentMagic...)
	out = append(out, byte(len(keyID)))
	out = append(out, keyID...)
	out = append(out, sealed...)
	return out, nil
}

// DecryptAttachment decrypts a v3 attachment or a legacy master-key object.
// Plaintext/unknown objects are rejected: a decrypt failure must never fall
// back to serving raw bytes.
func DecryptAttachment(bucket, objectKey string, data []byte) ([]byte, error) {
	if len(data) == 0 {
		return nil, ErrAttachmentNotEncrypted
	}
	if bytes.HasPrefix(data, attachmentMagic) {
		rest := data[len(attachmentMagic):]
		if len(rest) < 1 {
			return nil, ErrAttachmentNotEncrypted
		}
		idLen := int(rest[0])
		rest = rest[1:]
		if idLen == 0 || idLen > len(rest) {
			return nil, ErrAttachmentNotEncrypted
		}
		keyID := string(rest[:idLen])
		blob := rest[idLen:]
		if !validKeyID(keyID) {
			return nil, ErrAttachmentNotEncrypted
		}
		master, ok := keyByID(keyID)
		if !ok {
			return nil, fmt.Errorf("unknown attachment key id")
		}
		key := attachmentKey(master, bucket, objectKey)
		plain, err := openGCM(key, blob, attachmentAAD(keyID, bucket, objectKey))
		if err != nil {
			return nil, ErrAttachmentNotEncrypted
		}
		return plain, nil
	}

	// Legacy (pre-v3) objects: raw nonce||ciphertext sealed with a master key.
	// Try every key in the ring (rotation compatibility). If none authenticates
	// the blob we refuse to serve it instead of leaking unverified bytes.
	Init()
	mu.Lock()
	keys := keyCandidatesLocked()
	mu.Unlock()
	for _, master := range keys {
		if plain, err := openGCM(master, data, nil); err == nil {
			return plain, nil
		}
	}
	return nil, ErrAttachmentNotEncrypted
}

// AttachmentKeyID returns the key id of a v3 attachment object, or "" for a
// legacy/unknown format.
func AttachmentKeyID(data []byte) string {
	if !bytes.HasPrefix(data, attachmentMagic) {
		return ""
	}
	rest := data[len(attachmentMagic):]
	if len(rest) < 1 {
		return ""
	}
	idLen := int(rest[0])
	rest = rest[1:]
	if idLen == 0 || idLen > len(rest) {
		return ""
	}
	id := string(rest[:idLen])
	if !validKeyID(id) {
		return ""
	}
	return id
}
