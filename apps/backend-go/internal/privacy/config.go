package privacy

import (
	"encoding/json"
	"errors"
	"strings"
)

// Audience is the "who can see / do this" value used by the v2 controls.
type Audience string

const (
	AudienceEveryone Audience = "everyone"
	AudienceFriends  Audience = "friends"
	AudienceNobody   Audience = "nobody"
)

// Presets are the three preconfigured starting points. `custom` is stored when
// the user edits an individual toggle after choosing a preset.
const (
	PresetPublic    = "public"
	PresetPrivate   = "private"
	PresetAnonymous = "anonymous"
	PresetCustom    = "custom"
)

// StatsMetricKeys is the closed set of per-metric stats toggles. Kept in sync
// with the web client's STAT_VISIBILITY_KEYS.
var StatsMetricKeys = []string{"aura", "posts", "comments", "likes", "time"}

// Config is the full privacy configuration. Audience fields answer "who can
// see it"; booleans are genuine on/off switches. The struct is marshalled to
// privacy_settings.visibility and is the single source of truth for the v2 UI.
type Config struct {
	Preset    string `json:"preset"`
	Anonymous bool   `json:"anonymous_mode"`

	// Profile appearance.
	ProfileVisibility  Audience `json:"profile_visibility"`
	AvatarVisibility   Audience `json:"avatar_visibility"`
	BannerVisibility   Audience `json:"banner_visibility"`
	BioVisibility      Audience `json:"bio_visibility"`
	FlairVisibility    Audience `json:"flair_visibility"`
	CountersVisibility Audience `json:"counters_visibility"`
	// DropsVisibility controls who sees the drops balance in the profile and
	// messenger chat card. Defaults to nobody (opt-in).
	DropsVisibility    Audience `json:"drops_visibility"`
	JoinDateVisibility Audience `json:"join_date_visibility"`
	PublicIDVisibility Audience `json:"public_id_visibility"`
	BadgesVisibility   Audience `json:"badges_visibility"`
	ThemeVisibility    Audience `json:"theme_visibility"`

	// PublicAvatarURL is a stored media key (not a URL) shown in place of the
	// real avatar to everyone the avatar itself is hidden from — the "stranger
	// face" of a closed account. It lives in the visibility blob because it is
	// part of the avatar control, not a separate profile field. Empty means
	// "show nothing", which is the pre-existing behaviour.
	//
	// It is user-supplied media that other viewers' browsers will load, so it
	// is validated with mediaurl on write AND on read: the generic
	// privacy_settings CRUD also writes this blob, and an unvalidated value
	// would revive the "external image reveals the viewer's IP" hole.
	PublicAvatarURL string `json:"public_avatar_url,omitempty"`

	// Presence.
	OnlineVisibility   Audience `json:"online_visibility"`
	LastSeenVisibility Audience `json:"last_seen_visibility"`

	// Content.
	ThreadsVisibility       Audience `json:"threads_visibility"`
	RepliesVisibility       Audience `json:"replies_visibility"`
	WallVisibility          Audience `json:"wall_visibility"`
	LikesGivenVisibility    Audience `json:"likes_given_visibility"`
	LikesReceivedVisibility Audience `json:"likes_received_visibility"`
	ReactionsVisibility     Audience `json:"reactions_visibility"`
	AlbumsVisibility        Audience `json:"albums_visibility"`
	StoriesVisibility       Audience `json:"stories_visibility"`
	GiftsVisibility         Audience `json:"gifts_visibility"`
	AchievementsVisibility  Audience `json:"achievements_visibility"`
	StatsVisibility         Audience `json:"stats_visibility"`
	AvatarHistoryVisibility Audience `json:"avatar_history_visibility"`

	// Social graph.
	FriendsVisibility       Audience `json:"friends_visibility"`
	SubscribersVisibility   Audience `json:"subscribers_visibility"`
	SubscriptionsVisibility Audience `json:"subscriptions_visibility"`
	CommunitiesVisibility   Audience `json:"communities_visibility"`
	RolesVisibility         Audience `json:"roles_visibility"`

	// Search.
	SearchUsers      bool `json:"search_users"`
	SearchContent    bool `json:"search_content"`
	SearchByUsername bool `json:"search_by_username"`
	SearchByPublicID bool `json:"search_by_public_id"`
	SearchEngines    bool `json:"search_engines"`

	// ShowInLeaderboard controls whether the user appears in the Activity
	// Pass season leaderboard. Defaults to true; turning it off hides the
	// user (and their own rank) from the leaderboard entirely.
	ShowInLeaderboard bool `json:"show_in_leaderboard"`
	// ShowPassLevel controls the Activity Pass level circle left of the
	// nickname (profile summaries' pass_level). Defaults to true.
	ShowPassLevel bool `json:"show_pass_level"`
	// ShowForwardUsername controls whether a message forwarded from this user
	// carries their @username in the "Переслано от" header. The decision is
	// snapshotted into each forwarded message's payload at forward time, so
	// later changes do not rewrite existing forwards. Defaults to true.
	ShowForwardUsername bool `json:"show_forward_username"`

	// Interactions.
	WallPostsPolicy Audience `json:"wall_posts_policy"`
	DMPolicy        Audience `json:"dm_policy"`
	MentionsPolicy  Audience `json:"mentions_policy"`
	FollowsPolicy   Audience `json:"follows_policy"`
	InvitesPolicy   Audience `json:"invites_policy"`
	RepliesPolicy   Audience `json:"replies_policy"`

	// Stats detail.
	ShowDetailedStats bool            `json:"show_detailed_stats"`
	StatsMetrics      map[string]bool `json:"stats_metrics"`

	// Media.
	StripMetadata bool `json:"strip_metadata"`
}

