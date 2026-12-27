package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
)

const (
	tagAID   = "11111111-1111-1111-1111-111111111111"
	tagBID   = "22222222-2222-2222-2222-222222222222"
	tagCID   = "33333333-3333-3333-3333-333333333333"
	thread1  = "44444444-4444-4444-4444-444444444444"
	thread2  = "55555555-5555-5555-5555-555555555555"
	tagAdmin = "admin-1"
)

func setupTagsHandler(t *testing.T) (*TagsHandler, sqlmock.Sqlmock) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled mock expectations: %v", err)
		}
		db.Close()
	})
	return NewTagsHandler(db), mock
}

func tagAdminClaims() *auth.Claims {
	return &auth.Claims{UserID: tagAdmin, Username: "admin"}
}

func expectTagAdmin(mock sqlmock.Sqlmock, ok bool) {
	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role = 'admin'\)`).
		WithArgs(tagAdmin).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(ok))
}

func expectAdminTagLock(mock sqlmock.Sqlmock, id, slug, name, status string, merged interface{}) {
	mock.ExpectQuery(`SELECT id::text, slug, name, status, merged_into::text\s+FROM tags WHERE id = \$1 FOR UPDATE`).
		WithArgs(id).
		WillReturnRows(sqlmock.NewRows([]string{"id", "slug", "name", "status", "merged_into"}).
			AddRow(id, slug, name, status, merged))
}

func TestAdminListTags_ShowsCanonicalAndAliases(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectQuery(`SELECT t\.id::text, t\.slug, t\.name, t\.status,`).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "slug", "name", "status", "merged_into", "merged_slug", "merged_name", "cnt",
		}).
			AddRow(tagAID, "alpha", "Альфа", "trusted", "", "", "", 3).
			AddRow(tagBID, "beta", "Бета", "alias", tagAID, "alpha", "Альфа", 0))

	c, w := newGETContextWithClaims("/api/v1/admin/tags", nil, tagAdminClaims())
	h.AdminListTags(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Data struct {
			Items []adminTagItem `json:"items"`
			Total int            `json:"total"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	if resp.Data.Total != 2 || len(resp.Data.Items) != 2 {
		t.Fatalf("expected 2 tags, got %+v", resp.Data)
	}
	alpha, beta := resp.Data.Items[0], resp.Data.Items[1]
	if alpha.ThreadCount != 3 || len(alpha.Aliases) != 1 || alpha.Aliases[0].ID != tagBID {
		t.Fatalf("expected alpha alias list to contain beta, got %+v", alpha)
	}
	if beta.CanonicalID != tagAID || beta.CanonicalSlug != "alpha" || beta.MergedInto == nil || *beta.MergedInto != tagAID {
		t.Fatalf("expected beta canonical alpha, got %+v", beta)
	}
}

func TestAdminListTags_RejectsNonAdmin(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, false)
	c, w := newGETContextWithClaims("/api/v1/admin/tags", nil, tagAdminClaims())
	h.AdminListTags(c)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}

