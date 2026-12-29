// Package e2e owns the frozen 1:1 client-side E2E wire contract. It is
// intentionally isolated so the experimental protocol can evolve (or be
// replaced by a complete ratchet) without touching the server-trusted paths.
// Production access stays behind MESSENGER_E2E_EXPERIMENTAL (default false).
package e2e

import (
	"os"
	"strings"
)

const (
	// ContentMarker prefixes every stored message in an E2E conversation.
	ContentMarker = "e2e1:"
	// EnvelopeVersion is the current e2e1 envelope version.
	EnvelopeVersion = 1
	// AlgP256AESGCM is the only accepted algorithm today.
	AlgP256AESGCM = "p256-aesgcm"
	// MaxContentLen caps an E2E ciphertext payload.
	MaxContentLen = 24000
)

// ErrInvalidPayload is returned for malformed envelopes.
var ErrInvalidPayload = errMsg("Invalid E2E payload")

// ErrPayloadTooLarge is returned for oversized envelopes.
var ErrPayloadTooLarge = errMsg("E2E payload too large")

type errMsg string

func (e errMsg) Error() string { return string(e) }

// ParseEnvelope splits an `e2e1:<alg>:<b64>` payload into algorithm and body.
func ParseEnvelope(content string) (alg, body string, ok bool) {
	if !strings.HasPrefix(content, ContentMarker) {
		return "", "", false
	}
	rest := strings.TrimPrefix(content, ContentMarker)
	alg, body, found := strings.Cut(rest, ":")
	if !found || alg == "" || body == "" {
		return "", "", false
	}
	if alg != AlgP256AESGCM {
		return "", "", false
	}
	return alg, body, true
}

// ValidatePayload checks the shape and size of an opaque E2E blob.
func ValidatePayload(content string) error {
	alg, body, ok := ParseEnvelope(content)
	if !ok || alg == "" || body == "" {
		return ErrInvalidPayload
	}
	if len(content) > MaxContentLen {
		return ErrPayloadTooLarge
	}
	return nil
}

// ExperimentalEnabled reports whether the 1:1 E2E endpoints may be used.
// Default: disabled. Enable only with MESSENGER_E2E_EXPERIMENTAL=1 for a
// non-production experiment.
func ExperimentalEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("MESSENGER_E2E_EXPERIMENTAL"))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}
