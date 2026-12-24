package bots

import (
	"context"
	"testing"
)

func TestFetchMediaURLRejectsUnsafeURLs(t *testing.T) {
	for _, raw := range []string{
		"",
		"file:///etc/passwd",
		"http://127.0.0.1/x.png",
		"http://169.254.169.254/latest/meta-data/",
		"javascript:alert(1)",
	} {
		if _, _, _, err := FetchMediaURL(context.Background(), raw); err == nil {
			t.Fatalf("expected rejection for %q", raw)
		}
	}
}