// DefaultConfig is the public default: everything is visible to everyone,
// except the per-metric detailed stats, which stay off until the owner opts in
// (the old default).
func DefaultConfig() Config {
	metrics := make(map[string]bool, len(StatsMetricKeys))
	for _, key := range StatsMetricKeys {
		metrics[key] = false
	}
	return Config{
		Preset:                  PresetPublic,
		ProfileVisibility:       AudienceEveryone,
		AvatarVisibility:        AudienceEveryone,
		BannerVisibility:        AudienceEveryone,
		BioVisibility:           AudienceEveryone,
		FlairVisibility:         AudienceEveryone,
		CountersVisibility:      AudienceEveryone,
		DropsVisibility:         AudienceNobody,
		JoinDateVisibility:      AudienceEveryone,
		PublicIDVisibility:      AudienceEveryone,
		BadgesVisibility:        AudienceEveryone,
		ThemeVisibility:         AudienceEveryone,
		OnlineVisibility:        AudienceEveryone,
		LastSeenVisibility:      AudienceEveryone,
		ThreadsVisibility:       AudienceEveryone,
		RepliesVisibility:       AudienceEveryone,
		WallVisibility:          AudienceEveryone,
		LikesGivenVisibility:    AudienceEveryone,
		LikesReceivedVisibility: AudienceEveryone,
		ReactionsVisibility:     AudienceEveryone,
		AlbumsVisibility:        AudienceEveryone,
		StoriesVisibility:       AudienceEveryone,
		GiftsVisibility:         AudienceEveryone,
		AchievementsVisibility:  AudienceEveryone,
		StatsVisibility:         AudienceEveryone,
		AvatarHistoryVisibility: AudienceEveryone,
		FriendsVisibility:       AudienceEveryone,
		SubscribersVisibility:   AudienceEveryone,
		SubscriptionsVisibility: AudienceEveryone,
		CommunitiesVisibility:   AudienceEveryone,
		RolesVisibility:         AudienceEveryone,
		SearchUsers:             true,
		SearchContent:           true,
		SearchByUsername:        true,
		SearchByPublicID:        true,
		SearchEngines:           true,
		ShowInLeaderboard:       true,
		ShowPassLevel:           true,
		ShowForwardUsername:     true,
		WallPostsPolicy:         AudienceEveryone,
		DMPolicy:                AudienceEveryone,
		MentionsPolicy:          AudienceEveryone,
		FollowsPolicy:           AudienceEveryone,
		InvitesPolicy:           AudienceEveryone,
		RepliesPolicy:           AudienceEveryone,
		ShowDetailedStats:       false,
		StatsMetrics:            metrics,
		StripMetadata:           true,
	}
}

