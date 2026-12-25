package bots

import (
	"net"
	"strings"
	"testing"
)

func TestFormatOutgoingPlain(t *testing.T) {
	out, err := FormatOutgoing("  hello  ", "")
	if err != nil || out != "hello" {
		t.Fatalf("got %q, %v", out, err)
	}
	if _, err := FormatOutgoing("   ", ""); err == nil {
		t.Fatal("expected empty text error")
	}
}

func TestFormatOutgoingHTML(t *testing.T) {
	out, err := FormatOutgoing(`<b>bold</b> <i>it</i> <a href="https://example.com">link</a>`, "HTML")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := `[b]bold[/b] [i]it[/i] [url=https://example.com]link[/url]`
	if out != want {
		t.Fatalf("got %q want %q", out, want)
	}
	plain := WireToPlain(out)
	if plain != "bold it link" {
		t.Fatalf("plain=%q", plain)
	}
}

func TestFormatOutgoingHTMLRejectsUnsafe(t *testing.T) {
	for _, input := range []string{
		`<script>x</script>`,
		`<a href="javascript:alert(1)">x</a>`,
		`<b>unclosed`,
		`</b>`,
		`<b><i>x</b></i>`,
	} {
		if _, err := FormatOutgoing(input, "HTML"); err == nil {
			t.Fatalf("expected error for %q", input)
		}
	}
	if _, err := FormatOutgoing("hi", "MarkdownV2"); err == nil {
		t.Fatal("expected unsupported parse_mode error")
	}
}

func TestFormatOutgoingHTMLAllTags(t *testing.T) {
	out, err := FormatOutgoing(`<strong>b</strong><em>i</em><u>u</u><s>s</s><tg-spoiler>sp</tg-spoiler><br>line`, "HTML")
	if err != nil {
		t.Fatal(err)
	}
	want := `[b]b[/b][i]i[/i][u]u[/u][s]s[/s][blur]sp[/blur]` + "\nline"
	if out != want {
		t.Fatalf("got %q want %q", out, want)
	}
}

func TestWireToPlainStripsTagsButKeepsCustomEmojiTokens(t *testing.T) {
	got := WireToPlain(`[b]bold[/b] [blur]sp[/blur] [e:abc] [url=https://x.y]link[/url] &amp;`)
	if got != "bold sp [e:abc] link &" {
		t.Fatalf("got %q", got)
	}
}

func TestWebhookURLValidationRejectsPrivateAndBadSchemes(t *testing.T) {
	for _, raw := range []string{
		"",
		"http://example.com/hook",
		"ftp://example.com/hook",
		"https://localhost/hook",
		"https://127.0.0.1/hook",
		"https://10.0.0.5/hook",
		"https://192.168.1.10/hook",
		"https://[::1]/hook",
		"https://user:pass@example.com/hook",
	} {
		if err := validateWebhookURL(raw); err == nil {
			t.Fatalf("expected rejection for %q", raw)
		}
	}
}

func TestIsPublicIP(t *testing.T) {
	public := []string{"8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"}
	private := []string{"127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1", "::1", "fc00::1", "fe80::1"}
	for _, raw := range public {
		if !isPublicIP(net.ParseIP(raw)) {
			t.Fatalf("expected public: %s", raw)
		}
	}
	for _, raw := range private {
		if isPublicIP(net.ParseIP(raw)) {
			t.Fatalf("expected private: %s", raw)
		}
	}
}

func TestAllowsUpdate(t *testing.T) {
	if !allowsUpdate(nil, "message") || !allowsUpdate([]string{"message"}, "message") {
		t.Fatal("expected allowed")
	}
	if allowsUpdate([]string{"message"}, "edited_message") {
		t.Fatal("expected filtered")
	}
	if strings.TrimSpace(DefaultAllowedUpdates[0]) != "message" {
		t.Fatal("default allowed updates changed")
	}
}

func TestWireToPlainAndEntities(t *testing.T) {
	plain, entities := WireToPlainAndEntities(`[b]bold[/b] and [i]it[/i] [url=https://x.y]link[/url]`)
	if plain != "bold and it link" {
		t.Fatalf("unexpected plain: %q", plain)
	}
	if len(entities) != 3 {
		t.Fatalf("expected 3 entities, got %#v", entities)
	}
	if entities[0]["type"] != "bold" || entities[0]["offset"] != 0 || entities[0]["length"] != 4 {
		t.Fatalf("unexpected bold entity: %#v", entities[0])
	}
	if entities[1]["type"] != "italic" || entities[1]["offset"] != 9 || entities[1]["length"] != 2 {
		t.Fatalf("unexpected italic entity: %#v", entities[1])
	}
	if entities[2]["type"] != "text_link" || entities[2]["url"] != "https://x.y" {
		t.Fatalf("unexpected link entity: %#v", entities[2])
	}
}

func TestWireToPlainAndEntitiesCustomEmoji(t *testing.T) {
	plain, entities := WireToPlainAndEntities(`hi [e:em-1] [b]ok[/b] [e:em-2]`)
	if plain != `hi [e:em-1] ok [e:em-2]` {
		t.Fatalf("plain=%q", plain)
	}
	if len(entities) != 3 {
		t.Fatalf("expected 3 entities, got %#v", entities)
	}
	first := entities[0]
	if first["type"] != "custom_emoji" || first["offset"] != 3 || first["length"] != 8 || first["id"] != "em-1" {
		t.Fatalf("unexpected first emoji entity: %#v", first)
	}
	bold := entities[1]
	if bold["type"] != "bold" || bold["offset"] != 12 || bold["length"] != 2 {
		t.Fatalf("unexpected bold entity: %#v", bold)
	}
	second := entities[2]
	if second["type"] != "custom_emoji" || second["offset"] != 15 || second["length"] != 8 || second["id"] != "em-2" {
		t.Fatalf("unexpected second emoji entity: %#v", second)
	}
}

func TestWireToPlainAndEntitiesCustomEmojiUTF16Offsets(t *testing.T) {
	// А non-BMP emoji before the token counts as 2 UTF-16 units.
	plain, entities := WireToPlainAndEntities(`😺[e:x]`)
	if plain != `😺[e:x]` {
		t.Fatalf("plain=%q", plain)
	}
	if len(entities) != 1 {
		t.Fatalf("expected one entity, got %#v", entities)
	}
	if entities[0]["offset"] != 2 || entities[0]["length"] != 5 || entities[0]["id"] != "x" {
		t.Fatalf("unexpected UTF-16 entity: %#v", entities[0])
	}
}
