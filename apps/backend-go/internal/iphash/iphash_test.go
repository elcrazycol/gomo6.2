package iphash

import "testing"

func TestHashIsStableAndNotRaw(t *testing.T) {
	a := Hash("203.0.113.7")
	b := Hash("203.0.113.7")
	if a != b {
		t.Fatalf("hash must be stable: %q != %q", a, b)
	}
	if a == "203.0.113.7" {
		t.Fatal("hash leaked the raw address")
	}
	if len(a) != 64 {
		t.Fatalf("expected 64 hex chars, got %d", len(a))
	}
	if Hash("203.0.113.8") == a {
		t.Fatal("different addresses must produce different hashes")
	}
	if Hash("") != "" {
		t.Fatal("empty ip must produce an empty key")
	}
}