// PublicPreset is the default config with the public preset name.
func PublicPreset() Config {
	c := DefaultConfig()
	c.Preset = PresetPublic
	return c
}

// PrivatePreset hides the profile, its content and the social graph from
// non-friends. It is the "one click" starting point for a closed account.
func PrivatePreset() Config {
	c := DefaultConfig()
	c.Preset = PresetPrivate
	c.ProfileVisibility = AudienceFriends
	c.AvatarVisibility = AudienceFriends
	c.BannerVisibility = AudienceFriends
	c.BioVisibility = AudienceFriends
	c.FlairVisibility = AudienceFriends
	c.CountersVisibility = AudienceFriends
	c.JoinDateVisibility = AudienceFriends
	c.PublicIDVisibility = AudienceFriends
	c.BadgesVisibility = AudienceFriends
	c.ThemeVisibility = AudienceFriends
	c.OnlineVisibility = AudienceFriends
	c.LastSeenVisibility = AudienceFriends
	c.ThreadsVisibility = AudienceFriends
	c.RepliesVisibility = AudienceFriends
	c.WallVisibility = AudienceFriends
	c.LikesGivenVisibility = AudienceFriends
	c.LikesReceivedVisibility = AudienceFriends
	c.ReactionsVisibility = AudienceFriends
	c.AlbumsVisibility = AudienceFriends
	c.StoriesVisibility = AudienceFriends
	c.GiftsVisibility = AudienceFriends
	c.AchievementsVisibility = AudienceFriends
	c.StatsVisibility = AudienceFriends
	c.AvatarHistoryVisibility = AudienceFriends
	c.FriendsVisibility = AudienceFriends
	c.SubscribersVisibility = AudienceFriends
	c.SubscriptionsVisibility = AudienceFriends
	c.CommunitiesVisibility = AudienceFriends
	c.RolesVisibility = AudienceFriends
	c.SearchUsers = false
	c.SearchContent = false
	c.SearchByUsername = false
	c.SearchByPublicID = false
	c.SearchEngines = false
	c.ShowInLeaderboard = false
	c.WallPostsPolicy = AudienceFriends
	c.DMPolicy = AudienceFriends
	c.MentionsPolicy = AudienceFriends
	c.FollowsPolicy = AudienceFriends
	c.InvitesPolicy = AudienceFriends
	c.RepliesPolicy = AudienceFriends
	return c
}

// AnonymousPreset makes the account absent as a person while keeping its
// content readable as "anon". The profile, social graph, presence, search
// entry and personal collections are hidden; threads/replies/wall posts remain
// visible and are redacted to an anonymous author by the read paths.
func AnonymousPreset() Config {
	c := DefaultConfig()
	c.Preset = PresetAnonymous
	c.Anonymous = true
	c.ProfileVisibility = AudienceNobody
	c.AvatarVisibility = AudienceNobody
	c.BannerVisibility = AudienceNobody
	c.BioVisibility = AudienceNobody
	c.FlairVisibility = AudienceNobody
	c.CountersVisibility = AudienceNobody
	c.DropsVisibility = AudienceNobody
	c.JoinDateVisibility = AudienceNobody
	c.PublicIDVisibility = AudienceNobody
	c.BadgesVisibility = AudienceNobody
	c.ThemeVisibility = AudienceNobody
	c.OnlineVisibility = AudienceNobody
	c.LastSeenVisibility = AudienceNobody
	c.GiftsVisibility = AudienceNobody
	c.AchievementsVisibility = AudienceNobody
	c.StatsVisibility = AudienceNobody
	c.AlbumsVisibility = AudienceNobody
	c.StoriesVisibility = AudienceNobody
	c.AvatarHistoryVisibility = AudienceNobody
	c.FriendsVisibility = AudienceNobody
	c.SubscribersVisibility = AudienceNobody
	c.SubscriptionsVisibility = AudienceNobody
	c.CommunitiesVisibility = AudienceNobody
	c.RolesVisibility = AudienceNobody
	c.SearchUsers = false
	c.SearchContent = true
	c.SearchByUsername = false
	c.SearchByPublicID = false
	c.SearchEngines = true
	c.ShowInLeaderboard = false
	c.ShowPassLevel = false
	c.ShowForwardUsername = false
	c.WallPostsPolicy = AudienceFriends
	c.DMPolicy = AudienceFriends
	c.MentionsPolicy = AudienceNobody
	c.FollowsPolicy = AudienceNobody
	c.InvitesPolicy = AudienceNobody
	c.RepliesPolicy = AudienceEveryone
	return c
}

