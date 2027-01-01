// Package richmsg is the simplified Gomo6 rich-message format for bots:
// structured posts with headings, lists, quotes, code, tables, images/galleries
// and buttons inside the message body. Canonical JSON is stored encrypted as
// the message content with type "rich"; bot API inputs (markdown/html/blocks)
// are compiled into the same canonical schema.
package richmsg

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/gomo6/backend/internal/webapp"
)

const (
	Version = 1

	MaxBlocks        = 100
	MaxTextRunes     = 12000
	MaxMedia         = 24
	MaxButtonsPerRow = 8
	MaxButtonsTotal  = 40
	MaxTableColumns  = 8
	MaxTableRows     = 50
	MaxCallbackData  = 64
	MaxButtonText    = 64
	MaxCopyText      = 256
	MaxURL           = 2048
	MaxHeadingLevel  = 6
	MaxDocNameRunes  = 128
	MaxDocMimeRunes  = 100
)

// Message is the canonical stored rich-message document.
type Message struct {
	Version int     `json:"v"`
	Blocks  []Block `json:"blocks"`
}

// Block is one rich-message block. Only fields relevant to Type are used.
type Block struct {
	Type     string     `json:"type"`
	Level    int        `json:"level,omitempty"`
	Text     string     `json:"text,omitempty"`
	Ordered  bool       `json:"ordered,omitempty"`
	Items    []ListItem `json:"items,omitempty"`
	Author   string     `json:"author,omitempty"`
	Language string     `json:"language,omitempty"`
	URL      string     `json:"url,omitempty"`
	Caption  string     `json:"caption,omitempty"`
	Credit   string     `json:"credit,omitempty"`
	Images   []Image    `json:"images,omitempty"`
	Header   []string   `json:"header,omitempty"`
	Rows     [][]string `json:"rows,omitempty"`
	Align    string     `json:"align,omitempty"`
	Buttons  []Button   `json:"buttons,omitempty"`
	Name     string     `json:"name,omitempty"`
	Mime     string     `json:"mime,omitempty"`
	Size     int64      `json:"size,omitempty"`
}

type ListItem struct {
	Text    string `json:"text"`
	Checked *bool  `json:"checked,omitempty"`
}

type Image struct {
	URL     string `json:"url"`
	Caption string `json:"caption,omitempty"`
	Credit  string `json:"credit,omitempty"`
}

type Button struct {
	Text              string       `json:"text"`
	URL               string       `json:"url,omitempty"`
	CallbackData      string       `json:"callback_data,omitempty"`
	DropsPaymentID    string       `json:"drops_payment_id,omitempty"`
	WebApp            *webapp.Info `json:"web_app,omitempty"`
	CopyText          string       `json:"copy_text,omitempty"`
	SwitchInlineQuery string       `json:"switch_inline_query,omitempty"`
	Style             string       `json:"style,omitempty"`
	Disabled          bool         `json:"disabled,omitempty"`
}

// Input is the Bot API InputRichMessage shape: exactly one of markdown/html/blocks.
type Input struct {
	Markdown string          `json:"markdown"`
	HTML     string          `json:"html"`
	Blocks   json.RawMessage `json:"blocks"`
}

// CompileInput compiles a Bot API InputRichMessage JSON object into canonical
// rich-message JSON (the string stored as message content).
func CompileInput(raw json.RawMessage) (string, error) {
	if len(raw) == 0 || strings.TrimSpace(string(raw)) == "null" {
		return "", errors.New("rich_message is required")
	}
	var in Input
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", errors.New("invalid rich_message")
	}
	var payloadRaw []byte
	switch {
	case strings.TrimSpace(in.Markdown) != "":
		if len(in.Blocks) > 0 && strings.TrimSpace(string(in.Blocks)) != "null" {
			return "", errors.New("exactly one of markdown, html, blocks is allowed")
		}
		if strings.TrimSpace(in.HTML) != "" {
			return "", errors.New("exactly one of markdown, html, blocks is allowed")
		}
		msg, err := FromMarkdown(in.Markdown)
		if err != nil {
			return "", err
		}
		payloadRaw, err = json.Marshal(msg)
		if err != nil {
			return "", err
		}
	case strings.TrimSpace(in.HTML) != "":
		if len(in.Blocks) > 0 && strings.TrimSpace(string(in.Blocks)) != "null" {
			return "", errors.New("exactly one of markdown, html, blocks is allowed")
		}
		msg, err := FromHTML(in.HTML)
		if err != nil {
			return "", err
		}
		payloadRaw, err = json.Marshal(msg)
		if err != nil {
			return "", err
		}
	case len(in.Blocks) > 0 && strings.TrimSpace(string(in.Blocks)) != "null":
		var msg Message
		trimmed := strings.TrimSpace(string(in.Blocks))
		if strings.HasPrefix(trimmed, "[") {
			if err := json.Unmarshal(in.Blocks, &msg.Blocks); err != nil {
				return "", errors.New("invalid rich_message.blocks")
			}
			msg.Version = Version
		} else if err := json.Unmarshal(in.Blocks, &msg); err != nil {
			return "", errors.New("invalid rich_message.blocks")
		}
		if msg.Version == 0 {
			msg.Version = Version
		}
		msg.Version = Version
		if err := ValidateMessage(&msg); err != nil {
			return "", err
		}
		encoded, err := json.Marshal(&msg)
		if err != nil {
			return "", err
		}
		payloadRaw = encoded
	default:
		return "", errors.New("one of markdown, html, blocks is required")
	}
	msg, err := Decode(string(payloadRaw))
	if err != nil {
		return "", err
	}
	if err := ValidateMessage(msg); err != nil {
		return "", err
	}
	return string(payloadRaw), nil
}

