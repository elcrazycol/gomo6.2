package richmsg

import (
	"encoding/json"
	"strings"
	"testing"
)

func compileMarkdown(t *testing.T, src string) *Message {
	t.Helper()
	out, err := CompileInput(json.RawMessage(`{"markdown":` + mustJSON(t, src) + `}`))
	if err != nil {
		t.Fatalf("compile markdown: %v", err)
	}
	msg, err := Decode(out)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	return msg
}

func compileHTML(t *testing.T, src string) *Message {
	t.Helper()
	out, err := CompileInput(json.RawMessage(`{"html":` + mustJSON(t, src) + `}`))
	if err != nil {
		t.Fatalf("compile html: %v", err)
	}
	msg, err := Decode(out)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	return msg
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestMarkdownRichPostCompiles(t *testing.T) {
	src := "# Итоги недели\n\n" +
		"Привет **мир** и _курсив_ ~~старое~~ ==важно== ||секрет|| `code` [сайт](https://example.com) [e:em-1] ![👍](g6://emoji?id=em-2)\n\n" +
		"- пункт один\n" +
		"- [x] сделано\n" +
		"- [ ] не сделано\n\n" +
		"1. первый\n" +
		"2. второй\n\n" +
		"> цитата\n> вторая строка\n\n" +
		"```go\nfmt.Println(\"hi\")\n```\n\n" +
		"---\n\n" +
		"![Кот](https://example.com/cat.jpg \"Подпись\")\n\n" +
		"| A | B |\n|---|---|\n| 1 | 2 |\n\n" +
		"<g6-button-row align=\"center\"><g6-button type=\"url\" style=\"success\" url=\"https://example.com\">Открыть</g6-button><g6-button type=\"callback_data\" data=\"more\">Ещё</g6-button></g6-button-row>"
	msg := compileMarkdown(t, src)
	if len(msg.Blocks) < 10 {
		t.Fatalf("expected many blocks, got %#v", msg.Blocks)
	}
	if msg.Blocks[0].Type != "heading" || msg.Blocks[0].Level != 1 || msg.Blocks[0].Text != "Итоги недели" {
		t.Fatalf("heading: %#v", msg.Blocks[0])
	}
	p := msg.Blocks[1]
	if p.Type != "paragraph" || !strings.Contains(p.Text, "[b]мир[/b]") ||
		!strings.Contains(p.Text, "[i]курсив[/i]") || !strings.Contains(p.Text, "[s]старое[/s]") ||
		!strings.Contains(p.Text, "[mark]важно[/mark]") || !strings.Contains(p.Text, "[blur]секрет[/blur]") ||
		!strings.Contains(p.Text, "[code]code[/code]") || !strings.Contains(p.Text, "[url=https://example.com]сайт[/url]") ||
		!strings.Contains(p.Text, "[e:em-1]") || !strings.Contains(p.Text, "[e:em-2]") {
		t.Fatalf("paragraph inline formatting: %q", p.Text)
	}
	if msg.Blocks[2].Type != "list" || msg.Blocks[2].Ordered || len(msg.Blocks[2].Items) != 3 {
		t.Fatalf("list: %#v", msg.Blocks[2])
	}
	if msg.Blocks[2].Items[1].Checked == nil || !*msg.Blocks[2].Items[1].Checked {
		t.Fatalf("checked item: %#v", msg.Blocks[2].Items[1])
	}
	if msg.Blocks[2].Items[2].Checked == nil || *msg.Blocks[2].Items[2].Checked {
		t.Fatalf("unchecked item: %#v", msg.Blocks[2].Items[2])
	}
	if msg.Blocks[3].Type != "list" || !msg.Blocks[3].Ordered || len(msg.Blocks[3].Items) != 2 {
		t.Fatalf("ordered list: %#v", msg.Blocks[3])
	}
	if msg.Blocks[4].Type != "quote" || !strings.Contains(msg.Blocks[4].Text, "[br]") {
		t.Fatalf("quote: %#v", msg.Blocks[4])
	}
	if msg.Blocks[5].Type != "code" || msg.Blocks[5].Language != "go" || !strings.Contains(msg.Blocks[5].Text, "fmt.Println") {
		t.Fatalf("code: %#v", msg.Blocks[5])
	}
	if msg.Blocks[6].Type != "divider" {
		t.Fatalf("divider: %#v", msg.Blocks[6])
	}
	if msg.Blocks[7].Type != "image" || msg.Blocks[7].URL != "https://example.com/cat.jpg" || msg.Blocks[7].Caption != "Подпись" {
		t.Fatalf("image: %#v", msg.Blocks[7])
	}
	if msg.Blocks[8].Type != "table" || len(msg.Blocks[8].Header) != 2 || len(msg.Blocks[8].Rows) != 1 {
		t.Fatalf("table: %#v", msg.Blocks[8])
	}
	btns := msg.Blocks[9]
	if btns.Type != "buttons" || btns.Align != "center" || len(btns.Buttons) != 2 {
		t.Fatalf("buttons: %#v", btns)
	}
	if btns.Buttons[0].URL != "https://example.com" || btns.Buttons[0].Style != "success" || btns.Buttons[0].Text != "Открыть" {
		t.Fatalf("url button: %#v", btns.Buttons[0])
	}
	if btns.Buttons[1].CallbackData != "more" || btns.Buttons[1].Text != "Ещё" {
		t.Fatalf("callback button: %#v", btns.Buttons[1])
	}
}

func TestMarkdownConsecutiveImagesBecomeGallery(t *testing.T) {
	msg := compileMarkdown(t, "![one](https://e.com/1.jpg)\n![two](https://e.com/2.jpg)")
	if len(msg.Blocks) != 1 || msg.Blocks[0].Type != "gallery" || len(msg.Blocks[0].Images) != 2 {
		t.Fatalf("gallery: %#v", msg.Blocks)
	}
}

func TestMarkdownInlineHTMLTags(t *testing.T) {
	msg := compileMarkdown(t, "Привет <u>подчёркнуто</u> <g6-spoiler>тайна</g6-spoiler> <sup>2</sup><br>строка")
	p := msg.Blocks[0]
	if p.Type != "paragraph" || !strings.Contains(p.Text, "[u]подчёркнуто[/u]") ||
		!strings.Contains(p.Text, "[blur]тайна[/blur]") || !strings.Contains(p.Text, "[sup]2[/sup]") ||
		strings.Contains(p.Text, "[br]строка") == false {
		t.Fatalf("inline html: %q", p.Text)
	}
}

func TestHTMLRichPostCompiles(t *testing.T) {
	src := `<h2>Заголовок</h2>
<p>Текст <b>жирный</b>, <i>курсив</i>, <u>подчёркнутый</u>, <s>зачёркнутый</s>, <code>код</code>, <mark>маркер</mark>, <sub>sub</sub><sup>sup</sup>, <g6-spoiler>спойлер</g6-spoiler>, <a href="https://example.com">ссылка</a>, <g6-emoji emoji-id="em-1">👍</g6-emoji></p>
<ul><li>один</li><li><input type="checkbox" checked>готово</li><li><input type="checkbox">нет</li></ul>
<blockquote>Цитата<cite>Автор</cite></blockquote>
<pre><code class="language-python">print(1)</code></pre>
<hr/>
<figure><img src="https://example.com/a.jpg"/><figcaption>Фото<cite>Кредит</cite></figcaption></figure>
<g6-collage><img src="https://example.com/1.jpg"/><img src="https://example.com/2.jpg"/><figcaption>Коллаж</figcaption></g6-collage>
<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><b>2</b></td></tr></table>
<p>Кнопки: <g6-button-row align="right"><g6-button type="url" style="danger" url="https://example.com">Сайт</g6-button><g6-button type="copy_text" text="copy me">Копировать</g6-button><g6-button type="disabled" style="primary">Нельзя</g6-button></g6-button-row></p>`
	msg := compileHTML(t, src)
	if len(msg.Blocks) < 8 {
		t.Fatalf("expected blocks, got %#v", msg.Blocks)
	}
	if msg.Blocks[0].Type != "heading" || msg.Blocks[0].Level != 2 {
		t.Fatalf("heading: %#v", msg.Blocks[0])
	}
	p := msg.Blocks[1].Text
	for _, want := range []string{"[b]жирный[/b]", "[i]курсив[/i]", "[u]подчёркнутый[/u]", "[s]зачёркнутый[/s]",
		"[code]код[/code]", "[mark]маркер[/mark]", "[sub]sub[/sub]", "[sup]sup[/sup]", "[blur]спойлер[/blur]",
		"[url=https://example.com]ссылка[/url]", "[e:em-1]"} {
		if !strings.Contains(p, want) {
			t.Errorf("paragraph missing %q: %q", want, p)
		}
	}
	list := msg.Blocks[2]
	if list.Type != "list" || len(list.Items) != 3 || list.Items[1].Checked == nil || !*list.Items[1].Checked {
		t.Fatalf("list: %#v", list)
	}
	if list.Items[1].Text != "готово" || list.Items[2].Text != "нет" {
		t.Fatalf("checkbox glyph leaked into item text: %#v", list.Items)
	}
	quote := msg.Blocks[3]
	if quote.Type != "quote" || quote.Author != "Автор" {
		t.Fatalf("quote: %#v", quote)
	}
	code := msg.Blocks[4]
	if code.Type != "code" || code.Language != "python" || code.Text != "print(1)" {
		t.Fatalf("code: %#v", code)
	}
	fig := msg.Blocks[6]
	if fig.Type != "image" || fig.URL != "https://example.com/a.jpg" || fig.Caption != "Фото" || fig.Credit != "Кредит" {
		t.Fatalf("figure: %#v", fig)
	}
	if msg.Blocks[7].Type != "gallery" || len(msg.Blocks[7].Images) != 2 || msg.Blocks[7].Images[0].Caption != "Коллаж" {
		t.Fatalf("collage: %#v", msg.Blocks[7])
	}
	table := msg.Blocks[8]
	if table.Type != "table" || len(table.Header) != 2 || len(table.Rows) != 1 || table.Rows[0][1] != "[b]2[/b]" {
		t.Fatalf("table: %#v", table)
	}
	var buttons Block
	for _, b := range msg.Blocks {
		if b.Type == "buttons" {
			buttons = b
			break
		}
	}
	if buttons.Type != "buttons" || buttons.Align != "right" || len(buttons.Buttons) != 3 {
		t.Fatalf("buttons: %#v", msg.Blocks)
	}
	if buttons.Buttons[0].Style != "danger" || buttons.Buttons[1].CopyText != "copy me" || !buttons.Buttons[2].Disabled {
		t.Fatalf("button fields: %#v", buttons.Buttons)
	}
}

func TestBlocksInputAndPlainTextAndCallbacks(t *testing.T) {
	input := `{"blocks":[
		{"type":"heading","level":3,"text":"Заголовок"},
		{"type":"paragraph","text":"Текст [b]жирный[/b] [e:em-1]"},
		{"type":"image","url":"https://example.com/a.jpg","caption":"Подпись"},
		{"type":"buttons","align":"center","buttons":[
			{"text":"Сайт","url":"https://example.com"},
			{"text":"Ещё","callback_data":"more"}
		]}
	]}`
	out, err := CompileInput(json.RawMessage(input))
	if err != nil {
		t.Fatalf("compile blocks: %v", err)
	}
	plain := PlainTextFromContent(out)
	if !strings.Contains(plain, "Заголовок") || !strings.Contains(plain, "Текст жирный") || !strings.Contains(plain, "Подпись") {
		t.Fatalf("plain=%q", plain)
	}
	if strings.Contains(plain, "[b]") || strings.Contains(plain, "[e:") {
		t.Fatalf("plain leaked markup: %q", plain)
	}
	cbs := CollectCallbackData(out)
	if !cbs["more"] || len(cbs) != 1 {
		t.Fatalf("callbacks=%#v", cbs)
	}
	msg, err := Decode(out)
	if err != nil || msg.Version != 1 || len(msg.Blocks) != 4 {
		t.Fatalf("decoded=%#v err=%v", msg, err)
	}
}

func TestCompileInputValidation(t *testing.T) {
	cases := []string{
		`{}`,
		`{"markdown":"hi","html":"hi"}`,
		`{"markdown":""}`,
		`{"blocks":[{"type":"paragraph","text":""}]}`,
		`{"blocks":[{"type":"unknown","text":"x"}]}`,
		`{"blocks":[{"type":"image","url":"javascript:alert(1)"}]}`,
		`{"blocks":[{"type":"gallery","images":[]}]}`,
		`{"blocks":[{"type":"table","header":["a","b"],"rows":[["1"]]}]}`,
		`{"blocks":[{"type":"buttons","buttons":[{"text":"x","url":"javascript:alert(1)"}]}]}`,
		`{"blocks":[{"type":"buttons","buttons":[{"text":"x","url":"https://e.com","callback_data":"x"}]}]}`,
		`{"blocks":[{"type":"buttons","buttons":[{"text":"x","callback_data":"` + strings.Repeat("a", 65) + `"}]}]}`,
		`{"blocks":[{"type":"buttons","align":"middle","buttons":[{"text":"x","callback_data":"y"}]}]}`,
		`{"html":"<script>alert(1)</script>"}`,
		`{"html":"<details><summary>x</summary>y</details>"}`,
		`{"html":"<p><a href=\"javascript:alert(1)\">x</a></p>"}`,
		"{\"markdown\":\"```go\\nunclosed\"}",
	}
	for _, tc := range cases {
		if out, err := CompileInput(json.RawMessage(tc)); err == nil {
			t.Errorf("expected error for %s, got %s", tc, out)
		}
	}
}

func TestLimits(t *testing.T) {
	// Too many buttons per row.
	btns := make([]map[string]any, 9)
	for i := range btns {
		btns[i] = map[string]any{"text": "b", "callback_data": "c"}
	}
	raw, _ := json.Marshal(map[string]any{"blocks": []any{map[string]any{"type": "buttons", "buttons": btns}}})
	if _, err := CompileInput(raw); err == nil {
		t.Fatal("expected buttons-per-row error")
	}
	// Text too long.
	long := strings.Repeat("a", MaxTextRunes+1)
	raw, _ = json.Marshal(map[string]any{"blocks": []any{map[string]any{"type": "paragraph", "text": long}}})
	if _, err := CompileInput(raw); err == nil {
		t.Fatal("expected text limit error")
	}
	// Table too many columns.
	header := make([]string, MaxTableColumns+1)
	for i := range header {
		header[i] = "x"
	}
	raw, _ = json.Marshal(map[string]any{"blocks": []any{map[string]any{"type": "table", "header": header}}})
	if _, err := CompileInput(raw); err == nil {
		t.Fatal("expected table columns error")
	}
}

func TestMarkdownIndentedButtonRow(t *testing.T) {
	msg := compileMarkdown(t, "Привет\n\n  <g6-button-row align=\"right\">\n    <g6-button type=\"callback_data\" data=\"go\">Вперёд</g6-button>\n  </g6-button-row>")
	if len(msg.Blocks) != 2 || msg.Blocks[1].Type != "buttons" || len(msg.Blocks[1].Buttons) != 1 {
		t.Fatalf("blocks=%#v", msg.Blocks)
	}
	if err := ValidateMessage(msg); err != nil {
		t.Fatal(err)
	}
}

func TestThinkingAndDocumentBlocks(t *testing.T) {
	msg := compileHTML(t, `<g6-thinking>Проверяю факты</g6-thinking><g6-document src="https://example.com/report.pdf" name="report.pdf" mime="application/pdf" size="1234">Годовой отчёт</g6-document>`)
	if len(msg.Blocks) != 2 {
		t.Fatalf("expected 2 blocks, got %#v", msg.Blocks)
	}
	if msg.Blocks[0].Type != "thinking" || msg.Blocks[0].Text != "Проверяю факты" {
		t.Fatalf("thinking block: %#v", msg.Blocks[0])
	}
	doc := msg.Blocks[1]
	if doc.Type != "document" || doc.URL != "https://example.com/report.pdf" ||
		doc.Name != "report.pdf" || doc.Mime != "application/pdf" || doc.Size != 1234 || doc.Caption != "Годовой отчёт" {
		t.Fatalf("document block: %#v", doc)
	}
	plain := PlainText(msg)
	if !strings.Contains(plain, "Проверяю факты") || !strings.Contains(plain, "report.pdf") {
		t.Fatalf("plain text missing new blocks: %q", plain)
	}
}

func TestDocumentBlockValidation(t *testing.T) {
	bad := []string{
		`{"blocks":[{"type":"document","url":"javascript:alert(1)","name":"x"}]}`,
		`{"blocks":[{"type":"document","name":"x"}]}`,
		`{"blocks":[{"type":"thinking","text":"` + strings.Repeat("a", MaxTextRunes+1) + `"}]}`,
	}
	for _, raw := range bad {
		if _, err := CompileInput(json.RawMessage(raw)); err == nil {
			t.Fatalf("expected invalid rich message: %s", raw[:60])
		}
	}
	ok, err := CompileInput(json.RawMessage(`{"blocks":[{"type":"thinking","text":"думаю"},{"type":"document","url":"https://example.com/a.txt","name":"a.txt","size":12}]}`))
	if err != nil {
		t.Fatalf("valid thinking/document: %v", err)
	}
	if !strings.Contains(ok, `"thinking"`) || !strings.Contains(ok, `"document"`) {
		t.Fatalf("canonical missing blocks: %s", ok)
	}
}

func TestMathBlockSurvivesCompilation(t *testing.T) {
	msg := compileMarkdown(t, "$$\\frac{a}{b}$$\n\n```math\n\\sqrt{x}\n```")
	if len(msg.Blocks) != 2 {
		t.Fatalf("expected two math code blocks: %#v", msg.Blocks)
	}
	for _, b := range msg.Blocks {
		if b.Type != "code" || b.Language != "math" {
			t.Fatalf("math block mismatch: %#v", b)
		}
	}
}

func TestLegacyTgTagAliasesStillWork(t *testing.T) {
	msg := compileHTML(t, `<tg-thinking>думаю</tg-thinking><tg-button-row><tg-button type="callback_data" data="ok">Ок</tg-button></tg-button-row>`)
	if len(msg.Blocks) != 2 || msg.Blocks[0].Type != "thinking" || msg.Blocks[1].Type != "buttons" {
		t.Fatalf("legacy aliases: %#v", msg.Blocks)
	}
	md := compileMarkdown(t, "Текст\n\n<tg-button-row><tg-button type=\"callback_data\" data=\"ok\">Ок</tg-button></tg-button-row>")
	if md.Blocks[len(md.Blocks)-1].Type != "buttons" {
		t.Fatalf("legacy markdown alias: %#v", md.Blocks)
	}
}

func TestHTMLSpoilerSpanAndInlineCode(t *testing.T) {
	msg := compileHTML(t, `<p>Тайна: <span class="tg-spoiler">секрет</span> и <code>gomo6_code</code></p>`)
	if len(msg.Blocks) != 1 {
		t.Fatalf("blocks=%#v", msg.Blocks)
	}
	text := msg.Blocks[0].Text
	if !strings.Contains(text, "[blur]секрет[/blur]") || !strings.Contains(text, "[code]gomo6_code[/code]") {
		t.Fatalf("unexpected text: %q", text)
	}
}

func TestRichWebAppButton(t *testing.T) {
	msg := compileHTML(t, `<p><g6-button-row><g6-button type="web_app" url="https://app.example.com/mini" style="primary">Открыть</g6-button></g6-button-row></p>`)
	if len(msg.Blocks) != 1 || msg.Blocks[0].Type != "buttons" || len(msg.Blocks[0].Buttons) != 1 {
		t.Fatalf("unexpected blocks: %#v", msg.Blocks)
	}
	btn := msg.Blocks[0].Buttons[0]
	if btn.WebApp == nil || btn.WebApp.URL != "https://app.example.com/mini" {
		t.Fatalf("unexpected web_app button: %#v", btn)
	}
	md := compileMarkdown(t, "Текст\n\n<g6-button-row><g6-button type=\"web_app\" url=\"https://app.example.com/mini\">Открыть</g6-button></g6-button-row>")
	if md.Blocks[len(md.Blocks)-1].Buttons[0].WebApp == nil {
		t.Fatalf("expected web_app from markdown row: %#v", md.Blocks)
	}
	if _, err := CompileInput([]byte(`{"blocks":[{"type":"buttons","buttons":[{"text":"x","web_app":{"url":"javascript:alert(1)"}}]}]}`)); err == nil {
		t.Fatal("expected unsafe web_app url rejection")
	}
}