// PresetByName returns the preset config for a known name.
func PresetByName(name string) (Config, bool) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case PresetPublic:
		return PublicPreset(), true
	case PresetPrivate:
		return PrivatePreset(), true
	case PresetAnonymous:
		return AnonymousPreset(), true
	default:
		return Config{}, false
	}
}

// ParseConfig builds a Config from the stored preset/anonymous/visibility
// values. Missing or malformed values fall back to the public defaults, so a
// corrupted row cannot make a user *less* private than the explicit flags.
func ParseConfig(preset string, anonymous bool, raw []byte) Config {
	c := DefaultConfig()
	if name := strings.ToLower(strings.TrimSpace(preset)); name != "" {
		c.Preset = name
	}
	var present map[string]json.RawMessage
	if len(raw) > 0 && string(raw) != "{}" && string(raw) != "null" {
		_ = json.Unmarshal(raw, &c)
		_ = json.Unmarshal(raw, &present)
	}
	c.Anonymous = anonymous || c.Anonymous
	// Rows persisted before flair_visibility existed inherit the profile's own
	// audience so a closed profile never exposes a newly added flair to strangers
	// until the owner explicitly opens flair_visibility.
	if _, ok := present["flair_visibility"]; !ok {
		if _, hasProfileVis := present["profile_visibility"]; !hasProfileVis && c.Preset == PresetPrivate {
			c.FlairVisibility = AudienceFriends
		} else {
			c.FlairVisibility = c.ProfileVisibility
		}
	}
	c.normalize()
	return c
}

// parseConfigWithLegacy folds the legacy boolean columns into a config whose
// JSONB payload does not mention that field yet. This keeps rows written by the
// pre-v2 read/write paths (and any code still flipping a legacy column) as
// private as the old gates made them: an unset key inherits the old flag, an
// explicit v2 key always wins.
func parseConfigWithLegacy(preset string, anonymous bool, raw []byte, s Settings, showOnline bool) Config {
	c := ParseConfig(preset, anonymous, raw)
	if c.Anonymous {
		return c
	}
	var present map[string]json.RawMessage
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &present)
	}
	has := func(key string) bool {
		_, ok := present[key]
		return ok
	}
	if !has("profile_visibility") && s.PrivateProfile {
		c.ProfileVisibility = AudienceFriends
	}
	if !has("flair_visibility") {
		c.FlairVisibility = c.ProfileVisibility
	}
	if !has("avatar_visibility") && (s.PrivateProfile || s.PrivateHideAvatar) {
		c.AvatarVisibility = AudienceFriends
	}
	if !has("banner_visibility") && (s.PrivateProfile || s.PrivateHideAvatar) {
		c.BannerVisibility = AudienceFriends
	}
	if !has("theme_visibility") && (s.PrivateProfile || s.PrivateHideAvatar) {
		c.ThemeVisibility = AudienceFriends
	}
	if !has("counters_visibility") && (s.PrivateProfile || s.PrivateHideStats) {
		c.CountersVisibility = AudienceFriends
	}
	if !has("likes_received_visibility") && (s.PrivateProfile || s.PrivateHideStats) {
		c.LikesReceivedVisibility = AudienceFriends
	}
	if !has("stats_visibility") && (s.PrivateProfile || s.PrivateHideStats) {
		c.StatsVisibility = AudienceFriends
	}
	if !has("online_visibility") {
		if !showOnline {
			c.OnlineVisibility = AudienceNobody
		} else if s.PrivateProfile {
			c.OnlineVisibility = AudienceFriends
		}
	}
	if !has("last_seen_visibility") {
		if !showOnline {
			c.LastSeenVisibility = AudienceNobody
		} else if s.PrivateProfile {
			c.LastSeenVisibility = AudienceFriends
		}
	}
	// Badges legacy fallback matches migration 162: a private profile defaulted
	// its badge/nick-style audience to friends; an explicit v2 key always wins.
	if !has("badges_visibility") && s.PrivateProfile {
		c.BadgesVisibility = AudienceFriends
	}
	// Wall / threads / gifts / social graph / achievements legacy fallback
	// matches the old boolean gates and migration 162.
	if !has("wall_visibility") && (s.PrivateProfile || s.PrivateHideWall) {
		c.WallVisibility = AudienceFriends
	}
	if !has("threads_visibility") && s.PrivateProfile && s.PrivateHideThreads {
		c.ThreadsVisibility = AudienceFriends
		if !has("replies_visibility") {
			c.RepliesVisibility = AudienceFriends
		}
	}
	if !has("gifts_visibility") {
		if s.PrivateHideGifts {
			c.GiftsVisibility = AudienceNobody
		} else if s.PrivateProfile {
			c.GiftsVisibility = AudienceFriends
		}
	}
	if !has("friends_visibility") && s.PrivateProfile && s.PrivateHideFriends {
		c.FriendsVisibility = AudienceFriends
		if !has("subscribers_visibility") {
			c.SubscribersVisibility = AudienceFriends
		}
		if !has("subscriptions_visibility") {
			c.SubscriptionsVisibility = AudienceFriends
		}
	}
	if !has("achievements_visibility") {
		if s.PrivateHideAchievements {
			c.AchievementsVisibility = AudienceNobody
		} else if s.PrivateProfile {
			c.AchievementsVisibility = AudienceFriends
		}
	}
	return c
}

