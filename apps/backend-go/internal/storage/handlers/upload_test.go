package handlers

import "testing"

func TestIsPreviewKey(t *testing.T) {
	tests := []struct {
		key     string
		preview bool
	}{
		{key: "user/messenger/photo.jpg.preview.jpg", preview: true},
		{key: "user/messenger/photo.jpg.PREVIEW.JPG", preview: true},
		{key: "user/messenger/photo.jpg", preview: false},
		{key: "user/messenger/photo.preview.jpg.backup", preview: false},
	}

	for _, tt := range tests {
		if got := isPreviewKey(tt.key); got != tt.preview {
			t.Errorf("isPreviewKey(%q) = %v, want %v", tt.key, got, tt.preview)
		}
	}
}

func TestAttachmentKeyForLookup(t *testing.T) {
	if got := attachmentKeyForLookup("user/messenger/photo.jpg.preview.jpg"); got != "user/messenger/photo.jpg" {
		t.Fatalf("unexpected original key: %q", got)
	}
	// A video's poster is authorized through the clip's own attachment row: the
	// media grid asks for `<clip>.poster.jpg`.
	if got := attachmentKeyForLookup("user/messenger/clip.mp4.poster.jpg"); got != "user/messenger/clip.mp4" {
		t.Fatalf("unexpected poster key: %q", got)
	}
	if got := attachmentKeyForLookup("user/messenger/photo.jpg"); got != "user/messenger/photo.jpg" {
		t.Fatalf("unexpected unchanged key: %q", got)
	}
}

func TestAllowedUploadExtensions(t *testing.T) {
	allowed := []string{
		".jpg", ".png", ".gif", ".webp",
		".mp4", ".webm", ".mov", ".m4v",
		".mp3", ".ogg", ".wav", ".flac", ".m4a", ".aac", ".weba",
		".pdf", ".txt", ".md",
		".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
		".odt", ".ods", ".odp", ".csv", ".json", ".rtf", ".epub",
		".zip", ".rar", ".7z", ".tar", ".gz",
	}
	for _, ext := range allowed {
		if !allowedUploadExtensions[ext] {
			t.Errorf("%s should be allowed", ext)
		}
	}
	// Types that could execute in the app origin (or that no messenger flow
	// produces) stay rejected.
	denied := []string{"", ".exe", ".html", ".htm", ".svg", ".js", ".wasm", ".php"}
	for _, ext := range denied {
		if allowedUploadExtensions[ext] {
			t.Errorf("%s should be rejected", ext)
		}
	}
}
