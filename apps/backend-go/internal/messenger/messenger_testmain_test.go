package messenger

import (
	"os"
	"testing"

	"github.com/gomo6/backend/internal/crypto"
)

// TestMain gives the messenger test binary a valid master key unless the
// caller already provided one. Production requires the key (crypto.Init exits
// without it); tests must exercise the same encrypted path instead of the old
// accidental zero-key HKDF derivation.
func TestMain(m *testing.M) {
	if os.Getenv("MESSENGER_ENCRYPTION_KEY") == "" && os.Getenv("ENCRYPTION_KEY") == "" && os.Getenv("MESSENGER_ENCRYPTION_KEYS") == "" {
		os.Setenv("MESSENGER_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef")
	}
	// Most handler tests exercise the E2E contract (key directory, mode switch)
	// explicitly; the production default stays disabled. Tests that assert the
	// disabled default clear this variable with t.Setenv.
	if os.Getenv("MESSENGER_E2E_EXPERIMENTAL") == "" {
		os.Setenv("MESSENGER_E2E_EXPERIMENTAL", "1")
	}
	crypto.Init()
	os.Exit(m.Run())
}