// Normalize applies the same fallbacks and anonymous-mode invariants as
// ParseConfig. The settings endpoint calls it on a client-supplied config
// before validation.
func (c *Config) Normalize() { c.normalize() }

func (c *Config) normalize() {
	if c.Preset == "" {
		c.Preset = PresetPublic
	}
	if c.DropsVisibility == "" {
		c.DropsVisibility = AudienceNobody
	}
	for _, a := range []*Audience{
		&c.ProfileVisibility, &c.AvatarVisibility, &c.BannerVisibility,
		&c.BioVisibility, &c.FlairVisibility, &c.CountersVisibility, &c.DropsVisibility, &c.JoinDateVisibility,
		&c.PublicIDVisibility, &c.BadgesVisibility, &c.ThemeVisibility,
		&c.OnlineVisibility, &c.LastSeenVisibility,
		&c.ThreadsVisibility, &c.RepliesVisibility, &c.WallVisibility,
		&c.LikesGivenVisibility, &c.LikesReceivedVisibility,
		&c.ReactionsVisibility, &c.AlbumsVisibility, &c.StoriesVisibility,
		&c.GiftsVisibility, &c.AchievementsVisibility, &c.StatsVisibility,
		&c.AvatarHistoryVisibility,
		&c.FriendsVisibility, &c.SubscribersVisibility, &c.SubscriptionsVisibility,
		&c.CommunitiesVisibility, &c.RolesVisibility,
		&c.WallPostsPolicy, &c.DMPolicy, &c.MentionsPolicy, &c.FollowsPolicy,
		&c.InvitesPolicy, &c.RepliesPolicy,
	} {
		switch *a {
		case AudienceEveryone, AudienceFriends, AudienceNobody:
		default:
			*a = AudienceEveryone
		}
	}
	if c.StatsMetrics == nil {
		c.StatsMetrics = map[string]bool{}
	}
	// Legacy pre-unified-stats configs used threads/postLikes/threadLikes/
	// replies. Fold them into the unified keys before filling defaults.
	if _, ok := c.StatsMetrics["comments"]; !ok {
		if v, has := c.StatsMetrics["replies"]; has {
			c.StatsMetrics["comments"] = v
		}
	}
	if _, ok := c.StatsMetrics["likes"]; !ok {
		c.StatsMetrics["likes"] = c.StatsMetrics["postLikes"] || c.StatsMetrics["threadLikes"]
	}
	for _, key := range StatsMetricKeys {
		if _, ok := c.StatsMetrics[key]; !ok {
			c.StatsMetrics[key] = false
		}
	}
	for _, legacy := range []string{"threads", "postLikes", "threadLikes", "replies"} {
		delete(c.StatsMetrics, legacy)
	}
	if c.Anonymous {
		// The anonymous identity is not a cosmetic badge: the profile and
		// social graph must never be readable as a person.
		c.ProfileVisibility = AudienceNobody
		c.AvatarVisibility = AudienceNobody
		c.BannerVisibility = AudienceNobody
		c.BioVisibility = AudienceNobody
		c.FlairVisibility = AudienceNobody
		c.CountersVisibility = AudienceNobody
		c.DropsVisibility = AudienceNobody
		c.JoinDateVisibility = AudienceNobody
		c.PublicIDVisibility = AudienceNobody
		c.BadgesVisibility = AudienceNobody
		c.ThemeVisibility = AudienceNobody
		c.OnlineVisibility = AudienceNobody
		c.LastSeenVisibility = AudienceNobody
		c.GiftsVisibility = AudienceNobody
		c.AchievementsVisibility = AudienceNobody
		c.StatsVisibility = AudienceNobody
		c.AlbumsVisibility = AudienceNobody
		c.StoriesVisibility = AudienceNobody
		c.AvatarHistoryVisibility = AudienceNobody
		c.FriendsVisibility = AudienceNobody
		c.SubscribersVisibility = AudienceNobody
		c.SubscriptionsVisibility = AudienceNobody
		c.CommunitiesVisibility = AudienceNobody
		c.RolesVisibility = AudienceNobody
		c.SearchUsers = false
		c.SearchByUsername = false
		c.SearchByPublicID = false
		c.ShowInLeaderboard = false
		c.ShowPassLevel = false
		c.ShowForwardUsername = false
	}
}

