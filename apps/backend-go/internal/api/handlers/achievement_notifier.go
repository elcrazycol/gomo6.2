package handlers

import (
	"database/sql"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/notifications"
)

// AutoBadgeActor is the friendly system-bot display handle shown as the
// granter of automatically earned profile badges (our answer to WPD's
// AutoJanny). It maps to the real system user row @autoguy.
const AutoBadgeActor = "AutoGuy"

// AutoBadgeUsername is the login/username of that real system user row.
const AutoBadgeUsername = "autoguy"

// AchievementNotifier turns milestone level-ups and automatic award grants
// into in-app notifications (rows in the notifications panel — no toasts). It
// implements achievements.Notifier and achievements.AwardNotifier; the engine
// calls it only for real unlocks/grants, so notifications are naturally
// idempotent.
type AchievementNotifier struct {
	svc *notifications.Service
	db  *sql.DB
}

// NewAchievementNotifier wires the notifier. A nil service disables delivery.
// The DB is optional: it is only used to read admin-uploaded badge art for the
// rich notification card.
func NewAchievementNotifier(svc *notifications.Service, db *sql.DB) *AchievementNotifier {
	return &AchievementNotifier{svc: svc, db: db}
}

// resolveBadgeImage returns the per-level upload when present, else the group
// image from level_images JSON / image_url.
func resolveBadgeImage(imageURL, levelImages string, level int) string {
	if level > 0 && levelImages != "" {
		var m map[string]string
		if err := json.Unmarshal([]byte(levelImages), &m); err == nil {
			if v := m[strconv.Itoa(level)]; v != "" {
				return v
			}
		}
	}
	return imageURL
}

// badgeDetails loads the display fields of one badge row for a notification.
func (n *AchievementNotifier) badgeDetails(key string, level int) (description, icon, imageURL string, perks map[string]interface{}) {
	if n == nil || n.db == nil || key == "" {
		return "", "", "", nil
	}
	var rawPerks, levelImages string
	err := n.db.QueryRow(`
SELECT COALESCE(description, ''), COALESCE(icon, 'sparkles'),
       COALESCE(image_url, ''), COALESCE(level_images, '{}'::jsonb)::text,
       COALESCE(perks, '{}'::jsonb)::text
FROM achievements WHERE group_key = $1`, key).
		Scan(&description, &icon, &imageURL, &levelImages, &rawPerks)
	if err != nil {
		return "", "", "", nil
	}
	imageURL = resolveBadgeImage(imageURL, levelImages, level)
	if rawPerks != "" {
		_ = json.Unmarshal([]byte(rawPerks), &perks)
	}
	// The catalog stores group-level perks separately from per-level perks;
	// the caller may override with the level's perks from the Go catalog.
	return description, icon, imageURL, perks
}

// actorID resolves a username to the real users row id used for the actor
// avatar/username link in notifications. Nil when the DB or the user is absent.
func (n *AchievementNotifier) actorID(username string) *string {
	if n == nil || n.db == nil || username == "" {
		return nil
	}
	var id string
	if err := n.db.QueryRow(`SELECT id FROM users WHERE username = $1`, username).Scan(&id); err != nil {
		return nil
	}
	return &id
}

// NotifyAwardGranted writes a rich "badge_granted" notification carrying the
// badge key, title/description, art and perks. It implements
// achievements.AwardNotifier; the auto-award engine calls it only for newly
// inserted grants, so notifications are naturally idempotent per (award, user).
func (n *AchievementNotifier) NotifyAwardGranted(userID, awardKey, actor, title string) {
	if n == nil || n.svc == nil || userID == "" {
		return
	}
	desc, icon, imageURL, perks := n.badgeDetails(awardKey, 1)
	actorUsername := actor
	displayActor := actor
	auto := actor == "" || strings.EqualFold(actor, "autoguy") || strings.EqualFold(actor, AutoBadgeActor)
	if auto {
		actorUsername = AutoBadgeUsername
		displayActor = AutoBadgeActor
	}
	_, _ = n.svc.CreateNotification(notifications.CreateParams{
		RecipientID: userID,
		Type:        "badge_granted",
		ActorID:     n.actorID(actorUsername),
		Params: &models.NotificationParams{
			Actor:            displayActor,
			AwardKey:         awardKey,
			AwardTitle:       title,
			BadgeKey:         awardKey,
			BadgeTitle:       title,
			BadgeDescription: desc,
			BadgeIcon:        icon,
			BadgeImageURL:    imageURL,
			Perks:            perks,
			BadgeAuto:        auto,
		},
	})
}

// alreadyNotified guards against replaying the same milestone notification
// when an old user_achievements row was missing/demoted before the engine was
// made monotonic: the unlock itself is still allowed to self-heal, but the bell
// must not show a second «Новая веха» for the same group+level.
func (n *AchievementNotifier) alreadyNotified(userID, notifType, groupKey string, level int) bool {
	if n == nil || n.db == nil || userID == "" || groupKey == "" {
		return false
	}
	var exists bool
	err := n.db.QueryRow(`
SELECT EXISTS (
  SELECT 1 FROM notifications
  WHERE user_id = $1 AND type = $2
    AND params->>'group_key' = $3
    AND COALESCE(params->>'level', '') = $4
)`, userID, notifType, groupKey, strconv.Itoa(level)).Scan(&exists)
	return err == nil && exists
}

// NotifyMilestone writes a notification when a milestone level rises.
// Profile badges get the rich WPD-style "badge_granted" card from @autoguy;
// legacy quest milestones keep the compact "achievement_unlock" notification.
func (n *AchievementNotifier) NotifyMilestone(userID string, g *achievements.Group, _, newLevel int) {
	if n == nil || n.svc == nil || userID == "" || g == nil {
		return
	}
	if g.ProfileBadge {
		if n.alreadyNotified(userID, "badge_granted", g.Key, newLevel) {
			return
		}
		_, _, imageURL, _ := n.badgeDetails(g.Key, newLevel)
		_, _ = n.svc.CreateNotification(notifications.CreateParams{
			RecipientID: userID,
			Type:        "badge_granted",
			ActorID:     n.actorID(AutoBadgeUsername),
			Params: &models.NotificationParams{
				Actor:         AutoBadgeActor,
				GroupKey:      g.Key,
				BadgeKey:      g.Key,
				Level:         newLevel,
				BadgeIcon:     g.Icon,
				BadgeImageURL: imageURL,
				Perks:         g.LevelPerks(newLevel),
				BadgeAuto:     true,
			},
		})
		return
	}
	if n.alreadyNotified(userID, "achievement_unlock", g.Key, newLevel) {
		return
	}
	// Legacy quest milestones are system-assigned too: show them from the
	// real AutoGuy account (avatar + profile link), never a bare trophy icon.
	_, _ = n.svc.CreateNotification(notifications.CreateParams{
		RecipientID: userID,
		Type:        "achievement_unlock",
		ActorID:     n.actorID(AutoBadgeUsername),
		Params: &models.NotificationParams{
			Actor:    AutoBadgeActor,
			GroupKey: g.Key,
			Level:    newLevel,
		},
	})
}
