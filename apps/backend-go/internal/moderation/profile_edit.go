package moderation

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/mediaurl"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/notifications"
	profilepkg "github.com/gomo6/backend/internal/profiles"
	"github.com/google/uuid"
)

const (
	maxModDisplayNameRunes = 100
	maxModBioRunes         = 10000
)

var modUsernameRE = regexp.MustCompile(`^[a-zA-Z0-9]+$`)

type profileUpdateRequest struct {
	Username    *string `json:"username"`
	DisplayName *string `json:"display_name"`
	Bio         *string `json:"bio"`
	Flair       *string `json:"flair"`
	AvatarURL   *string `json:"avatar_url"`
}

type profileEditError struct {
	status  int
	message string
	code    models.ErrorCode
	meta    interface{}
}

func (e *profileEditError) Error() string { return e.message }

type oldProfileRow struct {
	username    string
	displayName string
	bio         string
	flair       string
	avatarURL   string
	hasRichBio  bool
}

// UpdateUserProfile — PATCH /api/v1/moderation/users/:id/profile.
//
// Moderator/admin-only. Edits or clears the profile fields a moderator is
// allowed to correct: username, display name, bio, flair and avatar. Every
// changed field is written atomically with its own moderation_actions audit row
// carrying the old and new value. Staff accounts are protected from regular
// moderators (admins may still edit them). Successful edits refresh caches,
// the search document, realtime profile invalidation and notify the affected
// user.
func (h *Handler) UpdateUserProfile(c *gin.Context) {
	if !h.requireModerator(c) {
		return
	}
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return
	}
	userID := c.Param("id")
	if _, err := uuid.Parse(userID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid user_id"))
		return
	}

	var body profileUpdateRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}

	// Normalize/validate user-supplied values before opening the transaction.
	var (
		newUsername    *string
		newDisplayName *string
		newBio         *string
		newFlair       *string
		newAvatar      *string
	)
	if body.Username != nil {
		u := strings.TrimSpace(*body.Username)
		if len(u) < 3 || len(u) > 20 {
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(
				models.ErrUsernameLength, "Username must be 3-20 characters", nil))
			return
		}
		if !modUsernameRE.MatchString(u) {
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(
				models.ErrUsernameChars, "Username may contain only Latin letters and digits (a-z, A-Z, 0-9)", nil))
			return
		}
		newUsername = &u
	}
	if body.DisplayName != nil {
		d := strings.TrimSpace(*body.DisplayName)
		if utf8.RuneCountInString(d) > maxModDisplayNameRunes {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Display name must be at most 100 characters"))
			return
		}
		newDisplayName = &d
	}
	if body.Bio != nil {
		b := strings.TrimSpace(*body.Bio)
		if utf8.RuneCountInString(b) > maxModBioRunes {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Bio must be at most 10000 characters"))
			return
		}
		newBio = &b
	}
	if body.Flair != nil {
		f, err := profilepkg.NormalizeFlair(*body.Flair)
		if err != nil {
			c.JSON(http.StatusBadRequest, models.ErrorResponseWithCode(
				models.ErrFlairTooLong, err.Error(), map[string]interface{}{"max": profilepkg.MaxFlairLength}))
			return
		}
		newFlair = &f
	}
	if body.AvatarURL != nil {
		a := strings.TrimSpace(*body.AvatarURL)
		if !mediaurl.IsAllowed(a) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse(mediaurl.ErrExternalMedia.Error()))
			return
		}
		newAvatar = &a
	}
	if newUsername == nil && newDisplayName == nil && newBio == nil && newFlair == nil && newAvatar == nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("No profile fields to update"))
		return
	}

	ctx := c.Request.Context()

	// Staff and service accounts are protected from regular moderators: only
	// admins may rewrite a helper/moderator/curator/admin or users.is_service
	// profile through this endpoint.
	isStaff, err := authz.IsStaff(ctx, h.db, userID)
	if err != nil {
		httpx.ServerError(c, "check staff role", err)
		return
	}
	if isStaff {
		isAdmin, err := authz.IsAdmin(ctx, h.db, claims.UserID)
		if err != nil {
			httpx.ServerError(c, "check admin role", err)
			return
		}
		if !isAdmin {
			c.JSON(http.StatusForbidden, models.ErrorResponseWithCode(
				models.ErrorCode("staff_protected"), "Нельзя изменять профиль сотрудника платформы", nil))
			return
		}
	}

	var (
		current  oldProfileRow
		changed  = []string{}
		labels   = []string{}
		auditLog []profileAuditEntry
	)
	err = h.withAudit(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `
			SELECT username, COALESCE(display_name, ''), COALESCE(bio, ''),
			       COALESCE(flair, ''), COALESCE(avatar_url, ''),
			       (bio_json IS NOT NULL OR bio_attachments IS NOT NULL)
			FROM users WHERE id = $1 FOR UPDATE`, userID).
			Scan(&current.username, &current.displayName, &current.bio,
				&current.flair, &current.avatarURL, &current.hasRichBio); err != nil {
			return err
		}

		var (
			setClauses []string
			args       []interface{}
			audits     []profileAuditEntry
		)
		addArg := func(v interface{}) string {
			args = append(args, v)
			return "$" + strconv.Itoa(len(args))
		}
		audit := func(action, label, oldValue, newValue string) {
			audits = append(audits, profileAuditEntry{action, label, oldValue, newValue})
		}

		if newDisplayName != nil && *newDisplayName != current.displayName {
			if *newDisplayName == "" {
				setClauses = append(setClauses, "display_name = NULL")
			} else {
				setClauses = append(setClauses, "display_name = "+addArg(*newDisplayName))
			}
			audit("edit_display_name", "никнейм", current.displayName, *newDisplayName)
			current.displayName = *newDisplayName
		}

		if newBio != nil {
			// Clearing a rich-only bio (legacy plain bio empty, bio_json set)
			// must still wipe bio_json/bio_attachments, not be a no-op.
			clearsRichBio := *newBio == "" && current.hasRichBio
			if *newBio != current.bio || clearsRichBio {
				oldBio := current.bio
				if *newBio == "" {
					setClauses = append(setClauses, "bio = NULL", "bio_json = NULL", "bio_attachments = NULL")
				} else {
					setClauses = append(setClauses, "bio = "+addArg(*newBio), "bio_json = NULL", "bio_attachments = NULL")
				}
				audit("edit_bio", "описание", oldBio, *newBio)
				current.bio = *newBio
				current.hasRichBio = false
			}
		}

		if newFlair != nil && *newFlair != current.flair {
			if *newFlair == "" {
				setClauses = append(setClauses, "flair = NULL")
			} else {
				setClauses = append(setClauses, "flair = "+addArg(*newFlair))
			}
			audit("edit_flair", "флейр", current.flair, *newFlair)
			current.flair = *newFlair
		}

		if newAvatar != nil && *newAvatar != current.avatarURL {
			if *newAvatar == "" {
				setClauses = append(setClauses, "avatar_url = NULL", "avatar_animated = false")
			} else {
				setClauses = append(setClauses, "avatar_url = "+addArg(*newAvatar), "avatar_animated = false")
			}
			audit("edit_avatar", "аватар", current.avatarURL, *newAvatar)
			current.avatarURL = *newAvatar
		}

		if newUsername != nil && *newUsername != current.username {
			var taken bool
			if err := tx.QueryRowContext(ctx,
				`SELECT EXISTS(SELECT 1 FROM users WHERE username = $1 AND id != $2)`,
				*newUsername, userID).Scan(&taken); err != nil {
				return err
			}
			if taken {
				return &profileEditError{
					status:  http.StatusConflict,
					message: "This username is already taken",
					code:    models.ErrUsernameTaken,
				}
			}
			oldUsername := current.username
			setClauses = append(setClauses, "username = "+addArg(*newUsername))
			audit("edit_username", "юзернейм", oldUsername, *newUsername)
			current.username = *newUsername
		}

		if len(setClauses) == 0 {
			return nil
		}

		args = append(args, userID)
		query := "UPDATE users SET updated_at = NOW(), " + strings.Join(setClauses, ", ") +
			" WHERE id = $" + strconv.Itoa(len(args))
		res, err := tx.ExecContext(ctx, query, args...)
		if err != nil {
			if constraint := httpx.UniqueViolationConstraint(err); strings.Contains(constraint, "username") {
				return &profileEditError{
					status:  http.StatusConflict,
					message: "This username is already taken",
					code:    models.ErrUsernameTaken,
				}
			}
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return sql.ErrNoRows
		}

		for _, a := range audits {
			if err := insertActionWithValues(ctx, tx, claims.UserID, a.action, TargetUser, userID,
				"", "", "", a.oldValue, a.newValue); err != nil {
				return err
			}
			changed = append(changed, a.action)
			labels = append(labels, a.label)
		}
		auditLog = audits
		return nil
	})
	if err != nil {
		var editErr *profileEditError
		if errors.As(err, &editErr) {
			c.JSON(editErr.status, models.ErrorResponseWithCode(editErr.code, editErr.message, editErr.meta))
			return
		}
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, models.ErrorResponse("User not found"))
			return
		}
		httpx.ServerError(c, "update profile", err)
		return
	}

	if len(auditLog) > 0 {
		// Refresh the searchable profile document and every cache that embeds
		// the edited fields (profile, walls, threads, posts, feeds, search).
		if h.searchIndexer != nil {
			h.searchIndexer.SyncUser(userID)
		}
		if h.redis != nil {
			h.invalidateModerationCache()
			cache.InvalidateCacheForProfile(h.redis, userID)
			cache.InvalidateCacheForProfileWall(h.redis, userID)
			cache.InvalidateByPattern(h.redis, "data:/api/v1/profiles*")
			cache.InvalidateByPattern(h.redis, "data:/api/v1/search*")
			cache.InvalidateByPattern(h.redis, "data:/api/v1/users*")
			cache.InvalidateCacheForFeed(h.redis)
		}
		profilepkg.InvalidateAuthorContentCaches(ctx, h.db, h.redis, userID)

		if h.hub != nil {
			if err := h.hub.PublishProfileUpdated(userID); err != nil {
				logsafe.Printf("[moderation] failed to publish profile_updated for %s: %v", userID, err)
			}
		}
		if h.notif != nil {
			_, _ = h.notif.CreateNotification(notifications.CreateParams{
				RecipientID: userID,
				Type:        "sanction",
				Message:     "Модератор изменил данные профиля: " + strings.Join(labels, ", "),
				Params:      &models.NotificationParams{Actor: claims.Username},
				ActorID:     &claims.UserID,
			})
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id":           userID,
		"username":     current.username,
		"display_name": current.displayName,
		"bio":          current.bio,
		"flair":        current.flair,
		"avatar_url":   current.avatarURL,
		"changed":      changed,
	}))
}

type profileAuditEntry struct {
	action   string
	label    string
	oldValue string
	newValue string
}

// insertActionWithValues appends a profile-edit audit row carrying the old and
// new field values. Empty strings are stored explicitly (a cleared field) so
// the audit reader can distinguish "cleared" from "not recorded".
func insertActionWithValues(ctx context.Context, tx *sql.Tx, moderatorID, action, targetType, targetID, reportID, reasonCode, note, oldValue, newValue string) error {
	var reportArg, rcArg, noteArg interface{}
	if reportID != "" {
		reportArg = reportID
	}
	if reasonCode != "" {
		rcArg = reasonCode
	}
	if note != "" {
		noteArg = note
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO moderation_actions (moderator_id, action, target_type, target_id, report_id, reason_code, note, old_value, new_value)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		moderatorID, action, targetType, targetID, reportArg, rcArg, noteArg, oldValue, newValue)
	return err
}
