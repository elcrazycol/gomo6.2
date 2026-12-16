package profiles

import (
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxFlairLength is the hard cap on profile flair length in Unicode code points.
// Kept in sync with FLAIR_MAX_LENGTH in apps/web/src/components/profile/ProfileFlair.tsx
// and the users_flair_length CHECK constraint in 167_user_flair.sql.
const MaxFlairLength = 100

// ErrFlairTooLong is returned by NormalizeFlair when the normalized flair
// exceeds MaxFlairLength Unicode code points.
var ErrFlairTooLong = errors.New("flair must be at most 100 characters")

// NormalizeFlair cleans a user-supplied profile flair into a safe single-line
// plain string:
//   - ASCII/Unicode control characters (including \r, \n, \t) are replaced with spaces
//     or stripped (zero-width format controls are preserved only if printable, C0/C1 removed);
//   - consecutive whitespace runs collapse into a single ASCII space;
//   - leading and trailing whitespace is trimmed;
//   - length is measured in Unicode code points (runes), never bytes.
//
// An empty result means "clear the flair" (stored as SQL NULL).
func NormalizeFlair(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}

	var b strings.Builder
	b.Grow(len(raw))
	prevSpace := true // trims leading spaces in one pass

	for _, r := range raw {
		if r == '\r' || r == '\n' || r == '\t' || unicode.IsSpace(r) {
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}

	out := strings.TrimSpace(b.String())
	if utf8.RuneCountInString(out) > MaxFlairLength {
		return "", ErrFlairTooLong
	}
	return out, nil
}
