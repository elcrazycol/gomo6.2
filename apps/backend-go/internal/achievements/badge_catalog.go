package achievements

// ProfileBadges returns the WPD-style profile badge catalog. These entries are
// deliberately separate from the quest ladders in default_catalog.go: they are
// marked ProfileBadge, carry no quest rewards, and are surfaced on the profile
// wall. Some ladders exist only where the tier itself is the flex (years on the
// site, spending, chests, polls, collected badges); everything else is a unique
// one-off badge.
func ProfileBadges() []*Group {
	perk := func(discount int) map[string]interface{} {
		return map[string]interface{}{"award_discount_pct": discount}
	}
	lootboxPerk := func(discount int) map[string]interface{} {
		return map[string]interface{}{"lootbox_discount_pct": discount}
	}
	lvl := func(level, threshold int, name, desc string, perks map[string]interface{}) Level {
		return Level{
			Level:          level,
			Threshold:      threshold,
			NameKey:        "achievements." + name + ".name",
			DescriptionKey: "achievements." + name + ".description",
			Perks:          perks,
		}
	}
	milestone := func(key, title, category, icon string, order int, typ Type, levels ...Level) *Group {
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
	single := func(key, title, category, icon string, order, threshold int, name, desc string, perks map[string]interface{}) *Group {
		return milestone(key, title, category, icon, order, TypeOneTime,
			Level{Level: 1, Threshold: threshold, NameKey: "achievements." + name + ".name", DescriptionKey: "achievements." + name + ".description", Perks: perks})
	}
	manual := func(key, title, category, icon, desc string, order int) *Group {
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

	return []*Group{
		// ── Tenure: the one classic year ladder ─────────────────────────────
		milestone("b_tenure", "b_tenure.title", "tenure", "clock", 100, TypeProgressive,
			lvl(1, 180, "b_tenure.1", "", nil),
			lvl(2, 365, "b_tenure.2", "", perk(1)),
			lvl(3, 730, "b_tenure.3", "", perk(1)),
			lvl(4, 1095, "b_tenure.4", "", perk(1)),
		),

		// ── Economy / spending ──────────────────────────────────────────────
		milestone("b_gifts_sent", "b_gifts_sent.title", "economy", "gift", 110, TypeProgressive,
			lvl(1, 1, "b_gifts_sent.1", "", nil),
			lvl(2, 10, "b_gifts_sent.2", "", perk(1)),
			lvl(3, 50, "b_gifts_sent.3", "", perk(1)),
			lvl(4, 150, "b_gifts_sent.4", "", perk(2)),
		),
		milestone("b_gifts_received", "b_gifts_received.title", "economy", "package-open", 111, TypeProgressive,
			lvl(1, 5, "b_gifts_received.1", "", nil),
			lvl(2, 25, "b_gifts_received.2", "", perk(1)),
			lvl(3, 100, "b_gifts_received.3", "", perk(1)),
		),
		milestone("b_spend_gems", "b_spend_gems.title", "economy", "gem", 112, TypeProgressive,
			lvl(1, 1000, "b_spend_gems.1", "", perk(1)),
			lvl(2, 10000, "b_spend_gems.2", "", perk(2)),
			lvl(3, 100000, "b_spend_gems.3", "", perk(2)),
			lvl(4, 1000000, "b_spend_gems.4", "", perk(3)),
		),
		milestone("b_chests", "b_chests.title", "economy", "package-open", 113, TypeProgressive,
			lvl(1, 10, "b_chests.1", "", lootboxPerk(1)),
			lvl(2, 50, "b_chests.2", "", lootboxPerk(1)),
			lvl(3, 150, "b_chests.3", "", lootboxPerk(1)),
			lvl(4, 300, "b_chests.4", "", lootboxPerk(1)),
		),
		single("b_gift_upgrade", "b_gift_upgrade.title", "economy", "sparkles", 114, 1, "b_gift_upgrade.1", "", nil),

		// ── Collections ─────────────────────────────────────────────────────
		milestone("b_emoji_creator", "b_emoji_creator.title", "collection", "palette", 120, TypeProgressive,
			lvl(1, 1, "b_emoji_creator.1", "", nil),
			lvl(2, 10, "b_emoji_creator.2", "", nil),
			lvl(3, 50, "b_emoji_creator.3", "", perk(1)),
			lvl(4, 100, "b_emoji_creator.4", "", perk(2)),
		),
		milestone("b_polls", "b_polls.title", "collection", "file-text", 121, TypeProgressive,
			lvl(1, 10, "b_polls.1", "", nil),
			lvl(2, 50, "b_polls.2", "", nil),
			lvl(3, 150, "b_polls.3", "", nil),
			lvl(4, 500, "b_polls.4", "", nil),
		),
		single("b_avatar_history", "b_avatar_history.title", "collection", "camera", 122, 10, "b_avatar_history.1", "", nil),
		single("b_profile_styled", "b_profile_styled.title", "collection", "zap", 123, 1, "b_profile_styled.1", "", nil),
		single("b_featured", "b_featured.title", "collection", "crown", 124, 1, "b_featured.1", "", perk(1)),

		// ── Meta: collecting the collection ─────────────────────────────────
		milestone("b_badge_count", "b_badge_count.title", "meta", "trophy", 130, TypeProgressive,
			lvl(1, 10, "b_badge_count.1", "", perk(1)),
			lvl(2, 25, "b_badge_count.2", "", perk(1)),
			lvl(3, 50, "b_badge_count.3", "", perk(2)),
			lvl(4, 100, "b_badge_count.4", "", perk(2)),
			lvl(5, 200, "b_badge_count.5", "", perk(3)),
		),

		// ── Content: single milestones, never a 1/2/10 ladder ───────────────
		single("b_first_thread", "b_first_thread.title", "content", "message-square", 140, 1, "b_first_thread.1", "", nil),
		single("b_threads_100", "b_threads_100.title", "content", "layers", 141, 100, "b_threads_100.1", "", perk(1)),
		single("b_comments_1000", "b_comments_1000.title", "content", "message-circle", 142, 1000, "b_comments_1000.1", "", perk(1)),
		single("b_likes_given_1000", "b_likes_given_1000.title", "content", "heart", 143, 1000, "b_likes_given_1000.1", "", nil),
		single("b_likes_received_1000", "b_likes_received_1000.title", "content", "thumbs-up", 144, 1000, "b_likes_received_1000.1", "", perk(1)),
		single("b_media_100", "b_media_100.title", "content", "image", 145, 100, "b_media_100.1", "", nil),
		single("b_wall_posts_500", "b_wall_posts_500.title", "content", "repeat", 146, 500, "b_wall_posts_500.1", "", nil),

		// ── Community / social ───────────────────────────────────────────────
		single("b_friends_10", "b_friends_10.title", "community", "users", 150, 10, "b_friends_10.1", "", nil),
		single("b_followers_100", "b_followers_100.title", "social", "user-plus", 151, 100, "b_followers_100.1", "", nil),
		single("b_subs_joined_20", "b_subs_joined_20.title", "community", "flag", 152, 20, "b_subs_joined_20.1", "", nil),
		single("b_sub_created", "b_sub_created.title", "community", "flag", 153, 1, "b_sub_created.1", "", nil),
		single("b_streak_30", "b_streak_30.title", "social", "flame", 154, 30, "b_streak_30.1", "", nil),

		// ── Secret badges ────────────────────────────────────────────────────
		{
			Key:          "b_grass",
			TitleKey:     "achievements.b_grass.title",
			Category:     CategorySecret,
			Icon:         "shower-head",
			Kind:         KindMilestone,
			Origin:       OriginCode,
			ProfileBadge: true,
			Secret:       true,
			SortOrder:    160,
			Type:         TypeOneTime,
			Stat:         StatDerived,
			Levels:       []Level{{Level: 1, Threshold: 1, NameKey: "achievements.b_grass.1.name", DescriptionKey: "achievements.b_grass.1.description"}},
		},
		{
			Key:          "b_night_watch",
			TitleKey:     "achievements.b_night_watch.title",
			Category:     CategorySecret,
			Icon:         "moon-star",
			Kind:         KindMilestone,
			Origin:       OriginCode,
			ProfileBadge: true,
			Secret:       true,
			SortOrder:    161,
			Type:         TypeOneTime,
			Stat:         StatDerived,
			Levels:       []Level{{Level: 1, Threshold: 1, NameKey: "achievements.b_night_watch.1.name", DescriptionKey: "achievements.b_night_watch.1.description"}},
		},
		{
			Key:          "b_anon_gift",
			TitleKey:     "achievements.b_anon_gift.title",
			Category:     CategorySecret,
			Icon:         "ghost",
			Kind:         KindMilestone,
			Origin:       OriginCode,
			ProfileBadge: true,
			Secret:       true,
			SortOrder:    162,
			Type:         TypeOneTime,
			Stat:         StatDerived,
			Levels:       []Level{{Level: 1, Threshold: 1, NameKey: "achievements.b_anon_gift.1.name", DescriptionKey: "achievements.b_anon_gift.1.description"}},
		},

		// ── Hand-granted / event badges (admin grants them) ─────────────────
		manual("b_award_bug_hunter", "b_award_bug_hunter.title", "event", "bug", "b_award_bug_hunter.description", 170),
		manual("b_award_idea_guy", "b_award_idea_guy.title", "event", "sparkles", "b_award_idea_guy.description", 171),
		manual("b_award_translator", "b_award_translator.title", "event", "scroll-text", "b_award_translator.description", 172),
		manual("b_award_survivor", "b_award_survivor.title", "event", "shield", "b_award_survivor.description", 173),
		manual("b_award_founder", "b_award_founder.title", "event", "crown", "b_award_founder.description", 174),
		manual("b_award_keeper", "b_award_keeper.title", "community", "flag", "b_award_keeper.description", 175),
	}
}
