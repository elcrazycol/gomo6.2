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

	if raw, ok := cols["stats_visibility"].([]byte); !ok || len(raw) == 0 || string(raw) != `{"aura":false,"comments":false,"likes":false,"posts":true,"time":false}` {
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
	if !public.ShowForwardUsername {
		t.Fatal("public preset should show @username in forwards by default")
	}
	if AnonymousPreset().ShowForwardUsername {
		t.Fatal("anonymous preset must hide @username in forwards")
	}
	if !DefaultConfig().ShowForwardUsername {
		t.Fatal("default config should show @username in forwards")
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

func TestFlairVisibility_ConfigSemantics(t *testing.T) {
	if PublicPreset().FlairVisibility != AudienceEveryone {
		t.Fatalf("public preset flair_visibility = %q, want everyone", PublicPreset().FlairVisibility)
	}
	if PrivatePreset().FlairVisibility != AudienceFriends {
		t.Fatalf("private preset flair_visibility = %q, want friends", PrivatePreset().FlairVisibility)
	}
	if AnonymousPreset().FlairVisibility != AudienceNobody {
		t.Fatalf("anonymous preset flair_visibility = %q, want nobody", AnonymousPreset().FlairVisibility)
	}

	// Pre-flair v2 rows inherit profile_visibility when flair_visibility is absent.
	inherited := ParseConfig("custom", false, []byte(`{"profile_visibility":"friends"}`))
	if inherited.FlairVisibility != AudienceFriends {
		t.Fatalf("missing flair_visibility should inherit profile_visibility=friends, got %q", inherited.FlairVisibility)
	}

	// Legacy private_profile row without v2 keys also folds flair_visibility to friends.
	legacyFolded := parseConfigWithLegacy("public", false, []byte(`{}`), Settings{PrivateProfile: true}, true)
	if legacyFolded.FlairVisibility != AudienceFriends {
		t.Fatalf("legacy private_profile should fold flair_visibility to friends, got %q", legacyFolded.FlairVisibility)
	}

	// Explicit flair_visibility wins over profile_visibility.
	explicit := parseConfigWithLegacy("custom", false, []byte(`{"profile_visibility":"friends","flair_visibility":"everyone"}`), Settings{PrivateProfile: true}, true)
	if explicit.FlairVisibility != AudienceEveryone {
		t.Fatalf("explicit flair_visibility must win, got %q", explicit.FlairVisibility)
	}

	// HasFriendsAudience must trigger friendship lookup when only flair_visibility is friends.
	onlyFlairFriends := DefaultConfig()
	if onlyFlairFriends.HasFriendsAudience() {
		t.Fatal("default config should have no friends audience")
	}
	onlyFlairFriends.FlairVisibility = AudienceFriends
	if !onlyFlairFriends.HasFriendsAudience() {
		t.Fatal("HasFriendsAudience must return true when flair_visibility=friends")
	}

	// Validate rejects bogus flair_visibility.
	invalid := DefaultConfig()
	invalid.FlairVisibility = Audience("vip")
	if err := invalid.Validate(); err == nil {
		t.Fatal("expected Validate to reject invalid flair_visibility")
	}
}

func TestDropsVisibilityDefaultsClosed(t *testing.T) {
	if DefaultConfig().DropsVisibility != AudienceNobody {
		t.Fatalf("default drops_visibility must be nobody, got %q", DefaultConfig().DropsVisibility)
	}
	if PublicPreset().DropsVisibility != AudienceNobody {
		t.Fatal("public preset must keep the drops balance closed by default")
	}
	if got := ParseConfig("custom", false, []byte(`{}`)).DropsVisibility; got != AudienceNobody {
		t.Fatalf("legacy rows without drops_visibility must stay closed, got %q", got)
	}
	cfg := ParseConfig("custom", false, []byte(`{"drops_visibility":"everyone"}`))
	if cfg.DropsVisibility != AudienceEveryone {
		t.Fatalf("explicit drops_visibility must win, got %q", cfg.DropsVisibility)
	}
	friends := ParseConfig("custom", false, []byte(`{"drops_visibility":"friends"}`))
	if !friends.HasFriendsAudience() {
		t.Fatal("friends-only drops visibility must request the friendship lookup")
	}
	value := Config{}
	value.Normalize()
	if value.DropsVisibility != AudienceNobody {
		t.Fatalf("empty drops_visibility must normalize to nobody, got %q", value.DropsVisibility)
	}
}
