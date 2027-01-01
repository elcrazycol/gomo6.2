package richmsg

import (
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/gomo6/backend/internal/webapp"
	"golang.org/x/net/html"
)

// FromHTML compiles the simplified rich HTML subset into blocks. Supported:
// headings, paragraphs, formatting/inline tags, lists/tasks, blockquotes,
// pre/code, hr, img/figure, g6-collage/g6-slideshow (images), tables and
// g6-button-row/g6-button inside the message body. Legacy <tg-*> tags are
// normalized to the canonical <g6-*> names before parsing.
func FromHTML(src string) (*Message, error) {
	src = normalizeG6Tags(src)
	if strings.TrimSpace(src) == "" {
		return nil, errors.New("html is empty")
	}
	doc, err := html.Parse(strings.NewReader(src))
	if err != nil {
		return nil, errors.New("invalid html")
	}
	body := findHTMLElement(doc, "body")
	if body == nil {
		body = doc
	}
	blocks, err := parseHTMLBlockNodes(body)
	if err != nil {
		return nil, err
	}
	if len(blocks) == 0 {
		return nil, errors.New("html is empty")
	}
	msg := &Message{Version: Version, Blocks: blocks}
	if err := ValidateMessage(msg); err != nil {
		return nil, err
	}
	return msg, nil
}

func findHTMLElement(n *html.Node, tag string) *html.Node {
	if n.Type == html.ElementNode && n.Data == tag {
		return n
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if found := findHTMLElement(c, tag); found != nil {
			return found
		}
	}
	return nil
}

func htmlAttr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if strings.EqualFold(a.Key, key) {
			return a.Val
		}
	}
	return ""
}

func isBlockTag(tag string) bool {
	switch tag {
	case "h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "section", "article", "header", "footer",
		"ul", "ol", "blockquote", "pre", "hr", "img", "figure", "tg-collage", "tg-slideshow",
		"table", "tg-button-row", "tg-thinking", "tg-document", "details":
		return true
	}
	return false
}