// Decode parses canonical rich-message JSON and validates it.
func Decode(content string) (*Message, error) {
	if strings.TrimSpace(content) == "" || content[0] != '{' {
		return nil, errors.New("not a rich message")
	}
	var msg Message
	dec := json.NewDecoder(strings.NewReader(content))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&msg); err != nil {
		return nil, errors.New("invalid rich message")
	}
	if msg.Version == 0 {
		msg.Version = Version
	}
	if msg.Version != Version {
		return nil, fmt.Errorf("unsupported rich message version %d", msg.Version)
	}
	if len(msg.Blocks) == 0 {
		return nil, errors.New("rich message has no blocks")
	}
	return &msg, nil
}

// PlainTextFromContent returns a readable fallback/preview string for canonical
// rich-message content, or "" when content is not a rich message.
func PlainTextFromContent(content string) string {
	msg, err := Decode(content)
	if err != nil {
		return ""
	}
	return PlainText(msg)
}

// PlainText extracts compact plain text for previews, pushes and bot fallbacks.
func PlainText(msg *Message) string {
	if msg == nil {
		return ""
	}
	parts := make([]string, 0, len(msg.Blocks))
	for _, b := range msg.Blocks {
		switch b.Type {
		case "heading", "paragraph":
			if t := wirePlain(b.Text); t != "" {
				parts = append(parts, t)
			}
		case "quote":
			if t := wirePlain(b.Text); t != "" {
				parts = append(parts, t)
			}
		case "list":
			for _, it := range b.Items {
				if t := wirePlain(it.Text); t != "" {
					parts = append(parts, t)
				}
			}
		case "code":
			if t := strings.TrimSpace(b.Text); t != "" {
				parts = append(parts, t)
			}
		case "thinking":
			if t := strings.TrimSpace(b.Text); t != "" {
				parts = append(parts, t)
			}
		case "image":
			if b.Caption != "" {
				if t := wirePlain(b.Caption); t != "" {
					parts = append(parts, t)
				}
			}
		case "gallery":
			for _, im := range b.Images {
				if im.Caption != "" {
					if t := wirePlain(im.Caption); t != "" {
						parts = append(parts, t)
					}
				}
			}
		case "document":
			if t := wirePlain(b.Name); t != "" {
				parts = append(parts, t)
			}
			if t := wirePlain(b.Caption); t != "" {
				parts = append(parts, t)
			}
			if t := wirePlain(b.Credit); t != "" {
				parts = append(parts, t)
			}
		case "table":
			for _, row := range b.Rows {
				for _, cell := range row {
					if t := wirePlain(cell); t != "" {
						parts = append(parts, t)
					}
				}
			}
		case "buttons":
			for _, btn := range b.Buttons {
				if t := wirePlain(btn.Text); t != "" {
					parts = append(parts, t)
				}
			}
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return strings.Join(parts, " ")
}

var customEmojiIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

var wireTagForPlainRe = regexp.MustCompile(`\[/?(?:b|i|u|s|spoiler|blur|mark|code|sub|sup|col(?:=[^\]]*)?|size(?:=[^\]]*)?|url(?:=[^\]]*)?|e:[^\]]+)\]`)

func wirePlain(s string) string {
	s = wireTagForPlainRe.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

// CollectCallbackData returns every callback_data button id in the message.
func CollectCallbackData(content string) map[string]bool {
	out := map[string]bool{}
	msg, err := Decode(content)
	if err != nil {
		return out
	}
	for _, b := range msg.Blocks {
		if b.Type != "buttons" {
			continue
		}
		for _, btn := range b.Buttons {
			if btn.CallbackData != "" {
				out[btn.CallbackData] = true
			}
		}
	}
	return out
}

// ValidateMessage enforces schema, size and URL/callback rules.
func ValidateMessage(msg *Message) error {
	if msg == nil {
		return errors.New("rich message is required")
	}
	if len(msg.Blocks) == 0 {
		return errors.New("rich message has no blocks")
	}
	if len(msg.Blocks) > MaxBlocks {
		return fmt.Errorf("rich message exceeds %d blocks", MaxBlocks)
	}
	textTotal := 0
	addText := func(s string) error {
		textTotal += len([]rune(wirePlain(s)))
		if textTotal > MaxTextRunes {
			return fmt.Errorf("rich message text exceeds %d characters", MaxTextRunes)
		}
		return nil
	}
	mediaCount := 0
	buttonsTotal := 0
	for i := range msg.Blocks {
		b := &msg.Blocks[i]
		b.Type = strings.ToLower(strings.TrimSpace(b.Type))
		if b.Type == "" {
			b.Type = "paragraph"
		}
		switch b.Type {
		case "heading":
			if b.Level < 1 || b.Level > MaxHeadingLevel {
				b.Level = 2
			}
			if strings.TrimSpace(b.Text) == "" {
				return fmt.Errorf("block %d: heading text is required", i)
			}
			if err := addText(b.Text); err != nil {
				return err
			}
		case "paragraph":
			if strings.TrimSpace(b.Text) == "" {
				return fmt.Errorf("block %d: paragraph text is required", i)
			}
			if err := addText(b.Text); err != nil {
				return err
			}
		case "list":
			if len(b.Items) == 0 {
				return fmt.Errorf("block %d: list needs at least one item", i)
			}
			for j := range b.Items {
				if strings.TrimSpace(b.Items[j].Text) == "" {
					return fmt.Errorf("block %d item %d: text is required", i, j)
				}
				if err := addText(b.Items[j].Text); err != nil {
					return err
				}
			}
		case "quote":
			if strings.TrimSpace(b.Text) == "" {
				return fmt.Errorf("block %d: quote text is required", i)
			}
			if err := addText(b.Text); err != nil {
				return err
			}
			if err := addText(b.Author); err != nil {
				return err
			}
		case "code":
			if strings.TrimSpace(b.Text) == "" {
				return fmt.Errorf("block %d: code text is required", i)
			}
			if err := addText(b.Text); err != nil {
				return err
			}
			if len([]rune(b.Language)) > 32 {
				return fmt.Errorf("block %d: code language is too long", i)
			}
		case "thinking":
			if err := addText(b.Text); err != nil {
				return err
			}
		case "divider":
		case "image":
			mediaCount++
			if err := validateMediaURL(b.URL); err != nil {
				return fmt.Errorf("block %d: %w", i, err)
			}
			if err := addText(b.Caption); err != nil {
				return err
			}
			if err := addText(b.Credit); err != nil {
				return err
			}
		case "document":
			mediaCount++
			if err := validateDocumentURL(b.URL); err != nil {
				return fmt.Errorf("block %d: %w", i, err)
			}
			b.Name = strings.TrimSpace(b.Name)
			if len([]rune(b.Name)) > MaxDocNameRunes {
				return fmt.Errorf("block %d: document name is too long", i)
			}
			b.Mime = strings.TrimSpace(b.Mime)
			if len([]rune(b.Mime)) > MaxDocMimeRunes {
				return fmt.Errorf("block %d: document mime is too long", i)
			}
			if b.Size < 0 {
				return fmt.Errorf("block %d: document size must be non-negative", i)
			}
			if err := addText(b.Caption); err != nil {
				return err
			}
			if err := addText(b.Credit); err != nil {
				return err
			}
		case "gallery":
			if len(b.Images) == 0 {
				return fmt.Errorf("block %d: gallery needs at least one image", i)
			}
			mediaCount += len(b.Images)
			for j := range b.Images {
				if err := validateMediaURL(b.Images[j].URL); err != nil {
					return fmt.Errorf("block %d image %d: %w", i, j, err)
				}
				if err := addText(b.Images[j].Caption); err != nil {
					return err
				}
				if err := addText(b.Images[j].Credit); err != nil {
					return err
				}
			}
		case "table":
			if len(b.Header) > MaxTableColumns || len(b.Rows) > MaxTableRows {
				return fmt.Errorf("block %d: table is too large (max %d columns, %d rows)", i, MaxTableColumns, MaxTableRows)
			}
			cols := len(b.Header)
			if cols == 0 && len(b.Rows) > 0 {
				cols = len(b.Rows[0])
			}
			if cols == 0 || cols > MaxTableColumns {
				return fmt.Errorf("block %d: table must have 1..%d columns", i, MaxTableColumns)
			}
			if len(b.Header) > 0 && len(b.Header) != cols {
				return fmt.Errorf("block %d: inconsistent table header", i)
			}
			for j := range b.Header {
				if err := addText(b.Header[j]); err != nil {
					return err
				}
			}
			for j := range b.Rows {
				if len(b.Rows[j]) != cols {
					return fmt.Errorf("block %d: inconsistent table row", i)
				}
				for k := range b.Rows[j] {
					if err := addText(b.Rows[j][k]); err != nil {
						return err
					}
				}
			}
		case "buttons":
			if len(b.Buttons) == 0 {
				return fmt.Errorf("block %d: buttons block needs at least one button", i)
			}
			if len(b.Buttons) > MaxButtonsPerRow {
				return fmt.Errorf("block %d: at most %d buttons per row", i, MaxButtonsPerRow)
			}
			b.Align = strings.ToLower(strings.TrimSpace(b.Align))
			if b.Align == "" {
				b.Align = "left"
			}
			if b.Align != "left" && b.Align != "center" && b.Align != "right" {
				return fmt.Errorf("block %d: invalid button alignment %q", i, b.Align)
			}
			buttonsTotal += len(b.Buttons)
			if buttonsTotal > MaxButtonsTotal {
				return fmt.Errorf("rich message exceeds %d buttons", MaxButtonsTotal)
			}
			for j := range b.Buttons {
				if err := validateButton(&b.Buttons[j]); err != nil {
					return fmt.Errorf("block %d button %d: %w", i, j, err)
				}
				if err := addText(b.Buttons[j].Text); err != nil {
					return err
				}
			}
		default:
			return fmt.Errorf("block %d: unsupported block type %q", i, b.Type)
		}
	}
	if mediaCount > MaxMedia {
		return fmt.Errorf("rich message exceeds %d media attachments", MaxMedia)
	}
	return nil
}

func validateMediaURL(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return errors.New("image url is required")
	}
	if len(raw) > MaxURL {
		return errors.New("image url is too long")
	}
	if strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//") {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("image url must be http(s) or a root-relative storage path")
	}
	return nil
}

func validateDocumentURL(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return errors.New("document url is required")
	}
	if len(raw) > MaxURL {
		return errors.New("document url is too long")
	}
	if strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//") {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("document url must be http(s) or a root-relative storage path")
	}
	return nil
}

