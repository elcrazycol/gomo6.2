package bots

import (
	"errors"
	"fmt"
	"html"
	"regexp"
	"sort"
	"strings"
)

var (
	wireTagRe = regexp.MustCompile(`\[/?(?:b|i|u|s|blur|col(?:=[^\]]*)?|size(?:=[^\]]*)?|url(?:=[^\]]*)?|e:[^\]]+)\]`)
	htmlTagRe = regexp.MustCompile(`(?is)<\s*(/?)\s*([a-z][a-z0-9-]*)([^>]*)>`)
	hrefRe    = regexp.MustCompile(`(?i)href\s*=\s*"([^"]*)"`)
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
// b/strong, i/em, u, s/strike/del, tg-spoiler/spoiler and a[href].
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
	for _, m := range htmlTagRe.FindAllStringSubmatchIndex(input, -1) {
		if m[0] > last {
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
		case "tg-spoiler", "spoiler":
			wireName = "blur"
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
	if last < len(input) {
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