func parseHTMLBlockNodes(root *html.Node) ([]Block, error) {
	var blocks []Block
	var inline strings.Builder
	flushInline := func() error {
		text := strings.TrimSpace(normalizeInlineWhitespace(inline.String()))
		inline.Reset()
		if text == "" {
			return nil
		}
		blocks = append(blocks, Block{Type: "paragraph", Text: text})
		return nil
	}
	var walk func(parent *html.Node) error
	walk = func(parent *html.Node) error {
		for n := parent.FirstChild; n != nil; n = n.NextSibling {
			if n.Type == html.TextNode {
				inline.WriteString(normalizeInlineWhitespace(n.Data))
				continue
			}
			if n.Type != html.ElementNode {
				continue
			}
			tag := strings.ToLower(n.Data)
			if tag == "script" || tag == "style" || tag == "iframe" || tag == "object" || tag == "embed" {
				return fmt.Errorf("unsupported HTML tag <%s>", tag)
			}
			if !isBlockTag(tag) {
				part, err := htmlInlineNode(n)
				if err != nil {
					return err
				}
				inline.WriteString(part)
				continue
			}
			if err := flushInline(); err != nil {
				return err
			}
			switch tag {
			case "h1", "h2", "h3", "h4", "h5", "h6":
				level := int(tag[1] - '0')
				text, err := htmlInlineChildren(n)
				if err != nil {
					return err
				}
				text = strings.TrimSpace(text)
				if text != "" {
					blocks = append(blocks, Block{Type: "heading", Level: level, Text: text})
				}
			case "p", "div", "section", "article", "header", "footer":
				if hasBlockChild(n) {
					if err := walk(n); err != nil {
						return err
					}
				} else {
					text, err := htmlInlineChildren(n)
					if err != nil {
						return err
					}
					text = strings.TrimSpace(text)
					if text != "" {
						blocks = append(blocks, Block{Type: "paragraph", Text: text})
					}
				}
			case "ul", "ol":
				ordered := tag == "ol"
				var items []ListItem
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					if c.Type != html.ElementNode || strings.ToLower(c.Data) != "li" {
						continue
					}
					checked, textNode := listItemCheckbox(c)
					text, err := htmlInlineChildren(textNode)
					if err != nil {
						return err
					}
					text = strings.TrimSpace(text)
					if text == "" && checked == nil {
						continue
					}
					items = append(items, ListItem{Text: text, Checked: checked})
				}
				if len(items) > 0 {
					blocks = append(blocks, Block{Type: "list", Ordered: ordered, Items: items})
				}
			case "blockquote":
				var author string
				var textParts []string
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					if c.Type == html.ElementNode && strings.ToLower(c.Data) == "cite" {
						author = strings.TrimSpace(htmlTextContent(c))
						continue
					}
					part, err := htmlInlineNode(c)
					if err != nil {
						return err
					}
					textParts = append(textParts, part)
				}
				text := strings.TrimSpace(strings.Join(textParts, ""))
				if text != "" {
					blocks = append(blocks, Block{Type: "quote", Text: text, Author: author})
				}
			case "pre":
				lang := ""
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					if c.Type == html.ElementNode && strings.ToLower(c.Data) == "code" {
						class := htmlAttr(c, "class")
						for _, cls := range strings.Fields(class) {
							if strings.HasPrefix(cls, "language-") {
								lang = strings.TrimPrefix(cls, "language-")
								break
							}
						}
						break
					}
				}
				text := htmlRawText(n)
				text = strings.TrimSuffix(text, "\n")
				if strings.TrimSpace(text) != "" {
					blocks = append(blocks, Block{Type: "code", Language: lang, Text: text})
				}
			case "hr":
				blocks = append(blocks, Block{Type: "divider"})
			case "img":
				url := strings.TrimSpace(htmlAttr(n, "src"))
				if url == "" {
					return errors.New("img requires src")
				}
				blocks = append(blocks, Block{Type: "image", URL: url, Caption: expandInlineHTML(htmlAttr(n, "alt"))})
			case "figure":
				block, ok, err := parseHTMLFigure(n)
				if err != nil {
					return err
				}
				if ok {
					blocks = append(blocks, block)
				}
			case "tg-collage", "tg-slideshow":
				var images []Image
				var caption, credit string
				var grab func(*html.Node) error
				grab = func(node *html.Node) error {
					for c := node.FirstChild; c != nil; c = c.NextSibling {
						if c.Type != html.ElementNode {
							continue
						}
						switch strings.ToLower(c.Data) {
						case "img":
							url := strings.TrimSpace(htmlAttr(c, "src"))
							if url == "" {
								return errors.New("img requires src")
							}
							images = append(images, Image{URL: url})
						case "figcaption":
							caption = strings.TrimSpace(htmlTextContent(c))
							if cite := findHTMLElement(c, "cite"); cite != nil {
								credit = strings.TrimSpace(htmlTextContent(cite))
							}
						default:
							if err := grab(c); err != nil {
								return err
							}
						}
					}
					return nil
				}
				if err := grab(n); err != nil {
					return err
				}
				if len(images) == 0 {
					return fmt.Errorf("<%s> requires at least one <img>", tag)
				}
				for i := range images {
					if i == 0 {
						images[i].Caption = caption
						images[i].Credit = credit
					}
				}
				if len(images) == 1 {
					blocks = append(blocks, Block{Type: "image", URL: images[0].URL, Caption: caption, Credit: credit})
				} else {
					blocks = append(blocks, Block{Type: "gallery", Images: images})
				}
			case "tg-thinking":
				text, err := htmlInlineChildren(n)
				if err != nil {
					return err
				}
				blocks = append(blocks, Block{Type: "thinking", Text: strings.TrimSpace(text)})
			case "tg-document":
				src := strings.TrimSpace(htmlAttr(n, "src"))
				if src == "" {
					return errors.New("g6-document requires src")
				}
				name := strings.TrimSpace(htmlAttr(n, "name"))
				if name == "" {
					name = "Файл"
				}
				size, _ := strconv.ParseInt(strings.TrimSpace(htmlAttr(n, "size")), 10, 64)
				text, err := htmlInlineChildren(n)
				if err != nil {
					return err
				}
				caption := strings.TrimSpace(htmlAttr(n, "caption"))
				if text = strings.TrimSpace(text); text != "" {
					if caption != "" {
						caption = caption + " " + text
					} else {
						caption = text
					}
				}
				blocks = append(blocks, Block{
					Type:    "document",
					URL:     src,
					Name:    name,
					Mime:    strings.TrimSpace(htmlAttr(n, "mime")),
					Size:    size,
					Caption: caption,
					Credit:  strings.TrimSpace(htmlAttr(n, "credit")),
				})
			case "table":
				table, ok, err := parseHTMLTable(n)
				if err != nil {
					return err
				}
				if ok {
					blocks = append(blocks, table)
				}
			case "tg-button-row":
				row, err := parseHTMLButtonRowNode(n)
				if err != nil {
					return err
				}
				blocks = append(blocks, row)
			case "details":
				return errors.New("unsupported HTML tag <details>")
			}
		}
		return nil
	}
	if err := walk(root); err != nil {
		return nil, err
	}
	if err := flushInline(); err != nil {
		return nil, err
	}
	return blocks, nil
}

