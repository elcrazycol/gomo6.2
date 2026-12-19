package profiles

import (
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxPronounsLength is the hard cap on the normalized pronoun label in
// Unicode code points. Kept in sync with PRONOUNS_MAX_LENGTH in
// apps/web/src/components/profile/ProfilePronouns.tsx and the
// users_pronouns_length CHECK constraint in 180_user_pronouns.sql.
const MaxPronounsLength = 15

var (
	// ErrPronounsTooLong is returned when the normalized label exceeds
	// MaxPronounsLength code points.
	ErrPronounsTooLong = errors.New("pronouns must be at most 15 characters")
	// ErrPronounsFormat is returned when the label is not 2–3 non-empty
	// slash-separated parts made of letters, spaces, hyphens or apostrophes.
	ErrPronounsFormat = errors.New("pronouns must be 2-3 slash-separated parts")
)

// NormalizePronouns canonicalizes a user-supplied pronoun label («он / его» →
// «он/его»). An empty result clears the value (stored as SQL NULL). Non-empty
// labels must contain 1 or 2 slashes separating 2 or 3 non-empty parts, use
// only letters/marks/spaces/hyphens/apostrophes and fit in MaxPronounsLength
// code points.
func NormalizePronouns(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}

	parts := strings.Split(raw, "/")
	if len(parts) < 2 || len(parts) > 3 {
		return "", ErrPronounsFormat
	}

	normalizedParts := make([]string, 0, len(parts))
	for _, part := range parts {
		var b strings.Builder
		prevSpace := true
		invalid := false
		for _, r := range part {
			if unicode.IsSpace(r) {
				if !prevSpace {
					b.WriteByte(' ')
					prevSpace = true
				}
				continue
			}
			if unicode.IsControl(r) {
				continue
			}
			if !(unicode.IsLetter(r) || unicode.IsMark(r) || r == '-' || r == '\'' || r == '’') {
				invalid = true
				break
			}
			b.WriteRune(r)
			prevSpace = false
		}
		if invalid {
			return "", ErrPronounsFormat
		}
		trimmed := strings.TrimSpace(b.String())
		if trimmed == "" {
			return "", ErrPronounsFormat
		}
		normalizedParts = append(normalizedParts, trimmed)
	}

	out := strings.Join(normalizedParts, "/")
	if utf8.RuneCountInString(out) > MaxPronounsLength {
		return "", ErrPronounsTooLong
	}
	return out, nil
}
