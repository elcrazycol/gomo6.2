package gifts

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/google/uuid"
)

// MaxPinnedGifts is the per-profile cap on gifts pinned above the rest of the
// collection on the gifts tab.
const MaxPinnedGifts = 6

type setGiftPinRequest struct {
	Pinned *bool `json:"pinned"`
}

type setGiftNicknameRequest struct {
	InNickname *bool `json:"in_nickname"`
}

type preferenceFailure struct {
	status int
	msg    string
}

func (e *preferenceFailure) Error() string { return e.msg }

func preferenceError(status int, msg string) error {
	return &preferenceFailure{status: status, msg: msg}
}

// lockOwnedGift serialises preference mutations per recipient (by locking the
// owner's user row) and verifies the gift record belongs to that user's profile.
// A sender can never pin or showcase a gift they sent to someone else.
func (h *GiftsHandler) lockOwnedGift(tx *sql.Tx, userID, giftRecordID string) error {
	var lockedID string
	if err := tx.QueryRow(`SELECT id::text FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&lockedID); err != nil {
		if err == sql.ErrNoRows {
			return preferenceError(http.StatusNotFound, "Пользователь не найден")
		}
		return preferenceError(http.StatusInternalServerError, "Не удалось проверить пользователя")
	}

	var recipientID string
	err := tx.QueryRow(`SELECT recipient_id::text FROM user_gifts WHERE id = $1`, giftRecordID).Scan(&recipientID)
	if err == sql.ErrNoRows {
		return preferenceError(http.StatusNotFound, "Подарок не найден")
	}
	if err != nil {
		return preferenceError(http.StatusInternalServerError, "Не удалось проверить подарок")
	}
	if recipientID != userID {
		return preferenceError(http.StatusForbidden, "Можно управлять только своими подарками")
	}
	return nil
}

// SetGiftPinned — PUT /api/v1/gifts/:giftRecordID/pin (protected)
//
// SetGiftPinned godoc
// @Summary      Pin or unpin a received gift
// @Description  Pin a gift above the rest of the profile gifts (up to 6 pinned)
// @Tags         Gifts
// @Accept       json
// @Produce      json
// @Param        giftRecordID path string true "User gift record ID"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /gifts/{giftRecordID}/pin [put]
// @Security     BearerAuth
func (h *GiftsHandler) SetGiftPinned(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	giftRecordID := c.Param("giftRecordID")
	if _, err := uuid.Parse(giftRecordID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid gift record ID"))
		return
	}

	var req setGiftPinRequest
	if err := c.ShouldBindJSON(&req); err != nil || req.Pinned == nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Поле pinned обязательно"))
		return
	}
	pinned := *req.Pinned

	err := func() error {
		tx, err := h.db.Begin()
		if err != nil {
			return preferenceError(http.StatusInternalServerError, "Ошибка транзакции")
		}
		defer tx.Rollback()

		if err := h.lockOwnedGift(tx, claims.UserID, giftRecordID); err != nil {
			return err
		}

		if pinned {
			var pinnedCount int
			if err := tx.QueryRow(`
				SELECT COUNT(*) FROM user_gifts
				WHERE recipient_id = $1 AND COALESCE(is_pinned, FALSE) = TRUE AND id <> $2
			`, claims.UserID, giftRecordID).Scan(&pinnedCount); err != nil {
				return preferenceError(http.StatusInternalServerError, "Не удалось проверить закреплённые подарки")
			}
			if pinnedCount >= MaxPinnedGifts {
				return preferenceError(http.StatusBadRequest, "Можно закрепить не больше 6 подарков")
			}
			if _, err := tx.Exec(`
				UPDATE user_gifts
				SET is_pinned = TRUE, pinned_at = COALESCE(pinned_at, NOW())
				WHERE id = $1
			`, giftRecordID); err != nil {
				return preferenceError(http.StatusInternalServerError, "Не удалось закрепить подарок")
			}
		} else {
			if _, err := tx.Exec(`
				UPDATE user_gifts
				SET is_pinned = FALSE, pinned_at = NULL
				WHERE id = $1
			`, giftRecordID); err != nil {
				return preferenceError(http.StatusInternalServerError, "Не удалось открепить подарок")
			}
		}

		if err := tx.Commit(); err != nil {
			return preferenceError(http.StatusInternalServerError, "Не удалось сохранить изменения")
		}
		return nil
	}()
	if err != nil {
		var pf *preferenceFailure
		if errors.As(err, &pf) {
			c.JSON(pf.status, models.ErrorResponse(pf.msg))
		} else {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Не удалось изменить закрепление"))
		}
		return
	}

	if h.redis != nil {
		cache.InvalidateByPattern(h.redis, "data:/api/v1/user_gifts*")
	}
	h.notifyProfileChanged(claims.UserID)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id":        giftRecordID,
		"is_pinned": pinned,
	}))
}

// SetGiftNickname — PUT /api/v1/gifts/:giftRecordID/nickname (protected)
//
// SetGiftNickname godoc
// @Summary      Show or hide a received gift next to the nickname
// @Description  Select one gift to render inline next to the profile nickname
// @Tags         Gifts
// @Accept       json
// @Produce      json
// @Param        giftRecordID path string true "User gift record ID"
// @Success      200 {object} models.APIResponse
// @Failure      400 {object} models.APIResponse
// @Failure      403 {object} models.APIResponse
// @Failure      404 {object} models.APIResponse
// @Router       /gifts/{giftRecordID}/nickname [put]
// @Security     BearerAuth
func (h *GiftsHandler) SetGiftNickname(c *gin.Context) {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	giftRecordID := c.Param("giftRecordID")
	if _, err := uuid.Parse(giftRecordID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid gift record ID"))
		return
	}

	var req setGiftNicknameRequest
	if err := c.ShouldBindJSON(&req); err != nil || req.InNickname == nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Поле in_nickname обязательно"))
		return
	}
	enabled := *req.InNickname

	err := func() error {
		tx, err := h.db.Begin()
		if err != nil {
			return preferenceError(http.StatusInternalServerError, "Ошибка транзакции")
		}
		defer tx.Rollback()

		if err := h.lockOwnedGift(tx, claims.UserID, giftRecordID); err != nil {
			return err
		}

		if enabled {
			// Only one gift can sit next to the nickname: clear the previous
			// selection first (the partial unique index backs this invariant).
			if _, err := tx.Exec(`
				UPDATE user_gifts
				SET in_nickname = FALSE
				WHERE recipient_id = $1 AND in_nickname = TRUE AND id <> $2
			`, claims.UserID, giftRecordID); err != nil {
				return preferenceError(http.StatusInternalServerError, "Не удалось обновить подарок в никнейме")
			}
			if _, err := tx.Exec(`
				UPDATE user_gifts SET in_nickname = TRUE WHERE id = $1
			`, giftRecordID); err != nil {
				return preferenceError(http.StatusInternalServerError, "Не удалось добавить подарок в никнейм")
			}
		} else {
			if _, err := tx.Exec(`
				UPDATE user_gifts SET in_nickname = FALSE WHERE id = $1
			`, giftRecordID); err != nil {
				return preferenceError(http.StatusInternalServerError, "Не удалось убрать подарок из никнейма")
			}
		}

		if err := tx.Commit(); err != nil {
			return preferenceError(http.StatusInternalServerError, "Не удалось сохранить изменения")
		}
		return nil
	}()
	if err != nil {
		var pf *preferenceFailure
		if errors.As(err, &pf) {
			c.JSON(pf.status, models.ErrorResponse(pf.msg))
		} else {
			c.JSON(http.StatusInternalServerError, models.ErrorResponse("Не удалось изменить подарок в никнейме"))
		}
		return
	}

	if h.redis != nil {
		cache.InvalidateByPattern(h.redis, "data:/api/v1/user_gifts*")
	}
	h.notifyProfileChanged(claims.UserID)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id":          giftRecordID,
		"in_nickname": enabled,
	}))
}
