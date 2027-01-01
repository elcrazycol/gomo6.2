package bots

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"regexp"
	"sort"
	"strings"
)

var (
	wireTagRe = regexp.MustCompile(`\[/?(?:b|i|u|s|blur|mark|code|sub|sup|col(?:=[^\]]*)?|size(?:=[^\]]*)?|url(?:=[^\]]*)?|e:[^\]]+)\]`)
	htmlTagRe = regexp.MustCompile(`(?is)<\s*(/?)\s*([a-z][a-z0-9-]*)([^>]*)>`)
	hrefRe    = regexp.MustCompile(`(?i)href\s*=\s*"([^"]*)"`)
	classRe   = regexp.MustCompile(`(?i)class\s*=\s*("([^"]*)"|'([^']*)')`)
	emojiIDRe = regexp.MustCompile(`(?i)emoji-id\s*=\s*"([A-Za-z0-9_-]{1,64})"`)
)

// WireToPlain strips the messenger's BBCode-ish wire format for Bot API text.
// Custom emoji tokens ([e:<id>]) are kept verbatim: they are the canonical
// compact text representation bots can inspect and echo back (the client
// renders them again on send). Rich formatting is exposed as entities by
// WireToPlainAndEntities.
func WireToPlain(wire string) string {
	text := wireTagRe.ReplaceAllStringFunc(wire, func(tag string) string {
		if strings.HasPrefix(tag, "[e:") {
			return tag
		}
		return ""
	})
	// [url=...]text[/url] leaves text; custom emoji tokens stay.
	return html.UnescapeString(text)
}

// FormatOutgoing converts Bot API text (parse_mode "" or "HTML") into the
// messenger wire format. HTML supports the safe subset the client renders:
// b/strong, i/em, u, s/strike/del, code, mark, sub, sup,
// g6-spoiler/tg-spoiler/spoiler, span.tg-spoiler, g6-emoji/tg-emoji and a[href].
func FormatOutgoing(text, parseMode string) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", errors.New("text is required")
	}
	mode := strings.ToUpper(strings.TrimSpace(parseMode))
	if mode == "" || mode == "NONE" {
		if len([]rune(text)) > 4000 {
			return "", errors.New("text exceeds 4000 characters")
		}
		return text, nil
	}
	if mode != "HTML" {
		return "", fmt.Errorf("unsupported parse_mode %q (supported: HTML)", parseMode)
	}
	out, err := htmlToWire(text)
	if err != nil {
		return "", err
	}
	if len([]rune(WireToPlain(out))) > 4000 {
		return "", errors.New("text exceeds 4000 characters")
	}
	return out, nil
}

