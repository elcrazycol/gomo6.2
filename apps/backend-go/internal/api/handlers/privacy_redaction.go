package handlers

import "github.com/gomo6/backend/internal/models"

// Anonymous identity redaction for content surfaces. The server never sends the
// real username/avatar/public id of an anonymous author; the frontend's existing
// UserBadge renders is_anonymous as «Аноним».

func anonymizeThreadAuthor(t *models.ThreadWithBoards) {
	if t == nil {
		return
	}
	t.Username = "anon"
	t.DisplayName = nil
	t.NicknameEmojiID = nil
	t.AvatarURL = nil
	t.UserPublicID = nil
	t.IsAnonymous = true
}

func anonymizePostAuthor(p *models.Post) {
	if p == nil {
		return
	}
	p.Username = "anon"
	p.NicknameEmojiID = nil
	p.AvatarURL = nil
	p.UserPublicID = nil
}
