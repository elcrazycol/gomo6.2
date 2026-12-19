package profiles

import (
	"errors"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxFlairLength is the hard cap on profile flair length in visible Unicode
// code points. Custom emoji tokens (`[e:<uuid>]`) count as ONE character.
// Kept in sync with FLAIR_MAX_LENGTH in apps/web/src/components/profile/ProfileFlair.tsx
// and the users_flair_length CHECK constraint in 181_flair_custom_emoji_length.sql.
const MaxFlairLength = 100

// MaxFlairRawLength caps the stored representation: 100 tokens × the longest
// accepted `[e:<uuid>]` token (39 chars) plus plain text. Matches the DB CHECK.
const MaxFlairRawLength = 4000

var flairEmojiTokenRe = regexp.MustCompile(`\[e:[^\]]+\]`)

// flairVisibleLength counts visible characters, with each custom emoji token
// (`[e:…]`) counting as a single character.
func flairVisibleLength(s string) int {
	count := 0
	last := 0
	for _, loc := range flairEmojiTokenRe.FindAllStringIndex(s, -1) {
		count += utf8.RuneCountInString(s[last:loc[0]]) + 1
		last = loc[1]
	}
	return count + utf8.RuneCountInString(s[last:])
}

// ErrFlairTooLong is returned by NormalizeFlair when the normalized flair
// exceeds MaxFlairLength visible characters (or the raw storage cap).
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
	if flairVisibleLength(out) > MaxFlairLength || utf8.RuneCountInString(out) > MaxFlairRawLength {
		return "", ErrFlairTooLong
	}
	return out, nil
}
