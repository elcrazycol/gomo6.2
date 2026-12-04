// Package iphash derives a keyed, non-reversible identifier for a client IP.
//
// Rate limiters and a few abuse counters need a stable per-client bucket, but
// storing the raw address in Redis (or anywhere else) is unnecessary PII. The
// bucket key is HMAC-SHA256(secret, ip): the value is stable for the lifetime
// of the deployment and identical across instances, yet it cannot be turned
// back into an address without the secret.
//
// The secret is IP_HASH_SECRET, falling back to JWT_SECRET / ENCRYPTION_KEY so
// existing deployments keep working without a new mandatory variable. A random
// per-process key is the last resort (privacy-preserving, but rate limits are
// then per-instance).
package iphash

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"strings"
	"sync"
)

var (
	keyOnce sync.Once
	key     []byte
)

func secret() []byte {
	keyOnce.Do(func() {
		for _, name := range []string{"IP_HASH_SECRET", "JWT_SECRET", "ENCRYPTION_KEY"} {
			if v := strings.TrimSpace(os.Getenv(name)); v != "" {
				sum := sha256.Sum256([]byte("gomo6:ip-hash:" + v))
				key = sum[:]
				return
			}
		}
		key = make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			// crypto/rand failing is catastrophic for the auth stack too, so
			// there is no meaningful recovery here; a zero key still never
			// leaks the raw address.
			key = make([]byte, 32)
		}
	})
	return key
}

// Hash returns a stable hex digest for ip, or "" for an empty address.
func Hash(ip string) string {
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return ""
	}
	mac := hmac.New(sha256.New, secret())
	_, _ = mac.Write([]byte(ip))
	return hex.EncodeToString(mac.Sum(nil))
}
