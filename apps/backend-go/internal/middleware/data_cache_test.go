package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
)

// testDummyHandler returns a simple JSON response.
func testDummyHandler(c *gin.Context) {
	c.JSON(200, gin.H{"data": "hello", "id": "123"})
}

// testEmptyHandler returns an empty array (should not be cached).
func testEmptyHandler(c *gin.Context) {
	c.JSON(200, []interface{}{})
}

// TestDataCache_SkipGomoSubChat verifies that gomosub text-channel history GETs
// bypass the response cache entirely — a regression for the stale/empty history
// bug: chat writes have no generic CRUD invalidator, so a cached page would
// serve pre-message snapshots for the whole TTL after a reload.
func TestDataCache_SkipGomoSubChat(t *testing.T) {
	gin.SetMode(gin.TestMode)
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	defer rdb.Close()

	for _, path := range []string{
		"/api/v1/gomosubchat/channels/10000000-0000-0000-0000-000000000001/messages",
		"/api/v1/gomosubchat/channels/10000000-0000-0000-0000-000000000001/messages?before=42&limit=10",
	} {
		t.Run(path, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest("GET", path, nil)

			middleware := DataCacheMiddleware(rdb, DefaultDataCacheTTL)
			middleware(c)
			testDummyHandler(c)

			if w.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d", w.Code)
			}
			// Bypass returns before the X-Cache branch: neither HIT nor MISS
			// may be present, proving the response never entered the cache.
			if xc := w.Header().Get("X-Cache"); xc != "" {
				t.Errorf("gomosubchat must bypass data cache, got X-Cache=%q", xc)
			}
		})
	}

	// And nothing may have been written to Redis by those requests.
	if keys := mr.Keys(); len(keys) != 0 {
		t.Errorf("no cache keys may exist for bypassed endpoints, got %v", keys)
	}
}

// TestDataCache_SkipNonGET verifies that POST/PUT/DELETE requests pass through without caching.
func TestDataCache_SkipNonGET(t *testing.T) {
	gin.SetMode(gin.TestMode)

	methods := []string{"POST", "PUT", "DELETE", "PATCH"}
	for _, method := range methods {
		t.Run(method, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(method, "/api/v1/test", nil)

			middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
			middleware(c)

			// Cache middleware should just call c.Next() → handler runs
			testDummyHandler(c)

			if w.Code != http.StatusOK {
				t.Errorf("expected 200, got %d", w.Code)
			}

			// X-Cache header should NOT be set (skip non-GET)
			if w.Header().Get("X-Cache") != "" {
				t.Errorf("expected no X-Cache header for %s, got %q", method, w.Header().Get("X-Cache"))
			}
		})
	}
}

// TestDataCache_NilRedis verifies that GET passes through when Redis is nil.
func TestDataCache_NilRedis(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/v1/test", nil)

	middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
	middleware(c)
	testDummyHandler(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}

	// X-Cache should NOT be set (nil redis → passthrough)
	if w.Header().Get("X-Cache") != "" {
		t.Errorf("expected no X-Cache header with nil redis, got %q", w.Header().Get("X-Cache"))
	}
}

// TestDataCache_Passthrough verifies that GET with redis=nil passes through and handler works.
func TestDataCache_Passthrough(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/v1/test", nil)

	middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
	middleware(c)
	testDummyHandler(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}

	// Verify response body is correct after passthrough
	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("json unmarshal: %v", err)
	}
	if resp["data"] != "hello" {
		t.Errorf("expected data='hello', got %v", resp["data"])
	}

	// No X-Cache header with nil redis (middleware returns early before setting it)
	if w.Header().Get("X-Cache") != "" {
		t.Errorf("expected no X-Cache header with nil redis, got %q", w.Header().Get("X-Cache"))
	}
}

// TestDataCache_NoCacheKeyWithNilRedis verifies cache_key is NOT set when redis is nil.
func TestDataCache_NoCacheKeyWithNilRedis(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/v1/test?foo=bar", nil)

	middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
	middleware(c)
	testDummyHandler(c)

	// With nil redis, middleware returns early — cache_key should NOT be set
	_, exists := c.Get("cache_key")
	if exists {
		t.Error("cache_key should NOT be set when redis is nil")
	}
	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
}

// TestDataCache_GetWithNilRedis_NoCrash verifies GET with nil redis and empty body doesn't crash.
func TestDataCache_GetWithNilRedis_NoCrash(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/v1/data", nil)

	middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
	middleware(c)
	testEmptyHandler(c)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
}

