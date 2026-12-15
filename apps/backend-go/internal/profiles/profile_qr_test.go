package profiles

import "testing"

func TestSanitizeProfileQRColor(t *testing.T) {
	// Every colour the picker offers must survive untouched, otherwise an
	// owner's choice would silently snap back to white.
	valid := []string{
		"#ffffff", "#f4f4f5", "#ffe4e6", "#ffedd5", "#fef9c3",
		"#dcfce7", "#ccfbf1", "#dbeafe", "#ede9fe", "#fce7f3",
	}
	for _, color := range valid {
		if got := SanitizeProfileQRColor(color); got != color {
			t.Errorf("SanitizeProfileQRColor(%q) = %q, want it preserved", color, got)
		}
	}

	if got := SanitizeProfileQRColor("#DBEAFE"); got != "#dbeafe" {
		t.Errorf("uppercase hex must normalize to lowercase, got %q", got)
	}
	if got := SanitizeProfileQRColor("  #dbeafe  "); got != "#dbeafe" {
		t.Errorf("surrounding whitespace must be trimmed, got %q", got)
	}

	// Anything that cannot be a scannable card falls back to the default.
	for _, bad := range []string{
		"", "white", "#fff", "#12345g", "rgb(255,255,255)",
		"#000000", "#111827", "#7c3aed", // dark cards leave the code unreadable
		"#dbeafe; background: url(https://evil.example)",
	} {
		if got := SanitizeProfileQRColor(bad); got != DefaultProfileQRColor {
			t.Errorf("SanitizeProfileQRColor(%q) = %q, want the default", bad, got)
		}
	}
}

func TestSanitizeProfileQREmojiID(t *testing.T) {
	const id = "8e83cafc-1863-4c9a-bbd3-756c5c768bc9"

	if got := SanitizeProfileQREmojiID(id); got != id {
		t.Errorf("valid uuid = %q, want %q", got, id)
	}
	if got := SanitizeProfileQREmojiID("  " + id + " "); got != id {
		t.Errorf("whitespace-padded uuid = %q, want %q", got, id)
	}
	if got := SanitizeProfileQREmojiID([]byte(id)); got != id {
		t.Errorf("byte uuid = %q, want %q", got, id)
	}
	// Uppercase uuid is canonicalized, so two writers produce one value.
	if got := SanitizeProfileQREmojiID("8E83CAFC-1863-4C9A-BBD3-756C5C768BC9"); got != id {
		t.Errorf("uppercase uuid = %q, want %q", got, id)
	}

	for _, bad := range []interface{}{nil, "", "not-a-uuid", 42, []byte("nope")} {
		if got := SanitizeProfileQREmojiID(bad); got != "" {
			t.Errorf("SanitizeProfileQREmojiID(%v) = %q, want empty", bad, got)
		}
	}
}

func TestSanitizeProfileCustomizationRow_QRSkin(t *testing.T) {
	row := map[string]interface{}{
		"qr_color":    "#000000",
		"qr_emoji_id": "not-a-uuid",
	}
	SanitizeProfileCustomizationRow(row)
	if row["qr_color"] != DefaultProfileQRColor {
		t.Errorf("dark stored colour must read back as the default, got %v", row["qr_color"])
	}
	if row["qr_emoji_id"] != nil {
		t.Errorf("malformed stored emoji id must read back as nil, got %v", row["qr_emoji_id"])
	}

	// A valid row is left alone.
	row = map[string]interface{}{
		"qr_color":    "#dbeafe",
		"qr_emoji_id": "8e83cafc-1863-4c9a-bbd3-756c5c768bc9",
	}
	SanitizeProfileCustomizationRow(row)
	if row["qr_color"] != "#dbeafe" {
		t.Errorf("valid colour = %v, want untouched", row["qr_color"])
	}
	if row["qr_emoji_id"] != "8e83cafc-1863-4c9a-bbd3-756c5c768bc9" {
		t.Errorf("valid emoji id = %v, want untouched", row["qr_emoji_id"])
	}
}
