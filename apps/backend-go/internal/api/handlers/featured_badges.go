package handlers

import (
	"database/sql"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/lib/pq"
)

// FeaturedBadgeSummary is the render-ready projection of the badge a user
// pinned as their featured badge (profile_customization.featured_badge).
// It carries exactly what the inline badge face and its tooltip need, so every
// profile summary response can draw the badge next to the nickname without
// waiting for the whole achievements/awards collection.
type FeaturedBadgeSummary struct {
	Ref            string   `json:"ref"`
	Kind           string   `json:"kind"`
	GroupKey       string   `json:"group_key,omitempty"`
	AchievementID  string   `json:"achievement_id,omitempty"`
	AwardID        string   `json:"award_id,omitempty"`
	Icon           string   `json:"icon"`
	CustomArtURL   *string  `json:"custom_art_url,omitempty"`
	Level          int      `json:"level"`
	MaxLevel       int      `json:"max_level"`
	Tier           string   `json:"tier"`
	NameKey        string   `json:"name_key,omitempty"`
	Title          string   `json:"title,omitempty"`
	Name           string   `json:"name,omitempty"`
	DescriptionKey string   `json:"description_key,omitempty"`
	Description    string   `json:"description,omitempty"`
	SortOrder      int      `json:"sort_order,omitempty"`
	OwnerShare     *float64 `json:"owner_share,omitempty"`
	UnlockedAt     *string  `json:"unlocked_at,omitempty"`
	GrantedAt      *string  `json:"granted_at,omitempty"`
}

type featuredMilestoneRequest struct {
	groupKey string
	level    int
}

type featuredMilestoneRow struct {
	groupKey      string
	currentLevel  int
	unlockedAt    sql.NullTime
	achievementID string
	title         string
	name          string
	description   string
	icon          string
	imageURL      sql.NullString
	levelImages   string
	ownerShare    string
	sortOrder     int
	levels        string
}

type featuredLevelDef struct {
	NameKey        string `json:"name_key"`
	Name           string `json:"name"`
	DescriptionKey string `json:"description_key"`
	Description    string `json:"description"`
}

func featuredBadgeTier(percent *float64) string {
	if percent == nil {
		return "common"
	}
	switch p := *percent; {
	case p < 1:
		return "mythic"
	case p < 3:
		return "legendary"
	case p < 10:
		return "epic"
	case p < 30:
		return "rare"
	default:
		return "common"
	}
}

func parseFeaturedOwnerShare(raw string, level int) *float64 {
	if raw == "" {
		return nil
	}
	var shares map[string]*float64
	if err := json.Unmarshal([]byte(raw), &shares); err != nil {
		return nil
	}
	return shares[strconv.Itoa(level)]
}

func parseFeaturedCustomArt(rawLevelImages string, imageURL sql.NullString, level int) *string {
	if rawLevelImages != "" {
		var images map[string]string
		if err := json.Unmarshal([]byte(rawLevelImages), &images); err == nil {
			if url, ok := images[strconv.Itoa(level)]; ok && strings.TrimSpace(url) != "" {
				v := strings.TrimSpace(url)
				return &v
			}
		}
	}
	if imageURL.Valid && strings.TrimSpace(imageURL.String) != "" {
		v := strings.TrimSpace(imageURL.String)
		return &v
	}
	return nil
}

func formatFeaturedTime(t time.Time) *string {
	if t.IsZero() {
		return nil
	}
	v := t.UTC().Format(time.RFC3339)
	return &v
}