// TestDataCache_ResponseWriter verifies the responseWriter wraps correctly.
func TestDataCache_ResponseWriter(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/v1/test", nil)

	// With nil redis, middleware does c.Next() and returns early
	// The writer is NOT wrapped in this path (early return before responseWriter)
	// So this test just verifies no crash
	middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
	middleware(c)
	c.Next()

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
}

// TestDataCache_MultipleWrites verifies gin context JSON works after middleware passthrough.
func TestDataCache_GinResponseAfterPassthrough(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/v1/test", nil)

	middleware := DataCacheMiddleware(nil, DefaultDataCacheTTL)
	middleware(c)
	c.JSON(200, gin.H{"a": 1, "b": 2})

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}

	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("json unmarshal: %v", err)
	}
	if resp["a"] != float64(1) || resp["b"] != float64(2) {
		t.Errorf("unexpected body: %v", resp)
	}
}

// =============================================================================
// cacheTTLByPath
// =============================================================================

func TestCacheTTLByPath_Default(t *testing.T) {
	got := cacheTTLByPath("/api/v1/notifications", DefaultDataCacheTTL)
	if got != DefaultDataCacheTTL {
		t.Errorf("expected %v, got %v", DefaultDataCacheTTL, got)
	}
}

func TestCacheTTLByPath_Threads(t *testing.T) {
	paths := []string{
		"/api/v1/threads",
		"/api/v1/threads/123",
		"/api/v1/threads?select=title&limit=10",
		"/api/v1/boards/abc/threads",
	}
	for _, path := range paths {
		got := cacheTTLByPath(path, DefaultDataCacheTTL)
		if got != 30*time.Second {
			t.Errorf("cacheTTLByPath(%q) = %v, want 30s", path, got)
		}
	}
}

func TestCacheTTLByPath_Posts(t *testing.T) {
	paths := []string{
		"/api/v1/posts",
		"/api/v1/posts/456",
		"/api/v1/threads/123/posts",
	}
	for _, path := range paths {
		got := cacheTTLByPath(path, DefaultDataCacheTTL)
		if got != 30*time.Second {
			t.Errorf("cacheTTLByPath(%q) = %v, want 30s", path, got)
		}
	}
}

func TestCacheTTLByPath_Boards(t *testing.T) {
	paths := []string{
		"/api/v1/boards",
		"/api/v1/boards/abc",
		"/api/v1/boards/abc/settings",
	}
	for _, path := range paths {
		got := cacheTTLByPath(path, DefaultDataCacheTTL)
		if got != 30*time.Second {
			t.Errorf("cacheTTLByPath(%q) = %v, want 30s", path, got)
		}
	}
}

func TestCacheTTLByPath_Profiles(t *testing.T) {
	paths := []string{
		"/api/v1/profiles",
		"/api/v1/profiles/user-1",
		"/api/v1/profiles/user-1/stats",
	}
	for _, path := range paths {
		got := cacheTTLByPath(path, DefaultDataCacheTTL)
		if got != 30*time.Second {
			t.Errorf("cacheTTLByPath(%q) = %v, want 30s", path, got)
		}
	}
}

func TestCacheTTLByPath_EmptyPath(t *testing.T) {
	got := cacheTTLByPath("", DefaultDataCacheTTL)
	if got != DefaultDataCacheTTL {
		t.Errorf("expected default %v for empty path, got %v", DefaultDataCacheTTL, got)
	}
}

func TestCacheTTLByPath_RootPath(t *testing.T) {
	got := cacheTTLByPath("/", DefaultDataCacheTTL)
	if got != DefaultDataCacheTTL {
		t.Errorf("expected default %v for root path, got %v", DefaultDataCacheTTL, got)
	}
}

func TestCacheTTLByPath_ThreadsTakesPriorityOverPostsSubstring(t *testing.T) {
	got := cacheTTLByPath("/api/v1/threads/123/posts", DefaultDataCacheTTL)
	if got != 30*time.Second {
		t.Errorf("expected 30s for threads path with posts suffix, got %v", got)
	}
}

func TestCacheTTLByPath_CustomDefault(t *testing.T) {
	customDefault := 10 * time.Minute
	got := cacheTTLByPath("/api/v1/search", customDefault)
	if got != customDefault {
		t.Errorf("expected %v, got %v", customDefault, got)
	}
}

func TestCacheTTLByPath_ThreadPathIgnoresCustomDefault(t *testing.T) {
	got := cacheTTLByPath("/api/v1/threads/123", 10*time.Minute)
	if got != 30*time.Second {
		t.Errorf("expected 30s for threads path, got %v", got)
	}
}