func hasBlockChild(n *html.Node) bool {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && isBlockTag(strings.ToLower(c.Data)) {
			return true
		}
	}
	return false
}

func listItemCheckbox(li *html.Node) (*bool, *html.Node) {
	for c := li.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && strings.ToLower(c.Data) == "input" {
			if strings.EqualFold(htmlAttr(c, "type"), "checkbox") {
				v := hasHTMLAttr(c, "checked")
				return &v, li
			}
		}
	}
	return nil, li
}

func hasHTMLAttr(n *html.Node, key string) bool {
	for _, a := range n.Attr {
		if strings.EqualFold(a.Key, key) {
			return true
		}
	}
	return false
}

func htmlInlineChildren(n *html.Node) (string, error) {
	var b strings.Builder
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		part, err := htmlInlineNode(c)
		if err != nil {
			return "", err
		}
		b.WriteString(part)
	}
	return b.String(), nil
}

func htmlInlineNode(n *html.Node) (string, error) {
	if n.Type == html.TextNode {
		return normalizeInlineWhitespace(n.Data), nil
	}
	if n.Type != html.ElementNode {
		return "", nil
	}
	tag := strings.ToLower(n.Data)
	if tag == "input" {
		// List checkboxes are represented by ListItem.Checked; never inline
		// their glyph into the item text (the client renders its own box).
		return "", nil
	}
	if tag == "br" {
		return "[br]", nil
	}
	if tag == "img" {
		return "", nil
	}
	children, err := htmlInlineChildren(n)
	if err != nil {
		return "", err
	}
	switch tag {
	case "b", "strong":
		return "[b]" + children + "[/b]", nil
	case "i", "em":
		return "[i]" + children + "[/i]", nil
	case "u", "ins":
		return "[u]" + children + "[/u]", nil
	case "s", "strike", "del":
		return "[s]" + children + "[/s]", nil
	case "code":
		return "[code]" + children + "[/code]", nil
	case "mark":
		return "[mark]" + children + "[/mark]", nil
	case "sub":
		return "[sub]" + children + "[/sub]", nil
	case "sup":
		return "[sup]" + children + "[/sup]", nil
	case "tg-spoiler", "spoiler":
		return "[blur]" + children + "[/blur]", nil
	case "tg-emoji":
		id := strings.TrimSpace(htmlAttr(n, "emoji-id"))
		if !customEmojiIDRe.MatchString(id) {
			return "", errors.New("g6-emoji requires a valid emoji-id")
		}
		return "[e:" + id + "]", nil
	case "tg-time":
		return children, nil
	case "a":
		href := strings.TrimSpace(htmlAttr(n, "href"))
		if safeInlineURL(href) {
			return "[url=" + href + "]" + children + "[/url]", nil
		}
		if strings.HasPrefix(href, "#") || href == "" {
			return children, nil
		}
		return "", errors.New("unsupported link href")
	case "span":
		classes := strings.ToLower(htmlAttr(n, "class"))
		if strings.Contains(classes, "tg-spoiler") || strings.Contains(classes, "g6-spoiler") {
			return "[blur]" + children + "[/blur]", nil
		}
		return children, nil
	case "small", "cite", "time":
		return children, nil
	case "script", "style", "iframe":
		return "", fmt.Errorf("unsupported HTML tag <%s>", tag)
	default:
		return children, nil
	}
}

