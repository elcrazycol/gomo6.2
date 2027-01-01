package bots

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

const maxMediaFetchBytes = 50 * 1024 * 1024

// FetchMediaURL downloads a public http(s) media URL with the same SSRF-safe
// dialer as webhook delivery, bounded to 50 MB.
func FetchMediaURL(ctx context.Context, rawURL string) (data []byte, filename string, contentType string, err error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil, "", "", errors.New("url is required")
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return nil, "", "", errors.New("invalid media url")
	}
	client := &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			Proxy:               nil,
			DialContext:         safeWebhookDialContext,
			TLSHandshakeTimeout: 10 * time.Second,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return errors.New("too many redirects")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return errors.New("invalid redirect")
			}
			return nil
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "", "", errors.New("invalid media url")
	}
	req.Header.Set("User-Agent", "gomo6-bot-api/"+APIVersion)
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", "", errors.New("failed to fetch media")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", "", errors.New("media url returned HTTP " + resp.Status)
	}
	data, err = io.ReadAll(io.LimitReader(resp.Body, maxMediaFetchBytes+1))
	if err != nil {
		return nil, "", "", errors.New("failed to read media")
	}
	if len(data) == 0 || len(data) > maxMediaFetchBytes {
		return nil, "", "", errors.New("media file is empty or too large (max 50 MB)")
	}
	filename = path.Base(u.Path)
	if filename == "" || filename == "/" || filename == "." {
		filename = "file"
	}
	contentType = resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = http.DetectContentType(data)
	}
	if idx := strings.Index(contentType, ";"); idx >= 0 {
		contentType = strings.TrimSpace(contentType[:idx])
	}
	return data, filename, contentType, nil
}
