package mediaurl

import "testing"

func TestIsAllowed(t *testing.T) {
	allowed := []string{
		"",
		"u1/photo.jpg",
		"avatars/abc123.png",
		"/storage/v1/object/post-images/u1/photo.png",
		"/og/wall/u1/photo.png",
		"gifts/abc/base.png",
	}
	for _, s := range allowed {
		if !IsAllowed(s) {
			t.Errorf("IsAllowed(%q) = false, want true", s)
		}
	}

	rejected := []string{
		"https://example.com/pixel.png",
		"http://example.com/pixel.png",
		"//example.com/pixel.png",
		"data:image/png;base64,AAAA",
		"javascript:alert(1)",
		"u1/../secret.png",
		"u1/photo.jpg?x=1",
		"u1/photo.jpg#frag",
		"u1/photo with space.jpg",
		`u1/"quote".jpg`,
		"u1/<script>.jpg",
	}
	for _, s := range rejected {
		if IsAllowed(s) {
			t.Errorf("IsAllowed(%q) = true, want false", s)
		}
	}
}

func TestValidateAttachments(t *testing.T) {
	ok := []interface{}{
		map[string]interface{}{"url": "u1/pic.png", "type": "image"},
		map[string]interface{}{"url": "/storage/v1/object/wall/u1/clip.mp4", "poster": "u1/clip.mp4.poster.jpg"},
	}
	if err := ValidateAttachments(ok); err != nil {
		t.Fatalf("unexpected error for stored media: %v", err)
	}

	for _, entry := range []map[string]interface{}{
		{"url": "https://evil.example/pixel.png"},
		{"poster": "https://evil.example/poster.jpg"},
		{"src": "//evil.example/x.png"},
	} {
		if err := ValidateAttachments([]interface{}{entry}); err == nil {
			t.Errorf("expected external media to be rejected: %v", entry)
		}
	}
}