func validateButton(b *Button) error {
	b.Text = strings.TrimSpace(b.Text)
	if b.Text == "" || len([]rune(b.Text)) > MaxButtonText {
		return fmt.Errorf("button text must be 1..%d characters", MaxButtonText)
	}
	b.Style = strings.ToLower(strings.TrimSpace(b.Style))
	switch b.Style {
	case "", "primary", "success", "danger", "link":
	default:
		return fmt.Errorf("unsupported button style %q", b.Style)
	}
	if b.Disabled {
		b.URL = ""
		b.CallbackData = ""
		b.DropsPaymentID = ""
		b.WebApp = nil
		b.CopyText = ""
		b.SwitchInlineQuery = ""
		return nil
	}
	actions := 0
	if b.URL != "" {
		actions++
		if len(b.URL) > MaxURL {
			return errors.New("button url is too long")
		}
		if !strings.HasPrefix(b.URL, "/") || strings.HasPrefix(b.URL, "//") {
			u, err := url.Parse(b.URL)
			if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
				return errors.New("button url must be http(s) or a root-relative path")
			}
		}
	}
	if b.CallbackData != "" {
		actions++
		if len([]rune(b.CallbackData)) > MaxCallbackData {
			return fmt.Errorf("callback_data must be at most %d characters", MaxCallbackData)
		}
	}
	if b.DropsPaymentID != "" {
		actions++
		if len(b.DropsPaymentID) > 64 {
			return errors.New("drops_payment_id is too long")
		}
	}
	if b.WebApp != nil {
		actions++
		if err := webapp.ValidateURL(b.WebApp.URL); err != nil {
			return err
		}
		b.WebApp.URL = strings.TrimSpace(b.WebApp.URL)
	}
	if b.CopyText != "" {
		actions++
		if len([]rune(b.CopyText)) > MaxCopyText {
			return fmt.Errorf("copy_text must be at most %d characters", MaxCopyText)
		}
	}
	if b.SwitchInlineQuery != "" {
		actions++
		if len([]rune(b.SwitchInlineQuery)) > 256 {
			return errors.New("switch_inline_query is too long")
		}
	}
	if actions != 1 {
		return errors.New("button must have exactly one action (url, web_app, callback_data, drops_payment_id, copy_text or switch_inline_query)")
	}
	return nil
}
