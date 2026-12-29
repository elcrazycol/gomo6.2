// Package notify formats messenger notification text (kept free of HTTP/SQL).
package notify

import "strings"

// MessageBody builds the short human-readable push body for a message: the
// plaintext when present, otherwise a placeholder for an attachment-only
// message. Truncated so a long message never floods the OS notification.
func MessageBody(content string, hasAttachments bool) string {
	const max = 140
	trimmed := strings.TrimSpace(content)
	runes := []rune(trimmed)
	if len(runes) > max {
		trimmed = string(runes[:max]) + "…"
	}
	if trimmed == "" && hasAttachments {
		return "📎 Вложение"
	}
	if trimmed == "" {
		return "Новое сообщение"
	}
	return trimmed
}