func htmlToWire(input string) (string, error) {
	var b strings.Builder
	stack := []string{}
	last := 0
	emojiSkip := 0
	for _, m := range htmlTagRe.FindAllStringSubmatchIndex(input, -1) {
		if m[0] > last && emojiSkip == 0 {
			b.WriteString(html.UnescapeString(input[last:m[0]]))
		}
		closing := input[m[2]:m[3]] == "/"
		tag := strings.ToLower(input[m[4]:m[5]])
		attrs := input[m[6]:m[7]]
		last = m[1]

		if tag == "br" && !closing {
			b.WriteString("\n")
			continue
		}
		// Telegram custom emoji inline tag: <tg-emoji emoji-id="…">👍</tg-emoji>
		// (canonical for Gomo6 is <g6-emoji>; both are accepted).
		if tag == "tg-emoji" || tag == "g6-emoji" {
			if closing {
				if emojiSkip > 0 {
					emojiSkip--
				}
				continue
			}
			m := emojiIDRe.FindStringSubmatch(attrs)
			if len(m) < 2 || !customEmojiIDRe.MatchString(m[1]) {
				return "", errors.New("emoji tag requires a valid emoji-id")
			}
			b.WriteString("[e:" + m[1] + "]")
			emojiSkip++
			continue
		}
		// Telegram spoiler span: <span class="tg-spoiler">…</span>.
		if tag == "span" {
			if closing {
				if len(stack) == 0 || stack[len(stack)-1] != "blur" {
					return "", errors.New("unsupported HTML tag <span>")
				}
				stack = stack[:len(stack)-1]
				b.WriteString("[/blur]")
				continue
			}
			cm := classRe.FindStringSubmatch(attrs)
			classes := ""
			if len(cm) >= 3 {
				classes = cm[2] + cm[3]
			}
			if !strings.Contains(strings.ToLower(classes), "tg-spoiler") && !strings.Contains(strings.ToLower(classes), "g6-spoiler") {
				return "", errors.New("unsupported HTML tag <span>")
			}
			stack = append(stack, "blur")
			b.WriteString("[blur]")
			continue
		}
		var wireName string
		switch tag {
		case "b", "strong":
			wireName = "b"
		case "i", "em":
			wireName = "i"
		case "u":
			wireName = "u"
		case "s", "strike", "del":
			wireName = "s"
		case "g6-spoiler", "tg-spoiler", "spoiler":
			wireName = "blur"
		case "code":
			wireName = "code"
		case "mark":
			wireName = "mark"
		case "sub":
			wireName = "sub"
		case "sup":
			wireName = "sup"
		case "a":
			if closing {
				if len(stack) == 0 || stack[len(stack)-1] != "a" {
					return "", errors.New("mismatched </a> tag")
				}
				stack = stack[:len(stack)-1]
				b.WriteString("[/url]")
				continue
			}
			hrefMatch := hrefRe.FindStringSubmatch(attrs)
			if len(hrefMatch) < 2 {
				return "", errors.New("a tag requires href")
			}
			href := strings.TrimSpace(html.UnescapeString(hrefMatch[1]))
			if !safeHref(href) {
				return "", errors.New("unsupported link href")
			}
			stack = append(stack, "a")
			b.WriteString("[url=" + href + "]")
			continue
		default:
			return "", fmt.Errorf("unsupported HTML tag <%s>", tag)
		}
		if closing {
			if len(stack) == 0 || stack[len(stack)-1] != wireName {
				return "", fmt.Errorf("mismatched </%s> tag", tag)
			}
			stack = stack[:len(stack)-1]
			b.WriteString("[/" + wireName + "]")
		} else {
			stack = append(stack, wireName)
			b.WriteString("[" + wireName + "]")
		}
	}
	if last < len(input) && emojiSkip == 0 {
		b.WriteString(html.UnescapeString(input[last:]))
	}
	if len(stack) > 0 {
		return "", errors.New("unclosed HTML tag")
	}
	return strings.TrimSpace(b.String()), nil
}

func safeHref(href string) bool {
	lower := strings.ToLower(href)
	return strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "http://") ||
		strings.HasPrefix(lower, "mailto:") ||
		strings.HasPrefix(lower, "tel:")
}

