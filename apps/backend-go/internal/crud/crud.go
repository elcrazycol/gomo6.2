// Package crud holds the pure machinery of the generic CRUD surface
// (UniversalHandler in internal/api/handlers): row decoding, result-map
// helpers and emoji write validation. These functions have no dependency on
// the handlers package, so they can live here and be shared by the crudengine
// subsystem as it is gradually extracted from the api/handlers god package
// (F1). Nothing in this package may import internal/api/handlers — keep it a
// leaf.
package crud

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

// DecodeColumnValue converts a database column value to a JSON-safe
// representation. JSONB columns come as []byte from the driver — they are
// parsed into proper JSON objects/arrays. Other []byte values (UUIDs, text)
// are returned as strings. Contract note: this keeps the object/array-only,
// []byte-only contract used by the generic row scan; the wall read path uses
// DecodeJSONB, which additionally accepts string cells and scalar JSON.
func DecodeColumnValue(val interface{}) interface{} {
	b, ok := val.([]byte)
	if !ok {
		return val
	}
	// Only try JSON parsing for values that look like JSON objects or arrays.
	s := strings.TrimSpace(string(b))
	if len(s) > 0 && (s[0] == '{' || s[0] == '[') {
		var jsonVal interface{}
		if err := json.Unmarshal(b, &jsonVal); err == nil {
			return jsonVal
		}
	}
	return string(b)
}

// ScanRowToMap scans a single row of rows into a map keyed by column name,
// running every value through DecodeColumnValue so JSONB columns arrive as
// JSON values and byte columns as strings.
func ScanRowToMap(rows *sql.Rows) (map[string]interface{}, error) {
	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	values := make([]interface{}, len(columns))
	valuePtrs := make([]interface{}, len(columns))
	for i := range columns {
		valuePtrs[i] = &values[i]
	}
	if err := rows.Scan(valuePtrs...); err != nil {
		return nil, err
	}
	result := make(map[string]interface{})
	for i, col := range columns {
		val := values[i]
		if b, ok := val.([]byte); ok {
			result[col] = DecodeColumnValue(b)
		} else {
			result[col] = val
		}
	}
	return result, nil
}

// WallResultString returns the string value of a generic result-map cell, or "".
func WallResultString(v interface{}) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

// WallIDPtr returns nil for an empty string, else a pointer to it.
func WallIDPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// ValidateCustomEmojiAsset rejects image_url values that do not reference the
// authenticated user's own emoji storage (security: a forged URL could point
// at arbitrary buckets/keys or a traversal path).
func ValidateCustomEmojiAsset(data map[string]interface{}, userID string) error {
	value, ok := data["image_url"]
	if !ok {
		return nil
	}
	if err := ValidateOwnedStorageImage(value, userID); err != nil {
		return fmt.Errorf("image_url %w", err)
	}
	return nil
}

// ValidateOwnedStorageImage checks a nullable storage key field (emoji image,
// pack icon): empty/nil clears the field, otherwise the string must live under
// the user's own namespace and point at a supported image extension.
func ValidateOwnedStorageImage(value interface{}, userID string) error {
	if value == nil {
		return nil
	}
	imageURL, ok := value.(string)
	if !ok {
		return fmt.Errorf("must reference an image in the authenticated user's emoji storage")
	}
	if imageURL == "" {
		return nil
	}
	if userID == "" || strings.Contains(imageURL, "://") ||
		strings.Contains(imageURL, "..") || !strings.HasPrefix(imageURL, userID+"/") {
		return fmt.Errorf("must reference the authenticated user's emoji storage")
	}
	switch strings.ToLower(filepath.Ext(imageURL)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		return nil
	default:
		return fmt.Errorf("must reference an image in the authenticated user's emoji storage")
	}
}

// ValidateCustomEmojiTriggers validates and canonicalizes unicode_triggers:
// an optional JSON array of 0-3 unique emoji-only strings, each at most 16
// runes. Triggers are a discovery bonus (typing a Unicode emoji can suggest
// the custom variant); an empty list is valid so a pack can be filled in
// bulk without forcing a trigger for every image.
func ValidateCustomEmojiTriggers(data map[string]interface{}) error {
	raw, ok := data["unicode_triggers"]
	if !ok {
		return nil
	}
	if raw == nil {
		// Explicit JSON null clears the triggers on update and must not reach the
		// NOT NULL JSONB column as NULL on insert.
		data["unicode_triggers"] = []byte("[]")
		return nil
	}
	var encoded []byte
	switch value := raw.(type) {
	case []byte:
		encoded = value
	case string:
		encoded = []byte(value)
	default:
		// The generic engine normalizes arrays to []byte first; tolerate direct
		// callers passing a Go slice as well.
		b, err := json.Marshal(value)
		if err != nil {
			return fmt.Errorf("unicode_triggers must be an array")
		}
		encoded = b
	}
	// Reject non-arrays explicitly (a JSON string/object/null must not decode
	// into an empty slice by accident).
	trimmed := strings.TrimSpace(string(encoded))
	if trimmed == "null" || !strings.HasPrefix(trimmed, "[") {
		return fmt.Errorf("unicode_triggers must be an array")
	}
	var rawTriggers []string
	if err := json.Unmarshal(encoded, &rawTriggers); err != nil {
		return fmt.Errorf("unicode_triggers must be an array of strings")
	}
	if len(rawTriggers) > 3 {
		return fmt.Errorf("unicode_triggers must contain at most 3 emoji")
	}
	canonical := make([]string, 0, len(rawTriggers))
	seen := make(map[string]bool, len(rawTriggers))
	for _, rawTrigger := range rawTriggers {
		trigger := strings.TrimSpace(rawTrigger)
		if !utf8.ValidString(trigger) || trigger == "" || len([]rune(trigger)) > 16 {
			return fmt.Errorf("invalid unicode emoji trigger")
		}
		containsEmoji := false
		for _, r := range trigger {
			if unicode.In(r, unicode.So) || r == '\u200d' || r == '\ufe0f' || r == '\u20e3' {
				containsEmoji = true
				break
			}
		}
		if !containsEmoji {
			return fmt.Errorf("unicode_triggers must contain emoji characters")
		}
		if seen[trigger] {
			continue
		}
		seen[trigger] = true
		canonical = append(canonical, trigger)
	}
	normalized, err := json.Marshal(canonical)
	if err != nil {
		return fmt.Errorf("unicode_triggers must be an array")
	}
	data["unicode_triggers"] = normalized
	return nil
}
