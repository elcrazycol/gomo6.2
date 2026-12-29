package content

import (
	"strings"
	"testing"
)

func TestSanitize(t *testing.T) {
	if got, err := Sanitize("  привет  "); err != nil || got != "привет" {
		t.Fatalf("Sanitize trimmed = %q, %v", got, err)
	}
	if _, err := Sanitize("   "); err == nil {
		t.Fatal("blank content must be rejected")
	}
	if _, err := Sanitize("<script>alert(1)</script>"); err == nil {
		t.Fatal("HTML must be rejected")
	}
	if _, err := Sanitize(strings.Repeat("я", MaxMessageRunes+1)); err == nil {
		t.Fatal("oversized content must be rejected")
	}
}

func TestValidateAudioMeta(t *testing.T) {
	if err := ValidateAudioMeta(`{"duration":3.2,"waveform":[1,50,100],"voice":true}`); err != nil {
		t.Fatalf("valid meta rejected: %v", err)
	}
	for _, bad := range []string{`not-json`, `{"duration":601}`, `{"duration":1,"waveform":[101]}`, `{"duration":1,"waveform":[1,2,3,4]}` + strings.Repeat(" ", MaxAudioMetaLen)} {
		if err := ValidateAudioMeta(bad); err == nil {
			t.Fatalf("expected error for %q", bad[:min(len(bad), 32)])
		}
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