// TestDataCache_SkipModeration verifies moderation GETs bypass the response
// cache: the queue, user cards and activity logs are read immediately after an
// action, so a cached copy served "Санкций не было" for two minutes after a
// moderator issued a warning.
func TestDataCache_SkipModeration(t *testing.T) {
	gin.SetMode(gin.TestMode)
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	defer rdb.Close()

	for _, path := range []string{
		"/api/v1/moderation/reports",
		"/api/v1/moderation/reports?status=open&target_type=thread",
		"/api/v1/moderation/users/10000000-0000-0000-0000-000000000001",
		"/api/v1/moderation/users/10000000-0000-0000-0000-000000000001/activity?limit=30",
	} {
		t.Run(path, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest("GET", path, nil)

			DataCacheMiddleware(rdb, DefaultDataCacheTTL)(c)
			testDummyHandler(c)

			if w.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d", w.Code)
			}
			if xc := w.Header().Get("X-Cache"); xc != "" {
				t.Errorf("moderation must bypass data cache, got X-Cache=%q", xc)
			}
		})
	}
	if keys := mr.Keys(); len(keys) != 0 {
		t.Fatalf("moderation requests must not write cache keys, got %v", keys)
	}
}

// TestDataCache_SkipStories verifies that every stories GET bypasses the
// response cache. A deleted slide used to come back from a cached list: the
// player refetched after delete and received the pre-delete snapshot for the
// full TTL (up to two minutes), so the story "did not disappear".
func TestDataCache_SkipStories(t *testing.T) {
	gin.SetMode(gin.TestMode)
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	defer rdb.Close()

	for _, path := range []string{
		"/api/v1/stories/rail",
		"/api/v1/stories/user/20000000-0000-0000-0000-0000000000bb?scope=live",
		"/api/v1/stories/50000000-0000-0000-0000-0000000000ee/viewers",
		"/api/v1/stories/close-friends",
	} {
		t.Run(path, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest("GET", path, nil)

			middleware := DataCacheMiddleware(rdb, DefaultDataCacheTTL)
			middleware(c)
			testDummyHandler(c)

			if w.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d", w.Code)
			}
			if xc := w.Header().Get("X-Cache"); xc != "" {
				t.Errorf("stories must bypass data cache, got X-Cache=%q", xc)
			}
		})
	}

	if keys := mr.Keys(); len(keys) != 0 {
		t.Errorf("no cache keys may exist for stories, got %v", keys)
	}
}

// TestDataCache_SkipPresenceReads verifies that presence-bearing reads bypass
// the response cache. A cached profile/status snapshot made a user who just
// came online look offline for the whole TTL.
func TestDataCache_SkipPresenceReads(t *testing.T) {
	gin.SetMode(gin.TestMode)
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	defer rdb.Close()

	for _, path := range []string{
		"/api/v1/profiles?id=eq.550e8400-e29b-41d4-a716-446655440000",
		"/api/v1/profiles/550e8400-e29b-41d4-a716-446655440000",
		"/api/v1/users/550e8400-e29b-41d4-a716-446655440000/status",
		"/api/v1/users/online",
	} {
		t.Run(path, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest("GET", path, nil)

			DataCacheMiddleware(rdb, DefaultDataCacheTTL)(c)
			testDummyHandler(c)

			if w.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d", w.Code)
			}
			if xc := w.Header().Get("X-Cache"); xc != "" {
				t.Errorf("presence read must bypass data cache, got X-Cache=%q", xc)
			}
		})
	}
	if keys := mr.Keys(); len(keys) != 0 {
		t.Fatalf("presence reads must not write cache keys, got %v", keys)
	}
}

// TestDataCache_SkipProfileSummary verifies that profile summaries bypass the
// response cache: they carry the live Activity Pass level shown left of the
// nickname, so a cached copy kept a freshly reached level stale.
func TestDataCache_SkipProfileSummary(t *testing.T) {
	gin.SetMode(gin.TestMode)
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	defer rdb.Close()

	path := "/api/v1/profiles/summary?ids=550e8400-e29b-41d4-a716-446655440000"
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", path, nil)

	DataCacheMiddleware(rdb, DefaultDataCacheTTL)(c)
	testDummyHandler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if xc := w.Header().Get("X-Cache"); xc != "" {
		t.Errorf("profile summary must bypass data cache, got X-Cache=%q", xc)
	}
	if keys := mr.Keys(); len(keys) != 0 {
		t.Fatalf("profile summary must not write cache keys, got %v", keys)
	}
}
