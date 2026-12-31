package bots

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestValidateInlineResultsNormalizesArticles(t *testing.T) {
	raw := json.RawMessage(`[
		{
			"type": "article",
			"id": "a1",
			"title": "  Echo  ",
			"description": "desc",
			"input_message_content": {"message_text": "<b>Привет</b>", "parse_mode": "HTML"},
			"reply_markup": {"inline_keyboard": [[{"text": "Go", "callback_data": "go"}]]}
		}
	]`)
	out, err := ValidateInlineResults(raw)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	var results []InlineQueryResult
	if err := json.Unmarshal(out, &results); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	if results[0].Title != "Echo" {
		t.Fatalf("title not trimmed: %q", results[0].Title)
	}
	if results[0].InputMessageContent.MessageText != "[b]Привет[/b]" {
		t.Fatalf("message text not converted: %q", results[0].InputMessageContent.MessageText)
	}
	if len(results[0].ReplyMarkup) == 0 {
		t.Fatal("expected reply_markup to be preserved")
	}
}

func TestValidateInlineResultsAcceptsEncodedString(t *testing.T) {
	encoded, _ := json.Marshal(`[{"type":"article","id":"a1","title":"T","input_message_content":{"message_text":"hello"}}]`)
	out, err := ValidateInlineResults(encoded)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !strings.Contains(string(out), `"title":"T"`) {
		t.Fatalf("unexpected output: %s", out)
	}
}

func TestValidateInlineResultsRejectsInvalid(t *testing.T) {
	cases := map[string]string{
		"empty id":     `[{"type":"article","id":"","title":"T","input_message_content":{"message_text":"x"}}]`,
		"duplicate id": `[{"type":"article","id":"a","title":"T","input_message_content":{"message_text":"x"}},{"type":"article","id":"a","title":"T2","input_message_content":{"message_text":"y"}}]`,
		"bad type":     `[{"type":"photo","id":"a","title":"T","input_message_content":{"message_text":"x"}}]`,
		"empty text":   `[{"type":"article","id":"a","title":"T","input_message_content":{"message_text":"   "}}]`,
		"bad thumb":    `[{"type":"article","id":"a","title":"T","thumb_url":"javascript:alert(1)","input_message_content":{"message_text":"x"}}]`,
	}
	for name, raw := range cases {
		if _, err := ValidateInlineResults(json.RawMessage(raw)); err == nil {
			t.Fatalf("%s: expected error", name)
		}
	}
}

func TestValidateInlineResultsCapsAt50(t *testing.T) {
	items := make([]map[string]any, 0, 51)
	for i := 0; i < 51; i++ {
		items = append(items, map[string]any{
			"type": "article", "id": strings.Repeat("a", 1) + string(rune('A'+i%26)) + string(rune('a'+i/26)),
			"title":                 "T",
			"input_message_content": map[string]any{"message_text": "x"},
		})
	}
	raw, _ := json.Marshal(items)
	if _, err := ValidateInlineResults(raw); err == nil {
		t.Fatal("expected error for >50 results")
	}
}

func TestValidateInlineResultsV2Types(t *testing.T) {
	raw := json.RawMessage(`[
		{"type":"rich","id":"r1","title":"Rich","input_message_content":{"rich_message":{"blocks":[{"type":"paragraph","text":"Привет"}]}}},
		{"type":"photo","id":"p1","photo_url":"https://example.com/a.jpg","caption":"cap"},
		{"type":"video","id":"v1","video_url":"https://example.com/a.mp4"},
		{"type":"document","id":"d1","document_url":"https://example.com/a.pdf","title":"PDF"},
		{"type":"sticker","id":"s1","sticker":"55555555-5555-5555-5555-555555555555","title":"Стикер"}
	]`)
	out, err := ValidateInlineResults(raw)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	var results []InlineQueryResult
	if err := json.Unmarshal(out, &results); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(results) != 5 {
		t.Fatalf("expected 5 results, got %d", len(results))
	}
	if results[0].Type != "rich" || len(results[0].InputMessageContent.RichMessage) == 0 {
		t.Fatalf("rich result: %#v", results[0])
	}
	if results[1].PhotoURL != "https://example.com/a.jpg" || results[1].ThumbURL != "https://example.com/a.jpg" || results[1].Caption != "cap" {
		t.Fatalf("photo result: %#v", results[1])
	}
	if results[2].Title != "Видео" || results[3].Title != "PDF" || results[4].Sticker == "" {
		t.Fatalf("media result normalization: %#v", results)
	}
	bad := []string{
		`[{"type":"photo","id":"p1","photo_url":"javascript:alert(1)"}]`,
		`[{"type":"rich","id":"r1","title":"R"}]`,
		`[{"type":"sticker","id":"s1","title":"S"}]`,
		`[{"type":"QR","id":"q1","title":"Q"}]`,
	}
	for _, raw := range bad {
		if _, err := ValidateInlineResults(json.RawMessage(raw)); err == nil {
			t.Fatalf("expected invalid inline results: %s", raw)
		}
	}
}
