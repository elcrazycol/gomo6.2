package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func questProgressRows() *sqlmock.Rows {
	levels, _ := json.Marshal([]achievements.Level{
		{Level: 1, Threshold: 1, NameKey: "k", DescriptionKey: "d",
			Rewards: []achievements.Reward{{Kind: achievements.RewardGems, Amount: 10}}},
	})
	claimed, _ := json.Marshal([]int{})
	return sqlmock.NewRows([]string{
		"group_key", "title", "category", "icon", "sort_order",
		"current_level", "progress_current", "levels", "claimed",
	}).AddRow("qs_avatar", "t", "profile", "smile", 1, 1, 1, string(levels), string(claimed))
}

func TestQuestsProgress_ReturnsProfileBadges(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	cat, err := achievements.NewCatalog([]*achievements.Group{
		{
			Key: "qs_avatar", TitleKey: "t", Category: achievements.CategoryProfile,
			Icon: "smile", Kind: achievements.KindMilestone, Type: achievements.TypeOneTime,
			Stat: achievements.StatCounter, Track: achievements.TrackFirstSteps, SortOrder: 1,
			Levels: []achievements.Level{
				{Level: 1, Threshold: 1, NameKey: "k", DescriptionKey: "d",
					Rewards: []achievements.Reward{{Kind: achievements.RewardGems, Amount: 10}}},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	h := NewQuestsHandler(db, achievements.New(db, cat))

	mock.ExpectQuery("FROM achievements a").WithArgs("u1").WillReturnRows(questProgressRows())
	mock.ExpectQuery("SELECT COALESCE\\(drops").WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(30))

	c, rec := testutil.NewGETContextWithClaims("/api/v1/quests/progress", nil, &auth.Claims{UserID: "u1"})
	h.GetProgress(c)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Data struct {
			Drops          int  `json:"drops"`
			Frozen         bool `json:"frozen"`
			UnclaimedCount int  `json:"unclaimed_count"`
			Quests         []struct {
				GroupKey string `json:"group_key"`
				Track    string `json:"track"`
				Levels   []struct {
					Completed bool `json:"completed"`
					Claimed   bool `json:"claimed"`
					CanClaim  bool `json:"can_claim"`
				} `json:"levels"`
			} `json:"quests"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Data.Drops != 30 || body.Data.UnclaimedCount != 0 || body.Data.Frozen {
		t.Errorf("unexpected payload: drops=%d unclaimed=%d frozen=%v", body.Data.Drops, body.Data.UnclaimedCount, body.Data.Frozen)
	}
	if len(body.Data.Quests) != 1 || body.Data.Quests[0].Track != "first_steps" {
		t.Fatalf("unexpected quests payload: %+v", body.Data.Quests)
	}
	lvl := body.Data.Quests[0].Levels[0]
	if !lvl.Completed || lvl.Claimed || lvl.CanClaim {
		t.Errorf("expected completed but frozen (no can_claim), got %+v", lvl)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}

func otherUserQuestProgressMock(mock sqlmock.Sqlmock, viewerID, targetID, dropsVisibility string, drops int) {
	// CanViewUserAchievements: block check + visibility config (achievements
	// everyone for the fixture).
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM user_blocks WHERE blocker_id = \$1 AND blocked_id = \$2\)`).
		WithArgs(targetID, viewerID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT COALESCE\(preset, 'public'\)`).
		WithArgs(targetID).
		WillReturnRows(sqlmock.NewRows([]string{
			"preset", "anonymous_mode", "visibility", "show_online_status",
			"private_profile", "private_hide_avatar", "private_hide_wall",
			"private_hide_threads", "private_hide_stats", "private_hide_friends",
			"private_hide_gifts", "private_hide_achievements",
		}).AddRow("custom", false, []byte(`{"achievements_visibility":"everyone"}`), true,
			false, false, false, false, false, false, false, false))
	mock.ExpectQuery(`SELECT u\.id::text, COALESCE\(ps\.private_profile, false\)`).
		WithArgs(sqlmock.AnyArg(), viewerID).
		WillReturnRows(sqlmock.NewRows([]string{
			"user_id", "private_profile", "private_hide_avatar", "private_hide_stats",
			"show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me",
		}).AddRow(targetID, false, false, false, true, "custom", false,
			[]byte(`{"drops_visibility":"`+dropsVisibility+`"}`), false, false))
	mock.ExpectQuery(`FROM achievements a`).WithArgs(targetID).WillReturnRows(questProgressRows())
	if dropsVisibility == "everyone" {
		mock.ExpectQuery(`SELECT COALESCE\(drops, 0\) FROM users WHERE id = \$1`).
			WithArgs(targetID).
			WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(drops))
	}
	mock.ExpectQuery(`SELECT COALESCE\(MAX\(updated_at\)::text, ''\) FROM achievements`).
		WillReturnRows(sqlmock.NewRows([]string{"ts"}).AddRow("2026-12-27"))
}

func TestQuestsProgress_OtherUserDropsHonorsVisibility(t *testing.T) {
	for _, tc := range []struct {
		name       string
		visibility string
		wantDrops  bool
	}{
		{"nobody hides drops", "nobody", false},
		{"everyone shows drops", "everyone", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			h := NewQuestsHandler(db, nil)
			otherUserQuestProgressMock(mock, "viewer-1", "target-2", tc.visibility, 77)

			c, rec := testutil.NewGETContextWithClaims(
				"/api/v1/quests/progress?user_id=target-2", nil,
				&auth.Claims{UserID: "viewer-1"},
			)
			h.GetProgress(c)
			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
			}
			var body struct {
				Data struct {
					Drops *int `json:"drops"`
				} `json:"data"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if tc.wantDrops {
				if body.Data.Drops == nil || *body.Data.Drops != 77 {
					t.Fatalf("expected drops 77, got %v", body.Data.Drops)
				}
			} else if body.Data.Drops != nil {
				t.Fatalf("drops must be hidden when drops_visibility=nobody, got %d", *body.Data.Drops)
			}
		})
	}
}

func TestLegacyQuestRewardEndpointsAreFrozen(t *testing.T) {
	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := NewQuestsHandler(db, nil)
	claims := &auth.Claims{UserID: "u1"}

	c, rec := testutil.NewPOSTContext("/api/v1/quests/claim", map[string]interface{}{"quest_key": "qs_avatar", "level": 1}, claims, nil)
	h.Claim(c)
	if rec.Code != http.StatusGone {
		t.Fatalf("claim: expected 410, got %d", rec.Code)
	}

	c, rec = testutil.NewPOSTContext("/api/v1/quests/reconcile", nil, claims, nil)
	h.Reconcile(c)
	if rec.Code != http.StatusGone {
		t.Fatalf("reconcile: expected 410, got %d", rec.Code)
	}

	c, rec = testutil.NewPOSTContext("/api/v1/quests/chests/c1/open", nil, claims, map[string]string{"id": "c1"})
	h.OpenChest(c)
	if rec.Code != http.StatusGone {
		t.Fatalf("chest open: expected 410, got %d", rec.Code)
	}
}
