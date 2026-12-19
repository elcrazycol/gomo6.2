package profiles

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizeFlair(t *testing.T) {
	tests := []struct {
		name    string
		in      string
		want    string
		wantErr error
	}{
		{name: "empty", in: "", want: ""},
		{name: "whitespace only clears", in: "   \n\t  \r\n ", want: ""},
		{name: "trims and collapses spaces", in: "  главный   шизоид   треда  ", want: "главный шизоид треда"},
		{name: "newlines become spaces", in: "первая строка\nвторая\r\nтретья\tчетвёртая", want: "первая строка вторая третья четвёртая"},
		{name: "strips control bytes", in: "при\x00вет\x07\x1f мир", want: "привет мир"},
		{name: "unicode and emoji preserved", in: "💀 шиз 99 lvl 🔥", want: "💀 шиз 99 lvl 🔥"},
		{name: "exact 100 cyrillic runes allowed", in: strings.Repeat("я", 100), want: strings.Repeat("я", 100)},
		{name: "exact 100 emoji code points allowed", in: strings.Repeat("🔥", 100), want: strings.Repeat("🔥", 100)},
		{name: "101 runes rejected", in: strings.Repeat("я", 101), wantErr: ErrFlairTooLong},
		{name: "101 emoji code points rejected", in: strings.Repeat("🔥", 101), wantErr: ErrFlairTooLong},
		{name: "surrounding spaces do not count toward limit", in: "   " + strings.Repeat("a", 100) + "\n", want: strings.Repeat("a", 100)},
		{name: "100 custom emoji tokens count as 100 chars", in: strings.Repeat("[e:11111111-1111-1111-1111-111111111111]", 100), want: strings.Repeat("[e:11111111-1111-1111-1111-111111111111]", 100)},
		{name: "token counts as one char next to text", in: strings.Repeat("я", 99) + "[e:11111111-1111-1111-1111-111111111111]", want: strings.Repeat("я", 99) + "[e:11111111-1111-1111-1111-111111111111]"},
		{name: "101 custom emoji tokens rejected", in: strings.Repeat("[e:11111111-1111-1111-1111-111111111111]", 101), wantErr: ErrFlairTooLong},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := NormalizeFlair(tc.in)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("NormalizeFlair(%q) err = %v, want %v", tc.in, err, tc.wantErr)
			}
			if tc.wantErr == nil && got != tc.want {
				t.Fatalf("NormalizeFlair(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}