// Validate rejects malformed payloads from the settings endpoint.
func (c Config) Validate() error {
	if c.Preset != PresetPublic && c.Preset != PresetPrivate && c.Preset != PresetAnonymous && c.Preset != PresetCustom {
		return errors.New("invalid preset")
	}
	for _, a := range []Audience{
		c.ProfileVisibility, c.AvatarVisibility, c.BannerVisibility,
		c.BioVisibility, c.FlairVisibility, c.CountersVisibility, c.DropsVisibility, c.JoinDateVisibility,
		c.PublicIDVisibility, c.BadgesVisibility, c.ThemeVisibility,
		c.OnlineVisibility, c.LastSeenVisibility,
		c.ThreadsVisibility, c.RepliesVisibility, c.WallVisibility,
		c.LikesGivenVisibility, c.LikesReceivedVisibility,
		c.ReactionsVisibility, c.AlbumsVisibility, c.StoriesVisibility,
		c.GiftsVisibility, c.AchievementsVisibility, c.StatsVisibility,
		c.AvatarHistoryVisibility,
		c.FriendsVisibility, c.SubscribersVisibility, c.SubscriptionsVisibility,
		c.CommunitiesVisibility, c.RolesVisibility,
		c.WallPostsPolicy, c.DMPolicy, c.MentionsPolicy, c.FollowsPolicy,
		c.InvitesPolicy, c.RepliesPolicy,
	} {
		if a != AudienceEveryone && a != AudienceFriends && a != AudienceNobody {
			return errors.New("invalid audience")
		}
	}
	return nil
}

// HasFriendsAudience reports whether any visibility rule is friends-only. The
// batch resolver uses it to decide whether a friendship lookup is needed even
// when the legacy private-profile flags are all off.
func (c Config) HasFriendsAudience() bool {
	for _, a := range []Audience{
		c.ProfileVisibility, c.AvatarVisibility, c.BannerVisibility,
		c.BioVisibility, c.FlairVisibility, c.CountersVisibility, c.DropsVisibility, c.JoinDateVisibility,
		c.PublicIDVisibility, c.BadgesVisibility, c.ThemeVisibility,
		c.OnlineVisibility, c.LastSeenVisibility,
		c.ThreadsVisibility, c.RepliesVisibility, c.WallVisibility,
		c.LikesGivenVisibility, c.LikesReceivedVisibility,
		c.ReactionsVisibility, c.AlbumsVisibility, c.StoriesVisibility,
		c.GiftsVisibility, c.AchievementsVisibility, c.StatsVisibility,
		c.AvatarHistoryVisibility,
		c.FriendsVisibility, c.SubscribersVisibility, c.SubscriptionsVisibility,
		c.CommunitiesVisibility, c.RolesVisibility,
		c.WallPostsPolicy, c.DMPolicy, c.MentionsPolicy, c.FollowsPolicy,
		c.InvitesPolicy, c.RepliesPolicy,
	} {
		if a == AudienceFriends {
			return true
		}
	}
	return false
}

