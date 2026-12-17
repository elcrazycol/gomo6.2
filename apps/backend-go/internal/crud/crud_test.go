package crud

import (
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestWallResultString(t *testing.T) {
	if got := WallResultString(nil); got != "" {
		t.Errorf("WallResultString(nil) = %q, want empty", got)
	}
	if got := WallResultString("x"); got != "x" {
		t.Errorf("WallResultString(\"x\") = %q, want \"x\"", got)
	}
	if got := WallResultString(42); got != "" {
		t.Errorf("WallResultString(42) = %q, want empty", got)
	}
}

func TestWallIDPtr(t *testing.T) {
	if WallIDPtr("") != nil {
		t.Error("WallIDPtr(\"\") should be nil")
	}
	if p := WallIDPtr("id-1"); p == nil || *p != "id-1" {
		t.Errorf("WallIDPtr(\"id-1\") = %v, want pointer to \"id-1\"", p)
	}
}

func TestScanRowToMap_DecodesJSONBAndBytes(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock.New: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	mock.ExpectQuery("SELECT").WillReturnRows(sqlmock.NewRows([]string{"id", "meta", "name"}).
		AddRow("row-1", []byte(`{"a":1}`), []byte("plain")))

	rows, err := db.Query("SELECT id, meta, name FROM t")
	if err != nil {
		t.Fatalf("Query: %v", err)
	}
	defer rows.Close()

	if !rows.Next() {
		t.Fatal("expected one row")
	}
	got, err := ScanRowToMap(rows)
	if err != nil {
		t.Fatalf("ScanRowToMap: %v", err)
	}

	if got["id"] != "row-1" {
		t.Errorf("id = %#v, want \"row-1\"", got["id"])
	}
	// JSONB arrives as a decoded JSON value, not raw bytes.
	meta, ok := got["meta"].(map[string]interface{})
	if !ok || meta["a"] != float64(1) {
		t.Errorf("meta = %#v, want decoded JSON object", got["meta"])
	}
	if got["name"] != "plain" {
		t.Errorf("name = %#v, want \"plain\"", got["name"])
	}
}

func TestValidateCustomEmojiAsset(t *testing.T) {
	// Missing image_url is fine (no asset in this write).
	if err := ValidateCustomEmojiAsset(map[string]interface{}{}, "u1"); err != nil {
		t.Errorf("missing image_url should be allowed, got %v", err)
	}
	// Own storage path is allowed.
	if err := ValidateCustomEmojiAsset(map[string]interface{}{"image_url": "u1/emoji.png"}, "u1"); err != nil {
		t.Errorf("own storage URL should be allowed, got %v", err)
	}
	rejects := []struct {
		name   string
		data   map[string]interface{}
		userID string
	}{
		{"absolute URL", map[string]interface{}{"image_url": "https://evil.example/x.png"}, "u1"},
		{"foreign storage", map[string]interface{}{"image_url": "u2/emoji.png"}, "u1"},
		{"anonymous caller", map[string]interface{}{"image_url": "u1/emoji.png"}, ""},
	}
	for _, tc := range rejects {
		if err := ValidateCustomEmojiAsset(tc.data, tc.userID); err == nil {
			t.Errorf("%s: ValidateCustomEmojiAsset(%#v, %q) should reject", tc.name, tc.data, tc.userID)
		}
	}
}

func TestValidateCustomEmojiTriggers(t *testing.T) {
	valid := map[string]interface{}{"unicode_triggers": []byte(`["😀","🔥"]`)}
	if err := ValidateCustomEmojiTriggers(valid); err != nil {
		t.Errorf("valid triggers rejected: %v", err)
	}
	// Triggers are optional now: missing or empty is valid and canonicalizes to
	// an empty JSON array.
	missing := map[string]interface{}{}
	if err := ValidateCustomEmojiTriggers(missing); err != nil {
		t.Errorf("missing triggers should be allowed, got %v", err)
	}
	if _, mutated := missing["unicode_triggers"]; mutated {
		t.Errorf("missing triggers should not be injected")
	}
	empty := map[string]interface{}{"unicode_triggers": []byte(`[]`)}
	if err := ValidateCustomEmojiTriggers(empty); err != nil {
		t.Errorf("empty triggers should be allowed, got %v", err)
	}
	if string(empty["unicode_triggers"].([]byte)) != `[]` {
		t.Errorf("empty triggers should canonicalize to [], got %s", empty["unicode_triggers"])
	}
	// Duplicates are collapsed on write.
	dup := map[string]interface{}{"unicode_triggers": []byte(`["😀","😀","🔥"]`)}
	if err := ValidateCustomEmojiTriggers(dup); err != nil {
		t.Errorf("duplicate triggers rejected: %v", err)
	}
	if got := string(dup["unicode_triggers"].([]byte)); got != `["😀","🔥"]` {
		t.Errorf("duplicate triggers not canonicalized: %s", got)
	}
	for name, bad := range map[string]map[string]interface{}{
		"too many":     {"unicode_triggers": []byte(`["😀","🔥","❤️","⭐"]`)},
		"non-emoji":    {"unicode_triggers": []byte(`["abc"]`)},
		"not an array": {"unicode_triggers": []byte(`"😀"`)},
		"null":         {"unicode_triggers": []byte(`null`)},
	} {
		if err := ValidateCustomEmojiTriggers(bad); err == nil {
			t.Errorf("%s: should reject %#v", name, bad)
		}
	}
}

func TestEscapeLikePattern(t *testing.T) {
	cases := []struct{ in, want string }{
		// The '_' inside the timestamp segment of a storage key is a LIKE
		// single-char wildcard and must be escaped to match literally.
		{"u1/1786303495874_1exs5dwr0qc.jpeg", `u1/1786303495874\_1exs5dwr0qc.jpeg`},
		{"100%", `100\%`},
		{`a\b`, `a\\b`},
		{`a_b%c`, `a\_b\%c`},
	}
	for _, tc := range cases {
		if got := EscapeLikePattern(tc.in); got != tc.want {
			t.Errorf("EscapeLikePattern(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
