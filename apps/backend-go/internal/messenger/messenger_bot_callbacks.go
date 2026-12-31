package messenger

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/richmsg"
)

// SendBotCallback records a tap on a bot inline-keyboard button and enqueues a
// callback_query update for the bot.
// POST /api/v1/messenger/conversations/:id/bot-callback
func (h *MessengerHandler) SendBotCallback(c *gin.Context) {
	claims := ensureAuth(c)
	if claims == nil {
		return
	}
	conversationID := c.Param("id")
	if !isUUID(conversationID) {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid conversation_id"))
		return
	}
	var req struct {
		MessageID    string `json:"message_id" binding:"required"`
		CallbackData string `json:"callback_data" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("message_id and callback_data are required"))
		return
	}
	if !isUUID(req.MessageID) || len(req.CallbackData) > 64 {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid message_id or callback_data"))
		return
	}
	access := h.requireMember(c, conversationID, claims.UserID)
	if access == nil {
		return
	}
	if access.IsGroup || access.IsNotes || access.IsService || access.PeerBlockedMe {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Bot callbacks are only available in private 1:1 chats"))
		return
	}
	if h.botUpdates == nil {
		httpx.ServerError(c, "bot callbacks unavailable", nil)
		return
	}

	var content, msgType string
	var sentAt time.Time
	var payloadRaw []byte
	var botID, botUsername string
	err := h.dbFor(c).QueryRow(`
		SELECT m.content, m.type, m.sent_at, m.payload, b.id::text, b.username
		FROM chat_messages m
		JOIN bots b ON b.user_id = m.sender_user_id AND b.is_active = true
		WHERE m.id = $1 AND m.conversation_id = $2 AND m.is_deleted = false
	`, req.MessageID, conversationID).Scan(&content, &msgType, &sentAt, &payloadRaw, &botID, &botUsername)
	if err != nil {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Message not found or not sent by a bot"))
		return
	}
	plain := content
	if decrypted, decErr := decryptContentForConversation(conversationID, content); decErr == nil {
		plain = decrypted
	} else if decrypted, decErr = decryptContent(content); decErr == nil {
		plain = decrypted
	}
	found := richmsg.CollectCallbackData(plain)[req.CallbackData]
	markupRaw := bots.ReplyMarkupFromPayload(payloadRaw)
	if len(markupRaw) > 0 {
		var markup struct {
			InlineKeyboard [][]struct {
				CallbackData string `json:"callback_data"`
			} `json:"inline_keyboard"`
		}
		if err := json.Unmarshal(markupRaw, &markup); err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid inline keyboard"))
			return
		}
		for _, row := range markup.InlineKeyboard {
			for _, btn := range row {
				if btn.CallbackData != "" && btn.CallbackData == req.CallbackData {
					found = true
				}
			}
		}
	}
	if !found {
		if len(markupRaw) == 0 && len(richmsg.CollectCallbackData(plain)) == 0 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Message has no inline keyboard"))
			return
		}
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Callback button not found on this message"))
		return
	}
	callbackID, err := h.botUpdates.EnqueueCallbackQuery(c.Request.Context(), bots.CallbackEvent{
		ConversationID: conversationID,
		SenderUserID:   claims.UserID,
		SenderUsername: claims.Username,
		MessageID:      req.MessageID,
		MessageType:    msgType,
		MessageContent: plain,
		MessageSentAt:  sentAt,
		Data:           req.CallbackData,
		Payload:        payloadRaw,
	})
	if err != nil {
		if strings.Contains(err.Error(), "not found") || strings.Contains(err.Error(), "does not accept") {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(err.Error()))
			return
		}
		httpx.ServerError(c, "enqueue bot callback", err)
		return
	}
	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{"callback_query_id": callbackID}))
}