// AllowsFor answers the audience question for one resolved target. A block
// wins over every audience; the owner always passes.
func (v ProfileVisibility) AllowsFor(audience Audience, viewerID, targetID string) bool {
	if v.Blocked {
		return false
	}
	isOwner := viewerID != "" && viewerID == targetID
	isGuest := viewerID == ""
	return Allows(audience, isOwner, v.IsFriend, isGuest)
}

// AnonymousFor reports whether the target's identity must be redacted to the
// viewer. The owner keeps their own identity; a block is already an empty shell.
func (v ProfileVisibility) AnonymousFor(viewerID, targetID string) bool {
	return v.Config.Anonymous && !v.StaffView && viewerID != targetID
}

// Allows reports whether an audience value permits the viewer. The owner
// always passes; a block is handled by the caller before calling this.
func Allows(audience Audience, isOwner, isFriend, isGuest bool) bool {
	if isOwner {
		return true
	}
	switch audience {
	case AudienceEveryone, "":
		// An unset audience is the zero value of a Config that never got
		// normalized (a synthetic row, a test fixture). It must behave like the
		// documented default — public — not like "nobody".
		return true
	case AudienceFriends:
		return !isGuest && isFriend
	default:
		return false
	}
}

// VisibilityMap returns the JSONB payload stored in privacy_settings.visibility.
func (c Config) VisibilityMap() map[string]interface{} {
	raw, _ := json.Marshal(c)
	var out map[string]interface{}
	_ = json.Unmarshal(raw, &out)
	return out
}

// StatsVisibilityJSON returns the legacy stats_visibility payload.
func (c Config) StatsVisibilityJSON() []byte {
	raw, _ := json.Marshal(c.StatsMetrics)
	return raw
}

// LegacyColumns returns the old columns kept in sync for existing read paths
// that still consult them directly (wall media, search indexer, etc.).
func (c Config) LegacyColumns() map[string]interface{} {
	return map[string]interface{}{
		"private_profile":              c.ProfileVisibility != AudienceEveryone,
		"private_hide_avatar":          c.AvatarVisibility != AudienceEveryone,
		"private_hide_wall":            c.WallVisibility != AudienceEveryone,
		"private_hide_threads":         c.ThreadsVisibility != AudienceEveryone,
		"private_hide_stats":           c.CountersVisibility != AudienceEveryone,
		"private_hide_friends":         c.FriendsVisibility != AudienceEveryone,
		"private_hide_gifts":           c.GiftsVisibility != AudienceEveryone,
		"private_hide_achievements":    c.AchievementsVisibility != AudienceEveryone,
		"show_online_status":           c.OnlineVisibility == AudienceEveryone,
		"show_last_seen":               c.LastSeenVisibility == AudienceEveryone,
		"show_profile_wall":            c.WallVisibility != AudienceNobody,
		"allow_wall_posts_from_others": c.WallPostsPolicy != AudienceNobody,
		"show_profile_stats":           c.StatsVisibility != AudienceNobody,
		"show_detailed_stats":          c.ShowDetailedStats,
		"allow_direct_messages":        c.DMPolicy != AudienceNobody,
		"allow_private_messages":       c.DMPolicy != AudienceNobody,
		"hide_profile_from_search":     !c.SearchUsers,
		"allow_search_by_username":     c.SearchByUsername,
		"allow_search_by_id":           c.SearchByPublicID,
		"allow_search_by_secondary_id": c.SearchByPublicID,
		"visibility_profile":           c.ProfileVisibility != AudienceNobody,
		"anonymous_mode":               c.Anonymous,
		"remove_image_metadata":        c.StripMetadata,
		"stats_visibility":             c.StatsVisibilityJSON(),
	}
}