func TestAliasTag_MovesThreadsChildrenAndPromotesPendingTarget(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	expectAdminTagLock(mock, tagBID, "beta", "Бета", "pending", nil)
	mock.ExpectQuery(`SELECT id::text FROM tags WHERE merged_into = \$1 FOR UPDATE`).
		WithArgs(tagAID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(tagCID))
	mock.ExpectQuery(`SELECT DISTINCT thread_id::text FROM thread_tags\s+WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id"}).AddRow(thread1).AddRow(thread2))
	mock.ExpectExec(`UPDATE tags SET merged_into = \$2, updated_at = NOW\(\)\s+WHERE id = ANY\(\$1::uuid\[\]\) AND id != \$2`).
		WithArgs(sqlmock.AnyArg(), tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET merged_into = \$2, updated_at = NOW\(\)\s+WHERE merged_into = \$1 AND id != \$2`).
		WithArgs(tagAID, tagBID).WillReturnResult(sqlmock.NewResult(0, 2))
	mock.ExpectExec(`INSERT INTO thread_tags \(thread_id, tag_id\)\s+SELECT thread_id, \$2 FROM thread_tags WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg(), tagBID).WillReturnResult(sqlmock.NewResult(0, 2))
	mock.ExpectExec(`DELETE FROM thread_tags WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).WillReturnResult(sqlmock.NewResult(0, 2))
	mock.ExpectExec(`UPDATE tags SET status = 'trusted', updated_at = NOW\(\) WHERE id = \$1 AND status = 'pending'`).
		WithArgs(tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET status = 'alias', merged_into = \$2, updated_at = NOW\(\)\s+WHERE id = \$1`).
		WithArgs(tagAID, tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE threads t`).
		WithArgs(thread1, thread2).WillReturnResult(sqlmock.NewResult(0, 2))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs(tagAdmin, "tag_alias", tagAID, "#alpha → #beta", "trusted", "beta").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/alias",
		map[string]string{"target_tag_id": tagBID}, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.AliasTag(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestAliasTag_PromotesExistingAliasToNewPrimary(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	// B is currently an alias of A -> choosing B as the target swaps roles.
	expectAdminTagLock(mock, tagBID, "beta", "Бета", "alias", tagAID)
	mock.ExpectQuery(`SELECT id::text FROM tags WHERE merged_into = \$1 FOR UPDATE`).
		WithArgs(tagAID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(tagBID).AddRow(tagCID))
	mock.ExpectQuery(`SELECT DISTINCT thread_id::text FROM thread_tags\s+WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id"}).AddRow(thread1))
	mock.ExpectExec(`UPDATE tags SET merged_into = \$2, updated_at = NOW\(\)\s+WHERE id = ANY\(\$1::uuid\[\]\) AND id != \$2`).
		WithArgs(sqlmock.AnyArg(), tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET merged_into = \$2, updated_at = NOW\(\)\s+WHERE merged_into = \$1 AND id != \$2`).
		WithArgs(tagAID, tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO thread_tags \(thread_id, tag_id\)`).
		WithArgs(sqlmock.AnyArg(), tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`DELETE FROM thread_tags WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET status = 'trusted', merged_into = NULL, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET status = 'alias', merged_into = \$2, updated_at = NOW\(\)\s+WHERE id = \$1`).
		WithArgs(tagAID, tagBID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE threads t`).
		WithArgs(thread1).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs(tagAdmin, "tag_repoint", tagAID, "#alpha → #beta", "trusted", "beta").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/alias",
		map[string]string{"target_tag_id": tagBID}, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.AliasTag(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestAliasTag_RejectsSelfAndCycle(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/alias",
		map[string]string{"target_tag_id": tagAID}, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.AliasTag(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for self alias, got %d", w.Code)
	}

	// A -> B where B is an alias of C and C is an alias of A: cycle.
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	expectAdminTagLock(mock, tagBID, "beta", "Бета", "alias", tagCID)
	expectAdminTagLock(mock, tagCID, "gamma", "Гамма", "alias", tagAID)
	mock.ExpectRollback()

	c, w = newPOSTContext("/api/v1/admin/tags/"+tagAID+"/alias",
		map[string]string{"target_tag_id": tagBID}, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.AliasTag(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for alias cycle, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestAliasTag_RejectsBlockedTarget(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	expectAdminTagLock(mock, tagBID, "beta", "Бета", "rejected", nil)
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/alias",
		map[string]string{"target_tag_id": tagBID}, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.AliasTag(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for blocked target, got %d", w.Code)
	}
}

func TestUnlinkTag_RestoresStandaloneTrusted(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagBID, "beta", "Бета", "alias", tagAID)
	mock.ExpectQuery(`SELECT DISTINCT thread_id::text FROM thread_tags\s+WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id"}))
	mock.ExpectExec(`UPDATE tags SET status = \$2, merged_into = NULL, updated_at = NOW\(\)\s+WHERE id = \$1`).
		WithArgs(tagBID, "trusted").WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs(tagAdmin, "tag_unlink", tagBID, "#beta", tagAID, "trusted").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagBID+"/unlink", map[string]string{}, tagAdminClaims(),
		map[string]string{"id": tagBID})
	h.UnlinkTag(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestUnlinkTag_RejectsNonAlias(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/unlink", nil, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.UnlinkTag(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w.Code)
	}
}

func TestUpdateTag_RenamesNameAndSlug(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM tags WHERE slug = \$1 AND id != \$2\)`).
		WithArgs("new-alpha", tagAID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery(`SELECT DISTINCT thread_id::text FROM thread_tags\s+WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id"}).AddRow(thread1))
	mock.ExpectExec(`UPDATE tags SET name = \$2, slug = \$3, updated_at = NOW\(\) WHERE id = \$1`).
		WithArgs(tagAID, "Новая Альфа", "new-alpha").WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE threads t`).
		WithArgs(thread1).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs(tagAdmin, "tag_rename", tagAID, "", "alpha:Альфа", "new-alpha:Новая Альфа").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID, map[string]string{
		"name": "Новая Альфа", "slug": "New Alpha",
	}, tagAdminClaims(), map[string]string{"id": tagAID})
	c.Request.Method = http.MethodPatch
	h.UpdateTag(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
	var resp struct {
		Data adminTagAlias `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("bad JSON: %v", err)
	}
	if resp.Data.Slug != "new-alpha" || resp.Data.Name != "Новая Альфа" {
		t.Fatalf("unexpected tag after rename: %+v", resp.Data)
	}
}

func TestUpdateTag_RejectsSlugConflict(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM tags WHERE slug = \$1 AND id != \$2\)`).
		WithArgs("beta", tagAID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectRollback()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID, map[string]string{"slug": "beta"},
		tagAdminClaims(), map[string]string{"id": tagAID})
	c.Request.Method = http.MethodPatch
	h.UpdateTag(c)
	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestBlockTag_DetachesThreadsAndCascadesAliases(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "trusted", nil)
	mock.ExpectQuery(`SELECT id::text FROM tags WHERE merged_into = \$1 FOR UPDATE`).
		WithArgs(tagAID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(tagBID))
	mock.ExpectQuery(`SELECT DISTINCT thread_id::text FROM thread_tags\s+WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"thread_id"}).AddRow(thread1))
	mock.ExpectExec(`DELETE FROM thread_tags WHERE tag_id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET status = 'rejected', merged_into = NULL, updated_at = NOW\(\)\s+WHERE id = \$1`).
		WithArgs(tagAID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE tags SET status = 'rejected', merged_into = NULL, updated_at = NOW\(\)\s+WHERE id = ANY\(\$1::uuid\[\]\)`).
		WithArgs(sqlmock.AnyArg()).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE threads t`).
		WithArgs(thread1).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs(tagAdmin, "tag_block", tagAID, "#alpha (+ алиасы: "+tagBID+")", "trusted", "rejected").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/block", nil, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.BlockTag(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

func TestUnblockTag_RestoresTrusted(t *testing.T) {
	h, mock := setupTagsHandler(t)
	expectTagAdmin(mock, true)
	mock.ExpectBegin()
	expectAdminTagLock(mock, tagAID, "alpha", "Альфа", "rejected", nil)
	mock.ExpectExec(`UPDATE tags SET status = 'trusted', merged_into = NULL, updated_at = NOW\(\)\s+WHERE id = \$1`).
		WithArgs(tagAID).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`INSERT INTO moderation_actions`).
		WithArgs(tagAdmin, "tag_unblock", tagAID, "#alpha", "rejected", "trusted").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := newPOSTContext("/api/v1/admin/tags/"+tagAID+"/unblock", nil, tagAdminClaims(),
		map[string]string{"id": tagAID})
	h.UnblockTag(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (body: %s)", w.Code, w.Body.String())
	}
}

var _ = sql.ErrNoRows
