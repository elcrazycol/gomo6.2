// Package webapp contains the Gomo6 Web Apps launch contract: URL policy,
// initData signing/validation and small shared constants. It is intentionally
// free of database/HTTP dependencies so bots, messenger, richmsg and tests can
// all share one implementation.
package webapp

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	// Version is the Telegram-compatible WebApp bridge version we expose.
	Version = "6.0"
	// InitDataTTL bounds how long a freshly issued initData can be accepted.
	InitDataTTL = 15 * time.Minute
	// MaxDataBytes is the maximum payload accepted from a Web App (Telegram parity).
	MaxDataBytes = 4096
	// CloudStorage limits (Telegram parity): key 1..128 [A-Za-z0-9_-],
	// value up to 4096 bytes, at most 1024 keys per bot/user.
	MaxStorageKeyLen       = 128
	MaxStorageValueBytes   = 4096
	MaxStorageKeys         = 1024
	MaxStorageItemsPerCall = 100
)

var startParamRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Info is the Bot API WebAppInfo object ({url}).
type Info struct {
	URL string `json:"url"`
}

// trustedPlatformPaths are Gomo6-origin paths the platform itself serves for
// trusted in-app Web Apps (the bundled demo). Every other same-origin URL is
// rejected: a same-origin iframe with scripts would be able to read the host UI.
var trustedPlatformPaths = map[string]bool{
	"/webapp-demo.html": true,
}

func platformOrigins() map[string]bool {
	out := map[string]bool{}
	raw := strings.Join([]string{
		os.Getenv("ALLOWED_ORIGINS"),
		os.Getenv("FRONTEND_URL"),
	}, ",")
	for _, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		u, err := url.Parse(entry)
		if err != nil || u.Scheme == "" || u.Host == "" {
			continue
		}
		out[strings.ToLower(u.Scheme)+"://"+strings.ToLower(u.Host)] = true
	}
	return out
}

func allowInsecureHTTP() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("BOT_WEBAPP_ALLOW_HTTP")))
	return v == "1" || v == "true" || v == "yes"
}

func isLoopbackHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// CanonicalURL returns scheme://host/path with query/fragment stripped and
// host/path normalized. Claim matching uses this so a bot cannot dodge a claim
// by appending ?x=1 or a trailing slash.
func CanonicalURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Host)
	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	if len(path) > 1 {
		path = strings.TrimRight(path, "/")
	}
	return scheme + "://" + host + path
}

// ExtractWebAppURLs recursively collects url values from `"web_app": {"url": …}`
// objects in Bot API markup JSON or a compiled rich-message document.
func ExtractWebAppURLs(raw []byte) []string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || (trimmed[0] != '{' && trimmed[0] != '[' && trimmed[0] != '"') {
		return nil
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		// Multipart/query transport may carry JSON as a string.
		var encoded string
		if err2 := json.Unmarshal(raw, &encoded); err2 != nil {
			return nil
		}
		if err2 := json.Unmarshal([]byte(encoded), &v); err2 != nil {
			return nil
		}
	}
	seen := map[string]bool{}
	var out []string
	var walk func(any)
	walk = func(node any) {
		switch t := node.(type) {
		case map[string]any:
			if wa, ok := t["web_app"].(map[string]any); ok {
				if u, ok := wa["url"].(string); ok && strings.TrimSpace(u) != "" && !seen[u] {
					seen[u] = true
					out = append(out, strings.TrimSpace(u))
				}
			}
			keys := make([]string, 0, len(t))
			for key := range t {
				keys = append(keys, key)
			}
			sort.Strings(keys)
			for _, key := range keys {
				walk(t[key])
			}
		case []any:
			for _, child := range t {
				walk(child)
			}
		}
	}
	walk(v)
	return out
}

var allowedDomainRe = regexp.MustCompile(`^(\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$`)

// NormalizeAllowedDomain validates and canonicalizes one allowlist entry:
// lowercase hostname (no scheme, port or path) or a "*.example.com" wildcard.
func NormalizeAllowedDomain(raw string) (string, error) {
	domain := strings.ToLower(strings.TrimSpace(raw))
	domain = strings.TrimSuffix(domain, ".")
	if domain == "" || len(domain) > 253 {
		return "", errors.New("invalid allowed domain")
	}
	if strings.ContainsAny(domain, "/:@?# \t\r\n") || !allowedDomainRe.MatchString(domain) {
		return "", errors.New("invalid allowed domain (use hostname or *.example.com)")
	}
	if strings.HasPrefix(domain, "*.") && len(domain) == 2 {
		return "", errors.New("invalid allowed domain")
	}
	return domain, nil
}

// NormalizeAllowedDomains validates/cleans a list, deduplicating entries.
func NormalizeAllowedDomains(list []string) ([]string, error) {
	out := make([]string, 0, len(list))
	seen := map[string]bool{}
	for _, raw := range list {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		domain, err := NormalizeAllowedDomain(raw)
		if err != nil {
			return nil, err
		}
		if seen[domain] {
			continue
		}
		seen[domain] = true
		out = append(out, domain)
	}
	if len(out) > 50 {
		return nil, errors.New("too many allowed domains (max 50)")
	}
	return out, nil
}

// DomainAllowed reports whether rawURL passes an optional bot allowlist. An
// empty allowlist allows every URL that already passed ValidateURL.
func DomainAllowed(rawURL string, allowed []string) bool {
	if len(allowed) == 0 {
		return true
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Hostname() == "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, raw := range allowed {
		entry := strings.ToLower(strings.TrimSpace(raw))
		if entry == "" {
			continue
		}
		if entry == host {
			return true
		}
		if strings.HasPrefix(entry, "*.") {
			suffix := strings.TrimPrefix(entry, "*.")
			if strings.HasSuffix(host, "."+suffix) {
				return true
			}
		}
	}
	return false
}