// resolveFeaturedBadges resolves profile_customization.featured_badge refs
// (milestone:<group_key>:<level> | award:<user_award_id>) into display-ready
// featured badge summaries. Ownership/membership is verified, so a stale or
// forged ref simply resolves to nothing.
func (h *ProfilesHandler) resolveFeaturedBadges(refs map[string]string) (map[string]*FeaturedBadgeSummary, error) {
	resolved := make(map[string]*FeaturedBadgeSummary)
	if len(refs) == 0 {
		return resolved, nil
	}

	awardOwners := make(map[string]string)
	awardIDs := make([]string, 0)
	milestoneRequests := make(map[string]featuredMilestoneRequest)
	milestoneUsers := make([]string, 0)
	milestoneGroupSet := make(map[string]struct{})
	milestoneGroups := make([]string, 0)

	for userID, rawRef := range refs {
		ref := strings.TrimSpace(rawRef)
		if ref == "" {
			continue
		}
		if strings.HasPrefix(ref, "award:") {
			id := strings.TrimPrefix(ref, "award:")
			if _, err := uuid.Parse(id); err != nil {
				continue
			}
			awardIDs = append(awardIDs, id)
			awardOwners[id] = userID
			continue
		}
		if strings.HasPrefix(ref, "milestone:") {
			rest := strings.TrimPrefix(ref, "milestone:")
			idx := strings.LastIndex(rest, ":")
			if idx <= 0 {
				continue
			}
			level, err := strconv.Atoi(rest[idx+1:])
			if err != nil || level <= 0 {
				continue
			}
			groupKey := rest[:idx]
			milestoneRequests[userID] = featuredMilestoneRequest{groupKey: groupKey, level: level}
			milestoneUsers = append(milestoneUsers, userID)
			if _, seen := milestoneGroupSet[groupKey]; !seen {
				milestoneGroupSet[groupKey] = struct{}{}
				milestoneGroups = append(milestoneGroups, groupKey)
			}
		}
	}

	if len(awardIDs) > 0 {
		rows, err := h.db.Query(`
			SELECT ua.id::text, ua.user_id::text, ua.award_key, ua.awarded_at,
			       a.id::text, COALESCE(a.title, a.name), a.name, a.description,
			       COALESCE(a.icon, 'sparkles'), a.image_url,
			       COALESCE(a.level_images, '{}'::jsonb)::text,
			       COALESCE(a.owner_share, '{}'::jsonb)::text,
			       COALESCE(a.sort_order, 0)
			FROM user_awards ua
			JOIN achievements a ON a.group_key = ua.award_key
			WHERE ua.revoked_at IS NULL AND ua.id = ANY($1::uuid[])`,
			pq.Array(awardIDs),
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var awardID, awardOwnerID, awardKey, achievementID string
			var awardedAt time.Time
			var title, name, description, icon, levelImages, ownerShare string
			var imageURL sql.NullString
			var sortOrder int
			if err := rows.Scan(
				&awardID, &awardOwnerID, &awardKey, &awardedAt,
				&achievementID, &title, &name, &description,
				&icon, &imageURL, &levelImages, &ownerShare, &sortOrder,
			); err != nil {
				rows.Close()
				return nil, err
			}
			ownerID, ok := awardOwners[awardID]
			if !ok || ownerID != awardOwnerID {
				continue
			}
			share := parseFeaturedOwnerShare(ownerShare, 1)
			resolved[ownerID] = &FeaturedBadgeSummary{
				Ref:          refs[ownerID],
				Kind:         "award",
				GroupKey:     awardKey,
				AwardID:      awardID,
				Icon:         icon,
				CustomArtURL: parseFeaturedCustomArt(levelImages, imageURL, 1),
				Level:        1,
				MaxLevel:     1,
				Tier:         featuredBadgeTier(share),
				Title:        title,
				Name:         name,
				Description:  description,
				SortOrder:    sortOrder,
				OwnerShare:   share,
				GrantedAt:    formatFeaturedTime(awardedAt),
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	if len(milestoneUsers) > 0 && len(milestoneGroups) > 0 {
		rows, err := h.db.Query(`
			SELECT ua.user_id::text, COALESCE(a.group_key, ''), COALESCE(ua.current_level, 0), ua.unlocked_at,
			       a.id::text, COALESCE(a.title, a.name), a.name, a.description,
			       COALESCE(a.icon, 'sparkles'), a.image_url,
			       COALESCE(a.level_images, '{}'::jsonb)::text,
			       COALESCE(a.owner_share, '{}'::jsonb)::text,
			       COALESCE(a.sort_order, 0),
			       COALESCE(a.levels::text, '[]')
			FROM user_achievements ua
			JOIN achievements a ON a.id = ua.achievement_id
			WHERE ua.user_id = ANY($1::uuid[]) AND a.group_key = ANY($2::text[])`,
			pq.Array(milestoneUsers), pq.Array(milestoneGroups),
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var row featuredMilestoneRow
			var userID string
			if err := rows.Scan(
				&userID, &row.groupKey, &row.currentLevel, &row.unlockedAt,
				&row.achievementID, &row.title, &row.name, &row.description,
				&row.icon, &row.imageURL, &row.levelImages, &row.ownerShare,
				&row.sortOrder, &row.levels,
			); err != nil {
				rows.Close()
				return nil, err
			}
			req, ok := milestoneRequests[userID]
			if !ok || req.groupKey != row.groupKey || row.currentLevel < req.level {
				continue
			}
			var levels []featuredLevelDef
			_ = json.Unmarshal([]byte(row.levels), &levels)
			var levelDef *featuredLevelDef
			if len(levels) >= req.level {
				levelDef = &levels[req.level-1]
			}
			maxLevel := len(levels)
			if maxLevel < 1 {
				maxLevel = 1
			}
			summary := &FeaturedBadgeSummary{
				Ref:           refs[userID],
				Kind:          "milestone",
				GroupKey:      row.groupKey,
				AchievementID: row.achievementID,
				Icon:          row.icon,
				CustomArtURL:  parseFeaturedCustomArt(row.levelImages, row.imageURL, req.level),
				Level:         req.level,
				MaxLevel:      maxLevel,
				Title:         row.title,
				Name:          row.name,
				Description:   row.description,
				SortOrder:     row.sortOrder,
			}
			if levelDef != nil {
				summary.NameKey = levelDef.NameKey
				if levelDef.Name != "" {
					summary.Name = levelDef.Name
				}
				summary.DescriptionKey = levelDef.DescriptionKey
				if levelDef.Description != "" {
					summary.Description = levelDef.Description
				}
			}
			summary.OwnerShare = parseFeaturedOwnerShare(row.ownerShare, req.level)
			summary.Tier = featuredBadgeTier(summary.OwnerShare)
			if row.unlockedAt.Valid {
				summary.UnlockedAt = formatFeaturedTime(row.unlockedAt.Time)
			}
			resolved[userID] = summary
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	return resolved, nil
}
