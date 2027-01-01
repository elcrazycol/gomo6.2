package webapp

import (
	"strings"
	"testing"
	"time"
)

func TestValidateURL(t *testing.T) {
	t.Setenv("ALLOWED_ORIGINS", "https://gomo6.wtf,http://localhost:8081")
	valid := []string{
		"https://app.example.com/mini",
		"http://localhost:8081/webapp-demo.html",
		"http://127.0.0.1:3000/app",
		"https://gomo6.wtf/webapp-demo.html",
	}
	for _, raw := range valid {
		if err := ValidateURL(raw); err != nil {
			t.Fatalf("expected valid %q: %v", raw, err)
		}
	}
	invalid := []string{
		"",
		"javascript:alert(1)",
		"ftp://example.com/app",
		"http://example.com/app",
		"https://user:pass@example.com/app",
		"https://example.com/app#frag",
		"https://gomo6.wtf/messages",
		"https://gomo6.wtf/",
		"http://localhost:8081/messages",
	}
	for _, raw := range invalid {
		if err := ValidateURL(raw); err == nil {
			t.Fatalf("expected invalid %q", raw)
		}
	}
	t.Setenv("BOT_WEBAPP_ALLOW_HTTP", "true")
	if err := ValidateURL("http://192.168.1.5:5173/app"); err != nil {
		t.Fatalf("expected dev HTTP override to pass: %v", err)
	}
}

func TestStartParam(t *testing.T) {
	if p, err := StartParam("https://app.example.com/x?startapp=promo_1"); err != nil || p != "promo_1" {
		t.Fatalf("unexpected start param: %q %v", p, err)
	}
	if p, err := StartParam("https://app.example.com/x"); err != nil || p != "" {
		t.Fatalf("expected empty start param: %q %v", p, err)
	}
	if _, err := StartParam("https://app.example.com/x?startapp=bad param"); err == nil {
		t.Fatal("expected invalid startapp rejection")
	}
}

func TestSignAndValidateInitData(t *testing.T) {
	tokenHash := strings.Repeat("a", 64)
	now := time.Unix(1_800_000_000, 0).UTC()
	initData, err := SignInitData(tokenHash, map[string]string{
		"user":          `{"id":"u1","first_name":"Alice"}`,
		"chat_instance": "conv-1",
		"chat_type":     "private",
	}, now)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	fields, err := ValidateInitData(tokenHash, initData, now.Add(time.Minute))
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if fields["user"] != `{"id":"u1","first_name":"Alice"}` || fields["chat_instance"] != "conv-1" {
		t.Fatalf("unexpected fields: %#v", fields)
	}
	if fields["jti"] == "" || fields["exp"] == "" || fields["auth_date"] == "" {
		t.Fatalf("expected generated fields: %#v", fields)
	}
	// Tampering fails.
	tampered := strings.Replace(initData, "conv-1", "conv-2", 1)
	if _, err := ValidateInitData(tokenHash, tampered, now); err == nil {
		t.Fatal("expected tampered initData rejection")
	}
	// Another bot token fails.
	if _, err := ValidateInitData(strings.Repeat("b", 64), initData, now); err == nil {
		t.Fatal("expected foreign token rejection")
	}
	// Expiry fails.
	if _, err := ValidateInitData(tokenHash, initData, now.Add(InitDataTTL+time.Second)); err == nil {
		t.Fatal("expected expiry rejection")
	}
}

func TestCanonicalURLAndExtractWebAppURLs(t *testing.T) {
	if got := CanonicalURL("HTTPS://App.Example.com/Mini/?pay=1#x"); got != "https://app.example.com/Mini" {
		t.Fatalf("canonical=%q", got)
	}
	payload := []byte(`{"blocks":[{"type":"buttons","buttons":[{"text":"Open","web_app":{"url":"https://app.example.com/mini?x=1"}}]}],"reply_markup":{"inline_keyboard":[[{"text":"Go","web_app":{"url":"http://localhost:8081/webapp-demo.html"}}]]}}`)
	urls := ExtractWebAppURLs(payload)
	if len(urls) != 2 || urls[0] != "https://app.example.com/mini?x=1" || urls[1] != "http://localhost:8081/webapp-demo.html" {
		t.Fatalf("urls=%#v", urls)
	}
}

func TestAllowedDomainMatching(t *testing.T) {
	domains, err := NormalizeAllowedDomains([]string{"App.Example.com", "*.example.org", "app.example.com", "localhost"})
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if len(domains) != 3 || domains[0] != "app.example.com" || domains[1] != "*.example.org" {
		t.Fatalf("domains=%#v", domains)
	}
	if !DomainAllowed("https://app.example.com/mini?x=1", domains) {
		t.Fatal("exact host must match")
	}
	if !DomainAllowed("https://sub.example.org/mini", domains) {
		t.Fatal("wildcard must match subdomain")
	}
	if DomainAllowed("https://example.org/mini", domains) {
		t.Fatal("wildcard must not match apex")
	}
	if DomainAllowed("https://evil.com/mini", domains) {
		t.Fatal("unknown host must not match")
	}
	if !DomainAllowed("http://localhost:8081/x", domains) {
		t.Fatal("localhost must match ignoring port")
	}
	if !DomainAllowed("https://anything.example", nil) {
		t.Fatal("empty allowlist allows all")
	}
	if _, err := NormalizeAllowedDomain("https://evil.com/path"); err == nil {
		t.Fatal("scheme/path must be rejected")
	}
}