// Origin returns the normalized scheme://host[:port] for an absolute URL.
func Origin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
}

// ValidateURL enforces the Web App URL policy:
//   - absolute http(s) URL, no credentials, no fragment;
//   - HTTPS in production; HTTP only for localhost/dev (or explicitly allowed);
//   - no arbitrary same-origin Gomo6 pages (only trusted internal Web Apps).
func ValidateURL(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return errors.New("web_app url is required")
	}
	if len(raw) > 2048 {
		return errors.New("web_app url is too long")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return errors.New("invalid web_app url")
	}
	if u.User != nil {
		return errors.New("web_app url must not contain credentials")
	}
	if u.Fragment != "" {
		return errors.New("web_app url must not contain a fragment")
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "https":
	case "http":
		if !isLoopbackHost(u.Hostname()) && !allowInsecureHTTP() {
			return errors.New("web_app url must use https (http is allowed only for localhost)")
		}
	default:
		return errors.New("web_app url must be http(s)")
	}
	origin := strings.ToLower(scheme) + "://" + strings.ToLower(u.Host)
	if platformOrigins()[origin] && !trustedPlatformPaths[u.Path] {
		return errors.New("web_app url may not point to the Gomo6 platform origin")
	}
	return nil
}

// StartParam extracts a valid `startapp` query parameter from a Web App URL.
func StartParam(rawURL string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "", errors.New("invalid web_app url")
	}
	param := strings.TrimSpace(u.Query().Get("startapp"))
	if param == "" {
		return "", nil
	}
	if !startParamRe.MatchString(param) {
		return "", errors.New("startapp must be 1..64 characters of A-Z, a-z, 0-9, _ or -")
	}
	return param, nil
}

func initDataSecret(tokenHash string) []byte {
	mac := hmac.New(sha256.New, []byte("WebAppData"))
	mac.Write([]byte(tokenHash))
	return mac.Sum(nil)
}

func dataCheckString(fields map[string]string) string {
	keys := make([]string, 0, len(fields))
	for k := range fields {
		if k == "hash" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for i, k := range keys {
		if i > 0 {
			b.WriteByte('\n')
		}
		b.WriteString(k)
		b.WriteByte('=')
		b.WriteString(fields[k])
	}
	return b.String()
}

// SignInitData builds a percent-encoded initData query string signed with the
// bot's token hash. The hash is:
//
//	HMAC_SHA256(HMAC_SHA256("WebAppData", tokenHash), data_check_string)
//
// where data_check_string is sorted `key=value` pairs excluding `hash`.
// auth_date, exp and jti are added automatically when absent.
func SignInitData(tokenHash string, fields map[string]string, now time.Time) (string, error) {
	tokenHash = strings.TrimSpace(tokenHash)
	if tokenHash == "" {
		return "", errors.New("token hash is required")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	copied := make(map[string]string, len(fields)+4)
	for k, v := range fields {
		if k == "hash" {
			continue
		}
		copied[k] = v
	}
	if copied["auth_date"] == "" {
		copied["auth_date"] = strconv.FormatInt(now.Unix(), 10)
	}
	if copied["exp"] == "" {
		copied["exp"] = strconv.FormatInt(now.Add(InitDataTTL).Unix(), 10)
	}
	if copied["jti"] == "" {
		copied["jti"] = uuid.NewString()
	}
	mac := hmac.New(sha256.New, initDataSecret(tokenHash))
	mac.Write([]byte(dataCheckString(copied)))
	copied["hash"] = hex.EncodeToString(mac.Sum(nil))
	values := url.Values{}
	for k, v := range copied {
		values.Set(k, v)
	}
	return values.Encode(), nil
}

// ValidateInitData verifies the HMAC signature and expiry of initData and
// returns the decoded fields. A missing/invalid hash or expired `exp` fails.
func ValidateInitData(tokenHash, initData string, now time.Time) (map[string]string, error) {
	tokenHash = strings.TrimSpace(tokenHash)
	if tokenHash == "" {
		return nil, errors.New("token hash is required")
	}
	values, err := url.ParseQuery(strings.TrimSpace(initData))
	if err != nil {
		return nil, errors.New("invalid initData")
	}
	fields := make(map[string]string, len(values))
	for k, vals := range values {
		if len(vals) == 0 {
			fields[k] = ""
			continue
		}
		fields[k] = vals[0]
	}
	gotHash := strings.ToLower(strings.TrimSpace(fields["hash"]))
	if gotHash == "" {
		return nil, errors.New("initData hash is missing")
	}
	mac := hmac.New(sha256.New, initDataSecret(tokenHash))
	mac.Write([]byte(dataCheckString(fields)))
	expected := hex.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(gotHash), []byte(expected)) {
		return nil, errors.New("initData signature is invalid")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if expRaw := strings.TrimSpace(fields["exp"]); expRaw != "" {
		exp, perr := strconv.ParseInt(expRaw, 10, 64)
		if perr != nil {
			return nil, errors.New("invalid initData exp")
		}
		if now.Unix() > exp {
			return nil, errors.New("initData has expired")
		}
	}
	if authRaw := strings.TrimSpace(fields["auth_date"]); authRaw != "" {
		if _, perr := strconv.ParseInt(authRaw, 10, 64); perr != nil {
			return nil, errors.New("invalid initData auth_date")
		}
	}
	return fields, nil
}
