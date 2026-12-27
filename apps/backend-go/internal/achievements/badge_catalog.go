package achievements

// ProfileBadges returns the profile badge catalog — the single badge system
// after the quest rework. Every badge is auto-unlocked from a derived live
// metric (milestones) or hand-granted by staff (awards). Badges carry no
// currency rewards and no perks (until a real sink/shop exists); the only
// thing they grant is status and a place on the profile wall.
func ProfileBadges() []*Group {
	lvl := func(level, threshold int, name string) Level {
		return Level{
			Level:          level,
			Threshold:      threshold,
			NameKey:        "achievements." + name + ".name",
			DescriptionKey: "achievements." + name + ".description",
		}
	}
	milestone := func(key, category, icon string, order int, typ Type, levels ...Level) *Group {
		return &Group{
			Key:          key,
			TitleKey:     "achievements." + key + ".title",
			Category:     Category(category),
			Icon:         icon,
			Kind:         KindMilestone,
			Origin:       OriginCode,
			ProfileBadge: true,
			SortOrder:    order,
			Type:         typ,
			Stat:         StatDerived,
			Levels:       levels,
		}
	}
	single := func(key, category, icon string, order, threshold int, name string) *Group {
		return milestone(key, category, icon, order, TypeOneTime, lvl(1, threshold, name))
	}
	manual := func(key, category, icon, desc string, order int) *Group {
		return &Group{
			Key:            key,
			TitleKey:       "achievements." + key + ".title",
			DescriptionKey: "achievements." + key + ".description",
			Category:       Category(category),
			Icon:           icon,
			Kind:           KindAward,
			Origin:         OriginCode,
			ProfileBadge:   true,
			SortOrder:      order,
		}
	}
	secret := func(key, icon string, order int) *Group {
		return &Group{
			Key:          key,
			TitleKey:     "achievements." + key + ".title",
			Category:     CategorySecret,
			Icon:         icon,
			Kind:         KindMilestone,
			Origin:       OriginCode,
			ProfileBadge: true,
			Secret:       true,
			SortOrder:    order,
			Type:         TypeOneTime,
			Stat:         StatDerived,
			Levels:       []Level{{Level: 1, Threshold: 1, NameKey: "achievements." + key + ".1.name", DescriptionKey: "achievements." + key + ".1.description"}},
		}
	}

	return []*Group{
		// ── Tenure: the one classic year ladder ─────────────────────────────
		milestone("b_tenure", "tenure", "clock", 100, TypeProgressive,
			lvl(1, 365, "b_tenure.1"),
			lvl(2, 730, "b_tenure.2"),
			lvl(3, 1095, "b_tenure.3"),
			lvl(4, 1460, "b_tenure.4"),
			lvl(5, 1825, "b_tenure.5"),
		),

		// ── Economy / spending ──────────────────────────────────────────────
		milestone("b_spend_drops", "economy", "coins", 110, TypeProgressive,
			lvl(1, 500, "b_spend_drops.1"),
			lvl(2, 2500, "b_spend_drops.2"),
			lvl(3, 10000, "b_spend_drops.3"),
			lvl(4, 50000, "b_spend_drops.4"),
		),
		single("b_gift_upgrade", "economy", "sparkles", 114, 1, "b_gift_upgrade.1"),

		// ── Collections ─────────────────────────────────────────────────────
		milestone("b_emoji_creator", "collection", "palette", 120, TypeProgressive,
			lvl(1, 10, "b_emoji_creator.1"),
			lvl(2, 50, "b_emoji_creator.2"),
			lvl(3, 100, "b_emoji_creator.3"),
			lvl(4, 300, "b_emoji_creator.4"),
		),
		single("b_avatar_history", "collection", "camera", 122, 10, "b_avatar_history.1"),
		single("b_profile_styled", "collection", "zap", 123, 1, "b_profile_styled.1"),
		single("b_featured", "collection", "crown", 124, 1, "b_featured.1"),

		// ── Meta: collecting the collection ─────────────────────────────────
		milestone("b_badge_count", "meta", "trophy", 130, TypeProgressive,
			lvl(1, 10, "b_badge_count.1"),
			lvl(2, 25, "b_badge_count.2"),
			lvl(3, 50, "b_badge_count.3"),
			lvl(4, 100, "b_badge_count.4"),
			lvl(5, 200, "b_badge_count.5"),
		),

		// ── Content: posts, comments, media, wall ───────────────────────────
		single("b_first_thread", "content", "message-square", 140, 1, "b_first_thread.1"),
		milestone("b_entries", "content", "layers", 141, TypeProgressive,
			lvl(1, 50, "b_entries.1"),
			lvl(2, 150, "b_entries.2"),
			lvl(3, 300, "b_entries.3"),
			lvl(4, 500, "b_entries.4"),
			lvl(5, 1000, "b_entries.5"),
		),
		milestone("b_comments", "content", "message-circle", 142, TypeProgressive,
			lvl(1, 15, "b_comments.1"),
			lvl(2, 50, "b_comments.2"),
			lvl(3, 150, "b_comments.3"),
			lvl(4, 300, "b_comments.4"),
			lvl(5, 500, "b_comments.5"),
		),
		single("b_media_100", "content", "image", 145, 100, "b_media_100.1"),
		milestone("b_wall_posts", "content", "repeat", 146, TypeProgressive,
			lvl(1, 50, "b_wall_posts.1"),
			lvl(2, 150, "b_wall_posts.2"),
			lvl(3, 300, "b_wall_posts.3"),
			lvl(4, 500, "b_wall_posts.4"),
			lvl(5, 1000, "b_wall_posts.5"),
		),

		// ── Community ────────────────────────────────────────────────────────
		single("b_sub_created", "community", "flag", 153, 1, "b_sub_created.1"),

		// ── Secret badges ────────────────────────────────────────────────────
		secret("b_grass", "shower-head", 160),
		secret("b_night_watch", "moon-star", 161),
		secret("b_anon_gift", "ghost", 162),

		// ── Hand-granted / event badges (admin grants them) ─────────────────
		manual("b_award_bug_hunter", "event", "bug", "b_award_bug_hunter.description", 170),
		manual("b_award_idea_guy", "event", "sparkles", "b_award_idea_guy.description", 171),
		manual("b_award_translator", "event", "scroll-text", "b_award_translator.description", 172),
		manual("b_award_keeper", "community", "flag", "b_award_keeper.description", 175),
	}
}
