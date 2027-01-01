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
	out, err := FormatOutgoing(`<strong>b</strong><em>i</em><u>u</u><s>s</s><g6-spoiler>sp</g6-spoiler><br>line`, "HTML")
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

func TestFormatOutgoingWithEntitiesCustomEmojiAndNesting(t *testing.T) {
	// "hi 😺!" — the surrogate-pair emoji occupies 2 UTF-16 units at offset 3.
	wire, err := FormatOutgoingWithEntities(
		"hi 😺!",
		[]byte(`[{"type":"bold","offset":0,"length":5},{"type":"custom_emoji","offset":3,"length":2,"id":"em-1"}]`),
		"",
	)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if wire != "[b]hi [e:em-1][/b]!" {
		t.Fatalf("wire=%q", wire)
	}
}

func TestFormatOutgoingWithEntitiesFormattingAndLink(t *testing.T) {
	wire, err := FormatOutgoingWithEntities(
		"a b c",
		[]byte(`[
			{"type":"italic","offset":0,"length":1},
			{"type":"underline","offset":2,"length":1},
			{"type":"strikethrough","offset":4,"length":1},
			{"type":"spoiler","offset":4,"length":1},
			{"type":"text_link","offset":2,"length":1,"url":"https://x.y"}
		]`),
		"",
	)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := "[i]a[/i] [u][url=https://x.y]b[/url][/u] [s][blur]c[/blur][/s]"
	if wire != want {
		t.Fatalf("wire=%q want %q", wire, want)
	}
}

func TestFormatOutgoingWithEntitiesBotCommandIsIgnored(t *testing.T) {
	wire, err := FormatOutgoingWithEntities(
		"/start go",
		[]byte(`[{"type":"bot_command","offset":0,"length":6},{"type":"bold","offset":7,"length":2}]`),
		"",
	)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if wire != "/start [b]go[/b]" {
		t.Fatalf("wire=%q", wire)
	}
}

func TestFormatOutgoingWithEntitiesRejectsInvalid(t *testing.T) {
	cases := []struct {
		name     string
		text     string
		entities string
		mode     string
	}{
		{"combined with parse_mode", "hi", `[{"type":"bold","offset":0,"length":2}]`, "HTML"},
		{"out of range", "hi", `[{"type":"bold","offset":0,"length":3}]`, ""},
		{"surrogate split", "😺", `[{"type":"bold","offset":1,"length":1}]`, ""},
		{"zero length", "hi", `[{"type":"bold","offset":0,"length":0}]`, ""},
		{"unknown type", "hi", `[{"type":"unknown_type","offset":0,"length":2}]`, ""},
		{"bad custom id", "hi", `[{"type":"custom_emoji","offset":0,"length":2,"id":"bad id"}]`, ""},
		{"nested inside custom", "hi", `[{"type":"custom_emoji","offset":0,"length":2,"id":"em-1"},{"type":"bold","offset":0,"length":1}]`, ""},
		{"crossing overlap", "abcd", `[{"type":"bold","offset":0,"length":3},{"type":"italic","offset":2,"length":2}]`, ""},
		{"unsafe link", "hi", `[{"type":"text_link","offset":0,"length":2,"url":"javascript:1"}]`, ""},
		{"invalid json", "hi", `{`, ""},
		{"empty text", " ", `[{"type":"bold","offset":0,"length":1}]`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := FormatOutgoingWithEntities(tc.text, []byte(tc.entities), tc.mode); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestFormatOutgoingWithEntitiesNoEntitiesDelegates(t *testing.T) {
	wire, err := FormatOutgoingWithEntities("  hi  ", []byte(`[]`), "")
	if err != nil || wire != "hi" {
		t.Fatalf("wire=%q err=%v", wire, err)
	}
	wire, err = FormatOutgoingWithEntities("<b>hi</b>", nil, "HTML")
	if err != nil || wire != "[b]hi[/b]" {
		t.Fatalf("wire=%q err=%v", wire, err)
	}
}

func TestFormatOutgoingHTMLCodeMarkSubSup(t *testing.T) {
	wire, err := FormatOutgoing("<b>B</b> <code>fmt.Println()</code> <mark>m</mark> x<sub>1</sub> y<sup>2</sup>", "HTML")
	if err != nil {
		t.Fatalf("FormatOutgoing: %v", err)
	}
	if wire != "[b]B[/b] [code]fmt.Println()[/code] [mark]m[/mark] x[sub]1[/sub] y[sup]2[/sup]" {
		t.Fatalf("wire=%q", wire)
	}
	plain, entities := WireToPlainAndEntities(wire)
	if plain != "B fmt.Println() m x1 y2" {
		t.Fatalf("plain=%q", plain)
	}
	found := map[string]bool{}
	for _, e := range entities {
		if typ, ok := e["type"].(string); ok {
			found[typ] = true
		}
	}
	for _, typ := range []string{"bold", "code", "mark", "sub", "sup"} {
		if !found[typ] {
			t.Fatalf("missing entity %s in %#v", typ, entities)
		}
	}
	// And entities round-trip back into wire tags.
	wire2, err := FormatOutgoingWithEntities(plain, []byte(`[{"type":"code","offset":2,"length":13}]`), "")
	if err != nil || wire2 != "B [code]fmt.Println()[/code] m x1 y2" {
		t.Fatalf("wire2=%q err=%v", wire2, err)
	}
}

func TestFormatOutgoingHTMLSpoilerSpanAndEmojiTag(t *testing.T) {
	out, err := FormatOutgoing(`<span class="tg-spoiler">секрет</span> <g6-emoji emoji-id="em-1">👍</g6-emoji> <tg-emoji emoji-id="em-2">😺</tg-emoji>`, "HTML")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := `[blur]секрет[/blur] [e:em-1] [e:em-2]`
	if out != want {
		t.Fatalf("got %q want %q", out, want)
	}
	if _, err := FormatOutgoing(`<span class="x">no</span>`, "HTML"); err == nil {
		t.Fatal("expected unsupported span class error")
	}
	if _, err := FormatOutgoing(`<g6-emoji emoji-id="bad id">x</g6-emoji>`, "HTML"); err == nil {
		t.Fatal("expected invalid emoji id error")
	}
}