func normalizeInlineWhitespace(s string) string {
	if s == "" {
		return ""
	}
	var b strings.Builder
	lastSpace := false
	for _, r := range s {
		if r == '\n' || r == '\r' || r == '\t' || r == ' ' {
			if !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
			}
			continue
		}
		b.WriteRune(r)
		lastSpace = false
	}
	return b.String()
}

func htmlTextContent(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(node *html.Node) {
		if node.Type == html.TextNode {
			b.WriteString(node.Data)
		}
		for c := node.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return normalizeInlineWhitespace(b.String())
}

func htmlRawText(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(node *html.Node) {
		if node.Type == html.TextNode {
			b.WriteString(node.Data)
		}
		for c := node.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return b.String()
}

func parseHTMLFigure(n *html.Node) (Block, bool, error) {
	var images []Image
	var caption, credit string
	var findCaption func(*html.Node)
	findCaption = func(node *html.Node) {
		for c := node.FirstChild; c != nil; c = c.NextSibling {
			if c.Type == html.ElementNode && strings.ToLower(c.Data) == "figcaption" {
				caption = strings.TrimSpace(htmlTextContent(c))
				if cite := findHTMLElement(c, "cite"); cite != nil {
					credit = strings.TrimSpace(htmlTextContent(cite))
					// Remove the cite text from caption so it is not duplicated.
					if credit != "" {
						caption = strings.TrimSpace(strings.ReplaceAll(caption, credit, ""))
					}
				}
				return
			}
			findCaption(c)
		}
	}
	var findImages func(*html.Node) error
	findImages = func(node *html.Node) error {
		for c := node.FirstChild; c != nil; c = c.NextSibling {
			if c.Type != html.ElementNode {
				continue
			}
			switch strings.ToLower(c.Data) {
			case "img":
				url := strings.TrimSpace(htmlAttr(c, "src"))
				if url == "" {
					return errors.New("img requires src")
				}
				images = append(images, Image{URL: url, Caption: expandInlineHTML(htmlAttr(c, "alt"))})
			case "figcaption":
				continue
			default:
				if err := findImages(c); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := findImages(n); err != nil {
		return Block{}, false, err
	}
	findCaption(n)
	if len(images) == 0 {
		return Block{}, false, nil
	}
	if len(images) == 1 {
		cap := caption
		if cap == "" {
			cap = images[0].Caption
		}
		return Block{Type: "image", URL: images[0].URL, Caption: cap, Credit: credit}, true, nil
	}
	for i := range images {
		if i == len(images)-1 && caption != "" {
			images[i].Caption = caption
			images[i].Credit = credit
		}
	}
	return Block{Type: "gallery", Images: images}, true, nil
}

func parseHTMLTable(n *html.Node) (Block, bool, error) {
	var header []string
	var rows [][]string
	var walkRows func(*html.Node) error
	walkRows = func(node *html.Node) error {
		for c := node.FirstChild; c != nil; c = c.NextSibling {
			if c.Type != html.ElementNode {
				continue
			}
			switch strings.ToLower(c.Data) {
			case "tr":
				var cells []string
				hasTH := false
				for cell := c.FirstChild; cell != nil; cell = cell.NextSibling {
					if cell.Type != html.ElementNode {
						continue
					}
					ct := strings.ToLower(cell.Data)
					if ct != "td" && ct != "th" {
						continue
					}
					if ct == "th" {
						hasTH = true
					}
					text, err := htmlInlineChildren(cell)
					if err != nil {
						return err
					}
					cells = append(cells, strings.TrimSpace(text))
				}
				if len(cells) == 0 {
					continue
				}
				if header == nil && hasTH {
					header = cells
				} else {
					rows = append(rows, cells)
				}
			case "thead", "tbody", "tfoot":
				if err := walkRows(c); err != nil {
					return err
				}
			case "caption":
				caption, err := htmlInlineChildren(c)
				if err != nil {
					return err
				}
				if strings.TrimSpace(caption) != "" {
					rows = append(rows, []string{strings.TrimSpace(caption)})
				}
			default:
				if err := walkRows(c); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := walkRows(n); err != nil {
		return Block{}, false, err
	}
	// A caption row can have a different width; drop it if inconsistent.
	if header == nil && len(rows) > 0 {
		// Promote first row to header for readability.
		header = rows[0]
		rows = rows[1:]
	}
	if len(header) == 0 && len(rows) == 0 {
		return Block{}, false, nil
	}
	cols := len(header)
	if cols == 0 {
		cols = len(rows[0])
	}
	if len(rows) > 0 && len(rows[len(rows)-1]) != cols && len(rows[len(rows)-1]) == 1 {
		rows = rows[:len(rows)-1]
	}
	return Block{Type: "table", Header: header, Rows: rows}, true, nil
}

func parseHTMLButtonRow(fragment string) (Block, error) {
	doc, err := html.Parse(strings.NewReader(fragment))
	if err != nil {
		return Block{}, errors.New("invalid button row")
	}
	row := findHTMLElement(doc, "tg-button-row")
	if row == nil {
		return Block{}, errors.New("g6-button-row is required")
	}
	return parseHTMLButtonRowNode(row)
}

func parseHTMLButtonRowNode(row *html.Node) (Block, error) {
	block := Block{Type: "buttons", Align: strings.ToLower(strings.TrimSpace(htmlAttr(row, "align")))}
	if block.Align == "" {
		block.Align = "left"
	}
	for c := row.FirstChild; c != nil; c = c.NextSibling {
		if c.Type != html.ElementNode || strings.ToLower(c.Data) != "tg-button" {
			continue
		}
		btn := Button{
			Text:  strings.TrimSpace(htmlTextContent(c)),
			Style: strings.ToLower(strings.TrimSpace(htmlAttr(c, "style"))),
		}
		typ := strings.ToLower(strings.TrimSpace(htmlAttr(c, "type")))
		if typ == "" {
			typ = "url"
		}
		switch typ {
		case "url":
			btn.URL = strings.TrimSpace(htmlAttr(c, "url"))
		case "web_app":
			btn.WebApp = &webapp.Info{URL: strings.TrimSpace(htmlAttr(c, "url"))}
		case "callback_data":
			btn.CallbackData = htmlAttr(c, "data")
		case "copy_text":
			btn.CopyText = htmlAttr(c, "text")
		case "switch_inline_query", "switch_inline_query_current_chat":
			btn.SwitchInlineQuery = htmlAttr(c, "query")
		case "disabled":
			btn.Disabled = true
		default:
			return Block{}, fmt.Errorf("unsupported g6-button type %q", typ)
		}
		block.Buttons = append(block.Buttons, btn)
	}
	if len(block.Buttons) == 0 {
		return Block{}, errors.New("g6-button-row requires at least one g6-button")
	}
	return block, nil
}
