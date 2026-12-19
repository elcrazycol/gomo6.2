package profiles

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizePronouns(t *testing.T) {
	tests := []struct {
		name    string
		in      string
		want    string
		wantErr error
	}{
		{name: "empty clears", in: "   ", want: ""},
		{name: "two parts", in: "он/его", want: "он/его"},
		{name: "three parts", in: "она/её/ей", want: "она/её/ей"},
		{name: "spaces around slash", in: "  он /  его  ", want: "он/его"},
		{name: "internal whitespace collapsed", in: "any / all", want: "any/all"},
		{name: "hyphen and apostrophe", in: "she/her's", want: "she/her's"},
		{name: "missing slash", in: "он", wantErr: ErrPronounsFormat},
		{name: "too many slashes", in: "он/его/ему/им", wantErr: ErrPronounsFormat},
		{name: "empty part", in: "он/", wantErr: ErrPronounsFormat},
		{name: "empty middle part", in: "он//его", wantErr: ErrPronounsFormat},
		{name: "disallowed characters", in: "он/<его>", wantErr: ErrPronounsFormat},
		{name: "15 runes", in: "abcdefghij/klmn", want: "abcdefghij/klmn"},
		{name: "16 runes rejected as too long", in: "abcdefghij/klmno", wantErr: ErrPronounsTooLong},
		{name: "cyrillic over limit", in: "она/" + strings.Repeat("ё", 12), wantErr: ErrPronounsTooLong},
		{name: "emoji rejected", in: "он/😀", wantErr: ErrPronounsFormat},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := NormalizePronouns(tc.in)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("NormalizePronouns(%q) err = %v, want %v", tc.in, err, tc.wantErr)
			}
			if got != tc.want {
				t.Fatalf("NormalizePronouns(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}
