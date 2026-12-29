// Package botwire holds bot-boundary wire types/helpers used by both the
// messenger facade and internal/botapi. Kept free of messenger handler state.
package botwire

import (
	"encoding/json"
	"errors"

	"github.com/gomo6/backend/internal/messenger/model"
	"github.com/gomo6/backend/internal/models"
)

// APIError is a messenger handler failure translated for the Bot API layer.
type APIError struct {
	Status      int
	Description string
}

func (e *APIError) Error() string { return e.Description }

// ChatInfo is the getChat result for a 1:1 conversation.
type ChatInfo struct {
	ID          string
	Type        string
	UserID      string
	Username    string
	DisplayName string
	AvatarURL   string
	IsOnline    bool
}

// AttachmentObjects converts message attachments to Bot API attachment maps.
func AttachmentObjects(atts []model.Attachment) []map[string]any {
	if len(atts) == 0 {
		return nil
	}
	out := make([]map[string]any, 0, len(atts))
	for _, att := range atts {
		obj := map[string]any{
			"file_id": att.ID,
			"type":    att.Type,
			"name":    att.Name,
			"size":    att.Size,
			"mime":    att.Mime,
		}
		if att.Meta != nil && *att.Meta != "" {
			obj["meta"] = *att.Meta
		}
		out = append(out, obj)
	}
	return out
}

// DecodeMessageResponse decodes a messenger API response into a message DTO.
func DecodeMessageResponse(resp *models.APIResponse) (*model.MessageResponse, error) {
	if resp == nil || resp.Data == nil {
		return nil, errors.New("empty messenger response")
	}
	raw, err := json.Marshal(resp.Data)
	if err != nil {
		return nil, err
	}
	var msg model.MessageResponse
	if err := json.Unmarshal(raw, &msg); err != nil {
		return nil, err
	}
	return &msg, nil
}
