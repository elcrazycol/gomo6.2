package richmsg

import (
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

var (
	mdHeadingRe  = regexp.MustCompile(`^(#{1,6})\s+(.+)$`)
	mdHRRe       = regexp.MustCompile(`^\s*(?:---+|\*\*\*+|___+)\s*$`)
	mdULRe       = regexp.MustCompile(`^\s*[-*+]\s+(.*)$`)
	mdOLRe       = regexp.MustCompile(`^\s*\d+[.)]\s+(.*)$`)
	mdTaskRe     = regexp.MustCompile(`^\[([ xX])\]\s+(.*)$`)
	mdImageRe    = regexp.MustCompile(`^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$`)
	mdTableSepRe = regexp.MustCompile(`^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$`)
	mdButtonsRe  = regexp.MustCompile(`(?s)<tg-button-row\b[^>]*>.*?</tg-button-row>`)
	// Canonical rich HTML uses <g6-*>; legacy <tg-*> stays accepted as an alias.
	g6TagAliasRe = regexp.MustCompile(`(?i)<\s*(/?)\s*g6-`)
)

// normalizeG6Tags rewrites canonical <g6-*> rich HTML tags to the internal
// <tg-*> parser names (legacy <tg-*> input is accepted as an alias).
func normalizeG6Tags(src string) string {
	return g6TagAliasRe.ReplaceAllString(src, "<${1}tg-")
}

// FromMarkdown compiles the simplified rich Markdown subset into blocks.
// Supported: headings, paragraphs, lists/task lists, blockquotes, fenced code,
// dividers, pipe tables, images/galleries, typical inline marks, custom emoji
// ![👍](g6://emoji?id=<uuid>) / [e:<id>], and raw <g6-button-row> HTML rows (legacy <tg-*> aliases accepted).
func FromMarkdown(src string) (*Message, error) {
	src = normalizeG6Tags(src)
	if strings.TrimSpace(src) == "" {
		return nil, errors.New("markdown is empty")
	}
	lines := strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n")
	blocks := make([]Block, 0)
	for i := 0; i < len(lines); {
		line := lines[i]
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			i++
			continue
		}
		// Raw button rows embedded in Markdown (their own line, optionally indented).
		if strings.HasPrefix(trimmed, "<tg-button-row") {
			joined := strings.TrimLeft(strings.Join(lines[i:], "\n"), " \t")
			loc := mdButtonsRe.FindStringIndex(joined)
			if loc == nil || loc[0] != 0 {
				return nil, errors.New("unclosed g6-button-row")
			}
			fragment := joined[:loc[1]]
			row, err := parseHTMLButtonRow(fragment)
			if err != nil {
				return nil, err
			}
			blocks = append(blocks, row)
			consumed := strings.Count(fragment, "\n") + 1
			i += consumed
			continue
		}
		// Fenced code block.
		if strings.HasPrefix(trimmed, "```") {
			lang := strings.TrimSpace(strings.TrimPrefix(trimmed, "```"))
			var code []string
			j := i + 1
			closed := false
			for ; j < len(lines); j++ {
				if strings.TrimSpace(lines[j]) == "```" {
					closed = true
					break
				}
				code = append(code, lines[j])
			}
			if !closed {
				return nil, errors.New("unclosed code block")
			}
			blocks = append(blocks, Block{Type: "code", Language: lang, Text: strings.Join(code, "\n")})
			i = j + 1
			continue
		}
		if strings.HasPrefix(trimmed, "$$") && strings.HasSuffix(trimmed, "$$") && len(trimmed) > 4 {
			blocks = append(blocks, Block{Type: "code", Language: "math", Text: strings.TrimSpace(trimmed[2 : len(trimmed)-2])})
			i++
			continue
		}
		if mdHeadingRe.MatchString(trimmed) {
			m := mdHeadingRe.FindStringSubmatch(trimmed)
			blocks = append(blocks, Block{Type: "heading", Level: len(m[1]), Text: expandInlineHTML(m[2])})
			i++
			continue
		}
		if mdHRRe.MatchString(trimmed) {
			blocks = append(blocks, Block{Type: "divider"})
			i++
			continue
		}
		if strings.HasPrefix(trimmed, ">") {
			var quoteLines []string
			j := i
			for ; j < len(lines); j++ {
				t := strings.TrimSpace(lines[j])
				if !strings.HasPrefix(t, ">") {
					break
				}
				quoteLines = append(quoteLines, strings.TrimSpace(strings.TrimPrefix(t, ">")))
			}
			text := strings.Join(quoteLines, "[br]")
			blocks = append(blocks, Block{Type: "quote", Text: expandInlineHTML(text)})
			i = j
			continue
		}
		if mdULRe.MatchString(line) || mdOLRe.MatchString(line) {
			ordered := mdOLRe.MatchString(line)
			re := mdULRe
			if ordered {
				re = mdOLRe
			}
			var items []ListItem
			j := i
			for ; j < len(lines); j++ {
				m := re.FindStringSubmatch(lines[j])
				if m == nil {
					break
				}
				itemText := m[1]
				var checked *bool
				if tm := mdTaskRe.FindStringSubmatch(itemText); tm != nil {
					v := strings.EqualFold(tm[1], "x")
					checked = &v
					itemText = tm[2]
				}
				items = append(items, ListItem{Text: expandInlineHTML(itemText), Checked: checked})
			}
			blocks = append(blocks, Block{Type: "list", Ordered: ordered, Items: items})
			i = j
			continue
		}
		// Pipe table.
		if i+1 < len(lines) && strings.Contains(line, "|") && mdTableSepRe.MatchString(lines[i+1]) {
			header := splitTableRow(line)
			var rows [][]string
			j := i + 2
			for ; j < len(lines); j++ {
				if strings.TrimSpace(lines[j]) == "" || !strings.Contains(lines[j], "|") {
					break
				}
				cells := splitTableRow(lines[j])
				for k := range cells {
					cells[k] = expandInlineHTML(cells[k])
				}
				rows = append(rows, cells)
			}
			for k := range header {
				header[k] = expandInlineHTML(header[k])
			}
			blocks = append(blocks, Block{Type: "table", Header: header, Rows: rows})
			i = j
			continue
		}
		// Standalone image lines; consecutive images become a gallery.
		if mdImageRe.MatchString(line) {
			var images []Image
			j := i
			for ; j < len(lines); j++ {
				m := mdImageRe.FindStringSubmatch(lines[j])
				if m == nil {
					break
				}
				caption := m[3]
				if caption == "" {
					caption = m[1]
				}
				images = append(images, Image{URL: strings.TrimSpace(m[2]), Caption: expandInlineHTML(caption)})
			}
			if len(images) == 1 {
				blocks = append(blocks, Block{Type: "image", URL: images[0].URL, Caption: images[0].Caption})
			} else {
				blocks = append(blocks, Block{Type: "gallery", Images: images})
			}
			i = j
			continue
		}
		// Paragraph: collect until a blank line or the start of another block.
		para := []string{line}
		j := i + 1
		for ; j < len(lines); j++ {
			t := strings.TrimSpace(lines[j])
			if t == "" || strings.HasPrefix(t, "```") || strings.HasPrefix(t, ">") ||
				mdHeadingRe.MatchString(t) || mdHRRe.MatchString(t) || mdULRe.MatchString(lines[j]) ||
				mdOLRe.MatchString(lines[j]) || mdImageRe.MatchString(lines[j]) ||
				(j+1 < len(lines) && strings.Contains(lines[j], "|") && mdTableSepRe.MatchString(lines[j+1])) ||
				strings.HasPrefix(t, "<tg-button-row") {
				break
			}
			para = append(para, strings.TrimSpace(lines[j]))
			j++
		}
		_ = j
		blocks = append(blocks, Block{Type: "paragraph", Text: expandInlineHTML(strings.Join(para, "[br]"))})
		i = j
	}
	if len(blocks) == 0 {
		return nil, errors.New("markdown is empty")
	}
	msg := &Message{Version: Version, Blocks: blocks}
	if err := ValidateMessage(msg); err != nil {
		return nil, err
	}
	return msg, nil
}