// utf16Len returns the length of s in UTF-16 code units, which is the unit
// Telegram Bot API entities use for offset/length.
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if r > 0xFFFF {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// WireToPlainAndEntities strips the messenger wire format and returns the
// plain text plus compact Bot API entities with UTF-16 offsets: bold, italic,
// underline, strikethrough, spoiler, text_link and custom_emoji
// ({type, offset, length, id}). Custom emoji tokens stay in the text so bots
// that simply echo text keep them intact.
func WireToPlainAndEntities(wire string) (string, []map[string]any) {
	type frame struct {
		name  string
		typ   string
		start int
		url   string
	}
	var b strings.Builder
	var entities []map[string]any
	var stack []frame
	last := 0
	offset := 0
	appendText := func(raw string) {
		if raw == "" {
			return
		}
		text := html.UnescapeString(raw)
		b.WriteString(text)
		offset += utf16Len(text)
	}
	for _, m := range wireTagRe.FindAllStringIndex(wire, -1) {
		appendText(wire[last:m[0]])
		last = m[1]
		inner := wire[m[0]+1 : m[1]-1]
		closing := strings.HasPrefix(inner, "/")
		if closing {
			inner = inner[1:]
		}
		name := inner
		val := ""
		if i := strings.IndexAny(inner, "=:"); i >= 0 {
			name = inner[:i]
			val = inner[i+1:]
		}
		name = strings.ToLower(name)
		if name == "e" {
			// Custom emoji: keep the compact wire token in plain text and expose
			// its id as an entity (shorter than Telegram's custom_emoji_id).
			if !closing && val != "" {
				start := offset
				appendText(wire[m[0]:m[1]])
				entities = append(entities, map[string]any{
					"type":   "custom_emoji",
					"offset": start,
					"length": offset - start,
					"id":     val,
				})
			}
			continue
		}
		typ := ""
		switch name {
		case "b":
			typ = "bold"
		case "i":
			typ = "italic"
		case "u":
			typ = "underline"
		case "s":
			typ = "strikethrough"
		case "blur":
			typ = "spoiler"
		case "url":
			typ = "text_link"
		case "code":
			typ = "code"
		case "mark":
			typ = "mark"
		case "sub":
			typ = "sub"
		case "sup":
			typ = "sup"
		}
		if typ == "" {
			continue
		}
		if closing {
			for i := len(stack) - 1; i >= 0; i-- {
				if stack[i].name == name {
					fr := stack[i]
					stack = append(stack[:i], stack[i+1:]...)
					length := offset - fr.start
					if length > 0 {
						ent := map[string]any{"type": fr.typ, "offset": fr.start, "length": length}
						if fr.typ == "text_link" && fr.url != "" {
							ent["url"] = fr.url
						}
						entities = append(entities, ent)
					}
					break
				}
			}
		} else {
			stack = append(stack, frame{name: name, typ: typ, start: offset, url: val})
		}
	}
	appendText(wire[last:])
	sort.SliceStable(entities, func(i, j int) bool {
		oi := entities[i]["offset"].(int)
		oj := entities[j]["offset"].(int)
		if oi != oj {
			return oi < oj
		}
		return entities[i]["length"].(int) > entities[j]["length"].(int)
	})
	return b.String(), entities
}

var customEmojiIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// FormatOutgoingWithEntities is FormatOutgoing with compact Bot API entities
// support (custom_emoji, bold, italic, underline, strikethrough, spoiler and
// text_link). Offsets/lengths are UTF-16 code units, like Telegram. A
// custom_emoji entity replaces its text range with the messenger token
// [e:<id>], so bots can send fallback emoji + entity without knowing wire
// syntax. parse_mode and entities are mutually exclusive.
func FormatOutgoingWithEntities(text string, entitiesRaw json.RawMessage, parseMode string) (string, error) {
	if len(entitiesRaw) == 0 || string(entitiesRaw) == "null" {
		return FormatOutgoing(text, parseMode)
	}
	var rawEntities []struct {
		Type   string `json:"type"`
		Offset int    `json:"offset"`
		Length int    `json:"length"`
		ID     string `json:"id"`
		URL    string `json:"url"`
	}
	if err := json.Unmarshal(entitiesRaw, &rawEntities); err != nil {
		return "", errors.New("invalid entities")
	}
	if len(rawEntities) == 0 {
		return FormatOutgoing(text, parseMode)
	}
	if strings.TrimSpace(parseMode) != "" {
		return "", errors.New("parse_mode and entities cannot be combined")
	}
	if strings.TrimSpace(text) == "" {
		return "", errors.New("text is required")
	}

	boundaries := utf16Boundaries(text)
	toByte := func(units int) (int, bool) {
		b, ok := boundaries[units]
		return b, ok
	}
	type entityNode struct {
		typ      string
		id       string
		url      string
		start    int
		end      int
		children []*entityNode
	}
	nodes := make([]*entityNode, 0, len(rawEntities))
	for _, ent := range rawEntities {
		typ := strings.ToLower(strings.TrimSpace(ent.Type))
		if typ == "bot_command" {
			continue
		}
		if typ == "" {
			return "", errors.New("entity type is required")
		}
		if ent.Offset < 0 || ent.Length <= 0 {
			return "", errors.New("invalid entity offset or length")
		}
		start, okStart := toByte(ent.Offset)
		end, okEnd := toByte(ent.Offset + ent.Length)
		if !okStart || !okEnd || start >= end {
			return "", errors.New("entity offset or length is out of range")
		}
		switch typ {
		case "bold", "italic", "underline", "strikethrough", "spoiler", "code", "mark", "sub", "sup":
		case "text_link":
			if !safeHref(ent.URL) || strings.ContainsAny(ent.URL, "[]\r\n") {
				return "", errors.New("unsupported text_link url")
			}
		case "custom_emoji":
			if !customEmojiIDRe.MatchString(ent.ID) {
				return "", errors.New("custom_emoji entity requires a valid id")
			}
		default:
			return "", fmt.Errorf("unsupported entity type %q", ent.Type)
		}
		nodes = append(nodes, &entityNode{typ: typ, id: ent.ID, url: ent.URL, start: start, end: end})
	}
	if len(nodes) == 0 {
		return FormatOutgoing(text, parseMode)
	}
	sort.SliceStable(nodes, func(i, j int) bool {
		if nodes[i].start != nodes[j].start {
			return nodes[i].start < nodes[j].start
		}
		return nodes[i].end > nodes[j].end
	})
	roots := make([]*entityNode, 0, len(nodes))
	stack := make([]*entityNode, 0, len(nodes))
	for _, node := range nodes {
		for len(stack) > 0 && node.start >= stack[len(stack)-1].end {
			stack = stack[:len(stack)-1]
		}
		if len(stack) > 0 {
			parent := stack[len(stack)-1]
			if parent.typ == "custom_emoji" {
				return "", errors.New("entities cannot be nested inside custom_emoji")
			}
			if node.end > parent.end {
				return "", errors.New("entities overlap")
			}
			parent.children = append(parent.children, node)
		} else {
			roots = append(roots, node)
		}
		stack = append(stack, node)
	}
	var render func(start, end int, children []*entityNode) string
	render = func(start, end int, children []*entityNode) string {
		var b strings.Builder
		cursor := start
		for _, child := range children {
			if child.start > cursor {
				b.WriteString(text[cursor:child.start])
			}
			if child.typ == "custom_emoji" {
				b.WriteString("[e:" + child.id + "]")
			} else {
				inner := render(child.start, child.end, child.children)
				switch child.typ {
				case "bold":
					b.WriteString("[b]" + inner + "[/b]")
				case "italic":
					b.WriteString("[i]" + inner + "[/i]")
				case "underline":
					b.WriteString("[u]" + inner + "[/u]")
				case "strikethrough":
					b.WriteString("[s]" + inner + "[/s]")
				case "spoiler":
					b.WriteString("[blur]" + inner + "[/blur]")
				case "code":
					b.WriteString("[code]" + inner + "[/code]")
				case "mark":
					b.WriteString("[mark]" + inner + "[/mark]")
				case "sub":
					b.WriteString("[sub]" + inner + "[/sub]")
				case "sup":
					b.WriteString("[sup]" + inner + "[/sup]")
				case "text_link":
					b.WriteString("[url=" + child.url + "]" + inner + "[/url]")
				}
			}
			cursor = child.end
		}
		if cursor < end {
			b.WriteString(text[cursor:end])
		}
		return b.String()
	}
	wire := strings.TrimSpace(render(0, len(text), roots))
	if len([]rune(WireToPlain(wire))) > 4000 {
		return "", errors.New("text exceeds 4000 characters")
	}
	return wire, nil
}

// utf16Boundaries maps UTF-16 code-unit offsets to byte offsets in s. Only
// valid rune boundaries are present (an offset inside a surrogate pair is
// rejected by the caller).
func utf16Boundaries(s string) map[int]int {
	out := map[int]int{0: 0}
	units := 0
	for i, r := range s {
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
		out[units] = i + len(string(r))
	}
	return out
}
