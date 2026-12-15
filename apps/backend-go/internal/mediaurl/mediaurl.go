// Package mediaurl validates user-supplied media references.
//
// The app stores media as a storage key (or, for legacy rows, as a relative
// /storage/v1/object/… path). An absolute http(s) URL in one of those fields is
// a privacy hazard: the browser would load it directly, handing the remote
// server every viewer's IP, User-Agent and the moment they saw the post. New
// writes are therefore restricted to our own storage; legacy external values
// are still handled on the read path by the media proxy.
package mediaurl

import (
	"errors"
	"regexp"
	"strings"
)

// safeKeyRE matches the keys produced by the storage API: <user-id>/<file>,
// avatars/<md5>.<ext>, etc. It deliberately allows only characters that cannot
// smuggle a scheme, a host or a path traversal.
var safeKeyRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.\-/]*$`)

// ErrExternalMedia is returned for a URL that would make the viewer's browser
// contact a third-party server.
var ErrExternalMedia = errors.New("media must be uploaded to gomo6 storage")

// IsAllowed reports whether s is a safe stored-media reference (or empty).
func IsAllowed(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return true
	}
	if strings.ContainsAny(s, " \t\n\r\f\"'<>`\\") {
		return false
	}
	low := strings.ToLower(s)
	if strings.Contains(low, "://") ||
		strings.HasPrefix(s, "//") ||
		strings.HasPrefix(low, "data:") ||
		strings.HasPrefix(low, "blob:") ||
		strings.HasPrefix(low, "javascript:") {
		return false
	}
	if strings.Contains(s, "..") {
		return false
	}
	// Relative API paths produced by the frontend for private buckets.
	if strings.HasPrefix(s, "/storage/v1/object/") || strings.HasPrefix(s, "/og/") {
		return true
	}
	return safeKeyRE.MatchString(s)
}

// ValidateStrings rejects the first disallowed value in values.
func ValidateStrings(values ...string) error {
	for _, v := range values {
		if !IsAllowed(v) {
			return ErrExternalMedia
		}
	}
	return nil
}

// ValidateAttachments walks the JSONB attachment pool and rejects an external
// url/poster/src. The pool is []interface{} of map[string]interface{} (the shape
// models.JSONB scans into); unknown shapes are ignored so legacy/federated rows
// do not break writes they never touched.
func ValidateAttachments(attachments []interface{}) error {
	for _, raw := range attachments {
		entry, ok := raw.(map[string]interface{})
		if !ok {
			continue
		}
		for _, key := range []string{"url", "poster", "src"} {
			if value, ok := entry[key].(string); ok && !IsAllowed(value) {
				return ErrExternalMedia
			}
		}
	}
	return nil
}