func splitTableRow(line string) []string {
	t := strings.TrimSpace(line)
	t = strings.TrimPrefix(t, "|")
	t = strings.TrimSuffix(t, "|")
	raw := strings.Split(t, "|")
	cells := make([]string, 0, len(raw))
	for _, cell := range raw {
		cells = append(cells, strings.TrimSpace(cell))
	}
	return cells
}

var (
	inlineTagRe   = regexp.MustCompile(`(?i)<\s*(/?)\s*(b|strong|i|em|u|ins|s|strike|del|code|mark|sub|sup|tg-spoiler|spoiler)\s*>`)
	inlineBRRe    = regexp.MustCompile(`(?i)<\s*br\s*/?\s*>`)
	inlineEmojiRe = regexp.MustCompile(`(?is)<tg-emoji\b[^>]*emoji-id\s*=\s*"([A-Za-z0-9_-]+)"[^>]*>.*?</tg-emoji>`)
)

func expandInlineHTML(s string) string {
	s = inlineEmojiRe.ReplaceAllString(s, "[e:$1]")
	s = inlineBRRe.ReplaceAllString(s, "[br]")
	s = inlineTagRe.ReplaceAllStringFunc(s, func(tag string) string {
		m := inlineTagRe.FindStringSubmatch(tag)
		closing := m[1] == "/"
		name := strings.ToLower(m[2])
		wire := map[string]string{
			"b": "b", "strong": "b",
			"i": "i", "em": "i",
			"u": "u", "ins": "u",
			"s": "s", "strike": "s", "del": "s",
			"code": "code", "mark": "mark",
			"sub": "sub", "sup": "sup",
			"tg-spoiler": "blur", "spoiler": "blur",
		}[name]
		if wire == "" {
			return tag
		}
		if closing {
			return "[/" + wire + "]"
		}
		return "[" + wire + "]"
	})
	// Restore inline markdown over expanded tags by parsing segments; wire tags
	// produced above already use brackets and are preserved by the inline scanner.
	return parseInlineMarkdown(s)
}

