// Package content owns messenger content validation: plaintext normalization,
// HTML rejection, length caps and audio metadata validation. Pure functions,
// no HTTP/SQL dependencies.
package content

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

var htmlTagRegex = regexp.MustCompile(`(?i)</?[a-z][a-z0-9]*(?:\s[^>]*)?>`)

// MaxMessageRunes is the plaintext cap for server-encrypted chats.
const MaxMessageRunes = 4000

// MaxAudioMetaLen caps stored audio metadata JSON.
const MaxAudioMetaLen = 4096

// HasHTML reports whether s contains an HTML-looking tag.
func HasHTML(s string) bool {
	return htmlTagRegex.MatchString(s)
}

// Sanitize validates and normalizes plaintext message content.
func Sanitize(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", fmt.Errorf("content cannot be empty")
	}
	if len([]rune(s)) > MaxMessageRunes {
		return "", fmt.Errorf("content exceeds 4000 characters")
	}
	if HasHTML(s) {
		return "", fmt.Errorf("HTML content is not allowed")
	}
	return s, nil
}

// ValidateAudioMeta checks the metadata a voice note carries: the duration and
// the peaks the UI draws with.
func ValidateAudioMeta(meta string) error {
	if len(meta) > MaxAudioMetaLen {
		return fmt.Errorf("audio metadata is too large")
	}
	var parsed struct {
		Duration float64 `json:"duration"`
		Waveform []int   `json:"waveform"`
		Voice    bool    `json:"voice"`
	}
	if err := json.Unmarshal([]byte(meta), &parsed); err != nil {
		return fmt.Errorf("invalid audio metadata")
	}
	if parsed.Duration < 0 || parsed.Duration > 600 {
		return fmt.Errorf("invalid audio duration")
	}
	if len(parsed.Waveform) > 128 {
		return fmt.Errorf("invalid audio waveform")
	}
	for _, peak := range parsed.Waveform {
		if peak < 0 || peak > 100 {
			return fmt.Errorf("invalid audio waveform")
		}
	}
	return nil
}
