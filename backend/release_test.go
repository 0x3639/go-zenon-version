package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type releaseTransport func(*http.Request) (*http.Response, error)

func (f releaseTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestLatestReleaseUsesBinaryReleaseRepository(t *testing.T) {
	client := &http.Client{Transport: releaseTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "https://api.github.com/repos/zenon-network/go-zenon-releases/releases/latest" {
			t.Fatalf("wrong release repository: %s", r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"name":"go-zenon v0.0.10","tag_name":"v0.0.10"}`))}, nil
	})}
	release := fetchLatestRelease(context.Background(), client)
	if release == nil || release.Version != "v0.0.10" || release.Tag != "v0.0.10" || release.URL != "https://github.com/zenon-network/go-zenon-releases/releases/tag/v0.0.10" {
		t.Fatalf("wrong release metadata: %#v", release)
	}
	if _, err := time.Parse(time.RFC3339, release.CheckedAt); err != nil {
		t.Fatal(err)
	}
}

func TestReleaseFailuresAndTagFallback(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		err        error
		want       string
	}{
		{"tag fallback", `{"name":"Binary release","tag_name":"v0.0.10"}`, 200, nil, "v0.0.10"},
		{"invalid JSON", `{`, 200, nil, ""},
		{"no version", `{"tag_name":"main"}`, 200, nil, ""},
		{"missing tag", `{"name":"go-zenon v0.0.10"}`, 200, nil, ""},
		{"rate limit", `{"message":"rate limited"}`, 403, nil, ""},
		{"unavailable", "", 0, errors.New("offline"), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := &http.Client{Transport: releaseTransport(func(*http.Request) (*http.Response, error) {
				if tc.err != nil {
					return nil, tc.err
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			got := fetchLatestRelease(context.Background(), client)
			if tc.want == "" {
				if got != nil {
					t.Fatalf("expected failed lookup, got %#v", got)
				}
				return
			}
			if got == nil || got.Version != tc.want {
				t.Fatalf("got %#v, want %s", got, tc.want)
			}
		})
	}
}

func TestReleaseCacheMigratesRepositoryImmediately(t *testing.T) {
	at := time.Date(2026, 11, 14, 11, 0, 0, 0, time.UTC)
	currentURL := "https://github.com/zenon-network/go-zenon-releases/releases/tag/v0.0.10"
	for _, tc := range []struct {
		name    string
		release *Release
		refresh bool
	}{
		{"missing", nil, true},
		{"fresh old source", &Release{URL: "https://github.com/zenon-network/go-zenon/releases/tag/v0.0.9-alphanet", CheckedAt: at.Format(time.RFC3339)}, true},
		{"fresh current source", &Release{URL: currentURL, CheckedAt: at.Add(-time.Hour).Format(time.RFC3339)}, false},
		{"expired current source", &Release{URL: currentURL, CheckedAt: at.Add(-24 * time.Hour).Format(time.RFC3339)}, true},
		{"invalid date", &Release{URL: currentURL, CheckedAt: "invalid"}, true},
		{"future date", &Release{URL: currentURL, CheckedAt: at.Add(time.Hour).Format(time.RFC3339)}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := releaseNeedsRefresh(tc.release, at); got != tc.refresh {
				t.Fatalf("refresh = %v, want %v", got, tc.refresh)
			}
		})
	}
}

func TestLatestPrereleaseReadsSourceRepository(t *testing.T) {
	const list = `[
		{"name":"v1.0.0-dev build","tag_name":"v1.0.0-dev-3-gabc","prerelease":true},
		{"name":"v1.0.0-rc1 (Release Candidate)","tag_name":"v1.0.0-rc1","prerelease":true},
		{"name":"v1.0.1","tag_name":"v1.0.1","prerelease":false},
		{"name":"nightly","tag_name":"nightly","prerelease":true},
		{"name":"v0.0.4","tag_name":"v0.0.4-alphanet","prerelease":true}]`
	for _, tc := range []struct {
		name, body string
		status     int
		err        error
		want       string
		ok         bool
	}{
		{"highest pre-release", list, 200, nil, "v1.0.0-rc1", true},
		{"tag before title", `[{"name":"Candidate for v1.0.0","tag_name":"v1.0.0-rc2","prerelease":true}]`, 200, nil, "v1.0.0-rc2", true},
		{"title fallback", `[{"name":"v1.0.0-rc2","tag_name":"candidate","prerelease":true}]`, 200, nil, "v1.0.0-rc2", true},
		{"missing tag", `[{"name":"v1.0.0-rc2","prerelease":true}]`, 200, nil, "", true},
		{"no releases", `[]`, 200, nil, "", true},
		{"invalid JSON", `[{`, 200, nil, "", false},
		{"rate limit", `{"message":"rate limited"}`, 403, nil, "", false},
		{"oversized", `[{"name":"` + strings.Repeat("x", 1_000_000) + `"}]`, 200, nil, "", false},
		{"unavailable", "", 0, errors.New("offline"), "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := &http.Client{Transport: releaseTransport(func(r *http.Request) (*http.Response, error) {
				if !strings.HasPrefix(r.URL.String(), "https://api.github.com/repos/zenon-network/go-zenon/releases?") {
					t.Fatalf("wrong repository: %s", r.URL)
				}
				if tc.err != nil {
					return nil, tc.err
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			got, ok := fetchLatestPrerelease(context.Background(), client)
			if ok != tc.ok {
				t.Fatalf("ok = %v, want %v", ok, tc.ok)
			}
			if tc.want == "" {
				if got != nil {
					t.Fatalf("got %#v, want none", got)
				}
				return
			}
			if got == nil || got.Version != tc.want || got.URL != "https://github.com/zenon-network/go-zenon/releases/tag/"+got.Tag {
				t.Fatalf("got %#v, want %s", got, tc.want)
			}
		})
	}
}

func TestPrereleaseIsPublishedOnlyWhileNewer(t *testing.T) {
	at := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	release := func(version string) *Release { return &Release{Version: version} }
	for _, tc := range []struct {
		name               string
		published, current *Release
		want               bool
	}{
		{"candidate for the next release", release("v0.0.10"), release("v1.0.0-rc1"), true},
		{"candidate that was released", release("v1.0.0"), release("v1.0.0-rc1"), false},
		{"older candidate", release("v0.0.10"), release("v0.0.4-alphanet"), false},
		{"same version", release("v1.0.0-rc1"), release("v1.0.0-rc1"), false},
		{"no published release to compare", nil, release("v1.0.0-rc1"), false},
		{"no candidate", release("v0.0.10"), nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := &store{prereleaseCheckedAt: at.Format(time.RFC3339)}
			if got := data.refreshPrerelease(context.Background(), nil, tc.published, tc.current, at); (got != nil) != tc.want {
				t.Fatalf("got %#v, want published %v", got, tc.want)
			}
		})
	}
	raw, err := json.Marshal(Snapshot{SchemaVersion: 1})
	if err != nil || strings.Contains(string(raw), "prerelease") {
		t.Fatalf("an absent pre-release must be omitted: %s, %v", raw, err)
	}
}

func TestPrereleaseCacheAndFailures(t *testing.T) {
	start := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	published := &Release{Version: "v0.0.10"}
	requests, status, body := 0, 200, ""
	client := &http.Client{Transport: releaseTransport(func(*http.Request) (*http.Response, error) {
		requests++
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	data := &store{}
	var current *Release
	for _, step := range []struct {
		name     string
		after    time.Duration
		status   int
		body     string
		requests int // total so far
		want     string
	}{
		{"none yet", 0, 200, `[]`, 1, ""},
		{"none is cached too", 23 * time.Hour, 200, `[{"tag_name":"v1.0.0-rc1","prerelease":true}]`, 1, ""},
		{"found after a day", 24 * time.Hour, 200, `[{"tag_name":"v1.0.0-rc1","prerelease":true}]`, 2, "v1.0.0-rc1"},
		{"cached", 47 * time.Hour, 200, `[]`, 2, "v1.0.0-rc1"},
		{"kept on failure", 48 * time.Hour, 403, `{}`, 3, "v1.0.0-rc1"},
		{"retried on the next scan", 48*time.Hour + time.Minute, 200, `[{"tag_name":"v1.0.0-rc2","prerelease":true}]`, 4, "v1.0.0-rc2"},
	} {
		status, body = step.status, step.body
		current = data.refreshPrerelease(context.Background(), client, published, current, start.Add(step.after))
		got := ""
		if current != nil {
			got = current.Version
		}
		if got != step.want || requests != step.requests {
			t.Fatalf("%s: %q after %d requests, want %q after %d", step.name, got, requests, step.want, step.requests)
		}
	}
}
