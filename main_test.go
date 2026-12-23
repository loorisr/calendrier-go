package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func TestHandler(t *testing.T) {
	var got *http.Request
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		w.Header().Set("WWW-Authenticate", `Basic realm="Radicale"`)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer up.Close()
	u, _ := url.Parse(up.URL)
	h := newHandler(u, []string{"/a/b/"}, fstest.MapFS{"index.html": {Data: []byte("page")}})

	do := func(method, path string, header map[string]string) *httptest.ResponseRecorder {
		got = nil
		r := httptest.NewRequest(method, path, nil)
		for k, v := range header {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	w := do("PUT", "/dav/alice/cal%20x/e%2F1.ics", map[string]string{
		"Authorization": "Basic eA==", "If-Match": `"1"`, "Cookie": "a=b", "Sec-Fetch-Site": "same-origin",
	})
	if got == nil || got.URL.EscapedPath() != "/alice/cal%20x/e%2F1.ics" || got.Host != u.Host {
		t.Fatalf("bad upstream request: %+v", got)
	}
	if got.Header.Get("Authorization") != "Basic eA==" || got.Header.Get("If-Match") != `"1"` || got.Header.Get("Cookie") != "" {
		t.Errorf("bad upstream headers: %v", got.Header)
	}
	if w.Code != 401 || w.Header().Get("WWW-Authenticate") == "" {
		t.Errorf("401 not relayed: %d %v", w.Code, w.Header())
	}

	do("PROPFIND", "/dav/", map[string]string{
		"X-Remote-User": "alice", "X_Remote_User": "alice", "Remote-User": "alice", "X-Script-Name": "/x",
		"Depth": "1", "X-Forwarded-For": "203.0.113.9",
	})
	for name := range got.Header {
		if n := strings.ToLower(strings.ReplaceAll(name, "_", "-")); strings.HasSuffix(n, "remote-user") || n == "x-script-name" {
			t.Errorf("%s relayed", name)
		}
	}
	if got.Header.Get("Depth") != "1" || got.Header.Get("X-Forwarded-For") != "203.0.113.9, 192.0.2.1" {
		t.Errorf("bad upstream headers: %v", got.Header)
	}

	if w = do("PUT", "/dav/x", map[string]string{"Sec-Fetch-Site": "cross-site"}); w.Code != 403 || got != nil {
		t.Errorf("cross-site write: %d", w.Code)
	}
	if w = do("POST", "/dav/x", nil); w.Code != 405 || got != nil {
		t.Errorf("POST: %d", w.Code)
	}
	if w = do("GET", "/", nil); w.Body.String() != "page" || w.Header().Get("Content-Security-Policy") == "" {
		t.Errorf("index: %d %q", w.Code, w.Body)
	}
	body, _ := io.ReadAll(do("GET", "/config.json", nil).Body)
	if strings.TrimSpace(string(body)) != `{"extraCalendars":["/a/b/"]}` {
		t.Errorf("config: %s", body)
	}
}

func TestConfig(t *testing.T) {
	for _, bad := range []string{"", "radicale:5232", "ftp://x", "https://x/sub"} {
		if _, err := parseUpstream(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if got := splitPaths(" /a/b/, c/d ,,"); !slices.Equal(got, []string{"/a/b/", "/c/d/"}) {
		t.Error(got)
	}
}