func parseInlineMarkdown(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		// Preserve existing wire tokens ([e:id], [b], etc.).
		if s[i] == '[' && i+2 < len(s) && s[i+1] == 'e' && s[i+2] == ':' {
			if end := strings.IndexByte(s[i:], ']'); end >= 0 {
				b.WriteString(s[i : i+end+1])
				i += end + 1
				continue
			}
		}
		// Inline code.
		if s[i] == '`' {
			if end := strings.IndexByte(s[i+1:], '`'); end >= 0 {
				b.WriteString("[code]" + s[i+1:i+1+end] + "[/code]")
				i += end + 2
				continue
			}
		}
		// Markdown image / custom emoji / link.
		if s[i] == '!' && i+1 < len(s) && s[i+1] == '[' {
			if text, target, next, ok := parseMarkdownLink(s, i+1); ok {
				if id, ok := customEmojiRefID(target); ok {
					if customEmojiIDRe.MatchString(id) {
						b.WriteString("[e:" + id + "]")
					} else {
						b.WriteString(text)
					}
				} else if safeInlineURL(target) {
					label := text
					if label == "" {
						label = target
					}
					b.WriteString("[url=" + target + "]" + parseInlineMarkdown(label) + "[/url]")
				} else {
					b.WriteString(s[i:next])
				}
				i = next
				continue
			}
		}
		if s[i] == '[' {
			if text, target, next, ok := parseMarkdownLink(s, i); ok {
				if id, ok := customEmojiRefID(target); ok {
					if customEmojiIDRe.MatchString(id) {
						b.WriteString("[e:" + id + "]")
						i = next
						continue
					}
				} else if safeInlineURL(target) {
					b.WriteString("[url=" + target + "]" + parseInlineMarkdown(text) + "[/url]")
					i = next
					continue
				}
				b.WriteString(s[i:next])
				i = next
				continue
			}
		}
		// Paired inline delimiters.
		matched := false
		for _, pair := range []struct{ open, close, tag string }{
			{"**", "**", "b"}, {"__", "__", "b"},
			{"~~", "~~", "s"}, {"==", "==", "mark"}, {"||", "||", "blur"},
			{"*", "*", "i"}, {"_", "_", "i"},
		} {
			if !strings.HasPrefix(s[i:], pair.open) {
				continue
			}
			rest := s[i+len(pair.open):]
			end := strings.Index(rest, pair.close)
			if end <= 0 {
				continue
			}
			inner := rest[:end]
			if strings.ContainsAny(inner, "\n") {
				continue
			}
			b.WriteString("[" + pair.tag + "]")
			b.WriteString(parseInlineMarkdown(inner))
			b.WriteString("[/" + pair.tag + "]")
			i += len(pair.open) + end + len(pair.close)
			matched = true
			break
		}
		if matched {
			continue
		}
		_, size := utf8.DecodeRuneInString(s[i:])
		if size == 0 {
			size = 1
		}
		b.WriteString(s[i : i+size])
		i += size
	}
	return b.String()
}

func parseMarkdownLink(s string, start int) (text, target string, next int, ok bool) {
	if start >= len(s) || s[start] != '[' {
		return "", "", start, false
	}
	endText := strings.IndexByte(s[start+1:], ']')
	if endText < 0 {
		return "", "", start, false
	}
	textEnd := start + 1 + endText
	if textEnd+1 >= len(s) || s[textEnd+1] != '(' {
		return "", "", start, false
	}
	rest := s[textEnd+2:]
	endURL := strings.IndexByte(rest, ')')
	if endURL < 0 {
		return "", "", start, false
	}
	target = strings.TrimSpace(rest[:endURL])
	if strings.HasPrefix(target, "<") && strings.HasSuffix(target, ">") {
		target = strings.Trim(target, "<>")
	}
	return s[start+1 : textEnd], target, textEnd + 2 + endURL + 1, true
}

func safeInlineURL(raw string) bool {
	lower := strings.ToLower(raw)
	if !(strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://") ||
		strings.HasPrefix(lower, "mailto:") || strings.HasPrefix(lower, "tel:")) {
		return false
	}
	return !strings.ContainsAny(raw, "[]\r\n ")
}

// customEmojiRefID extracts the emoji id from g6://emoji?id=<id> (also accepts
// legacy gomo6:// and tg:// prefixes).
func customEmojiRefID(target string) (string, bool) {
	for _, prefix := range []string{"g6://emoji?id=", "gomo6://emoji?id=", "tg://emoji?id="} {
		if strings.HasPrefix(target, prefix) {
			return strings.TrimPrefix(target, prefix), true
		}
	}
	return "", false
}
