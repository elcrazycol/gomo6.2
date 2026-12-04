package privacy

import "testing"

// TestLegacyColumns_MirrorV2Config guards the bridge between the v2 JSONB
// config and the boolean columns the older read paths still consult. A drift
// here ships fake toggles: the UI writes `visibility`, an old gate reads the
// boolean, and the setting silently does nothing.
func TestLegacyColumns_MirrorV2Config(t *testing.T) {
	cfg := DefaultConfig()
	cfg.ProfileVisibility = AudienceFriends
	cfg.AvatarVisibility = AudienceNobody
	cfg.WallVisibility = AudienceFriends
	cfg.ThreadsVisibility = AudienceNobody
	cfg.CountersVisibility = AudienceFriends
	cfg.FriendsVisibility = AudienceNobody
	cfg.GiftsVisibility = AudienceFriends
	cfg.AchievementsVisibility = AudienceFriends
	cfg.OnlineVisibility = AudienceNobody
	cfg.LastSeenVisibility = AudienceFriends
	cfg.WallPostsPolicy = AudienceNobody
	cfg.StatsVisibility = AudienceNobody
	cfg.DMPolicy = AudienceNobody
	cfg.SearchUsers = false
	cfg.SearchByUsername = false
	cfg.SearchByPublicID = false
	cfg.ShowDetailedStats = true
	cfg.StripMetadata = false
	cfg.StatsMetrics["posts"] = true

	cols := cfg.LegacyColumns()

	expectBool := func(key string, want bool) {
		t.Helper()
		if got, _ := cols[key].(bool); got != want {
			t.Errorf("%s = %v, want %v", key, cols[key], want)
		}
	}
	expectBool("private_profile", true)
	expectBool("private_hide_avatar", true)
	expectBool("private_hide_wall", true)
	expectBool("private_hide_threads", true)
	expectBool("private_hide_stats", true)
	expectBool("private_hide_friends", true)
	expectBool("private_hide_gifts", true)
	expectBool("private_hide_achievements", true)
	expectBool("show_online_status", false)
	expectBool("show_last_seen", false)
	expectBool("show_profile_wall", true)
	expectBool("allow_wall_posts_from_others", false)
	expectBool("show_profile_stats", false)
	expectBool("show_detailed_stats", true)
	expectBool("allow_direct_messages", false)
	expectBool("hide_profile_from_search", true)
	expectBool("allow_search_by_username", false)
	expectBool("allow_search_by_id", false)
	expectBool("remove_image_metadata", false)

	if raw, ok := cols["stats_visibility"].([]byte); !ok || len(raw) == 0 || string(raw) != `{"garma":false,"postLikes":false,"posts":true,"replies":false,"threadLikes":false,"threads":false,"time":false}` {
		t.Fatalf("stats_visibility should carry the per-metric map, got %s", raw)
	}
}

// TestParseConfigWithLegacy_DoesNotOverrideExplicitKeys pins the migration
// contract: an explicit v2 key wins, a key the payload does not mention
// inherits the old boolean.
func TestParseConfigWithLegacy_DoesNotOverrideExplicitKeys(t *testing.T) {
	legacy := Settings{PrivateProfile: true, PrivateHideAvatar: true, PrivateHideStats: true}
	cfg := parseConfigWithLegacy("custom", false, []byte(`{"avatar_visibility":"everyone"}`), legacy, true)

	if cfg.ProfileVisibility != AudienceFriends {
		t.Fatalf("an unset profile_visibility should inherit private_profile, got %q", cfg.ProfileVisibility)
	}
	if cfg.AvatarVisibility != AudienceEveryone {
		t.Fatalf("an explicit avatar_visibility must win, got %q", cfg.AvatarVisibility)
	}
	if cfg.CountersVisibility != AudienceFriends {
		t.Fatalf("counters should inherit private_hide_stats, got %q", cfg.CountersVisibility)
	}
}

// TestParseConfigWithLegacy_AnonymousSkipsLegacy keeps anonymous mode absolute:
// a legacy private_hide_avatar=false can never re-open the identity.
func TestParseConfigWithLegacy_AnonymousSkipsLegacy(t *testing.T) {
	cfg := parseConfigWithLegacy("anonymous", true, []byte(`{}`), Settings{}, true)
	if !cfg.Anonymous {
		t.Fatal("expected anonymous mode")
	}
	if cfg.ProfileVisibility != AudienceNobody || cfg.AvatarVisibility != AudienceNobody {
		t.Fatalf("anonymous mode must hide the identity, got %+v", cfg)
	}
}

// TestPresets_AreMutuallyExclusive pins the semantics the UI relies on: each
// preset is a complete, self-consistent configuration.
func TestPresets_AreMutuallyExclusive(t *testing.T) {
	public := PublicPreset()
	if public.ProfileVisibility != AudienceEveryone || public.SearchUsers != true {
		t.Fatalf("public preset should be open: %+v", public)
	}
	private := PrivatePreset()
	if private.ProfileVisibility != AudienceFriends || private.DMPolicy != AudienceFriends || private.SearchUsers != false {
		t.Fatalf("private preset should be friends-only: %+v", private)
	}
	anonymous := AnonymousPreset()
	if !anonymous.Anonymous || anonymous.ProfileVisibility != AudienceNobody || anonymous.SearchUsers != false {
		t.Fatalf("anonymous preset should be absent: %+v", anonymous)
	}
	if anonymous.ThreadsVisibility != AudienceEveryone {
		t.Fatalf("anonymous content must stay readable as anon, got %q", anonymous.ThreadsVisibility)
	}
}
