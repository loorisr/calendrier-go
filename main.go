// Serves the embedded calendar page and relays /dav/ to Radicale, so the
// browser talks to a single origin.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"
)

//go:embed all:dist
var dist embed.FS

// FullCalendar sets inline styles, hence 'unsafe-inline' for styles only.
const csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// Radicale can be set up to trust identity headers such as X-Remote-User, and
// reads "_" as "-" in their names: relay only what the page needs.
var relayed = []string{
	"Accept", "Accept-Encoding", "Authorization", "Content-Type", "Depth",
	"If-Match", "If-None-Match", "User-Agent", "X-Forwarded-For",
}

func parseUpstream(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, errors.New("RADICALE_URL doit ressembler à https://radicale.example.org")
	}
	if strings.Trim(u.Path, "/") != "" {
		return nil, errors.New("RADICALE_URL ne doit pas contenir de chemin")
	}
	return u, nil
}

func newHandler(upstream *url.URL, extra []string, static fs.FS) http.Handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(upstream)
			r.Out.Header = http.Header{}
			for _, name := range relayed {
				if values := r.In.Header.Values(name); len(values) > 0 {
					r.Out.Header[name] = values
				}
			}
			r.SetXForwarded() // appends to the X-Forwarded-For set by Caddy
		},
	}
	dav := http.StripPrefix("/dav", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodPut, http.MethodDelete, "PROPFIND", "REPORT":
			proxy.ServeHTTP(w, r)
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	}))

	mux := http.NewServeMux()
	mux.Handle("/", http.FileServerFS(static))
	// The browser sends Basic credentials by itself: refuse cross-site writes.
	mux.Handle("/dav/", http.NewCrossOriginProtection().Handler(dav))
	mux.HandleFunc("GET /config.json", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string][]string{"extraCalendars": extra})
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-cache")
		mux.ServeHTTP(w, r)
	})
}

func splitPaths(s string) []string {
	paths := []string{}
	for p := range strings.SplitSeq(s, ",") {
		if p = strings.Trim(strings.TrimSpace(p), "/"); p != "" {
			paths = append(paths, "/"+p+"/")
		}
	}
	return paths
}

func main() {
	upstream, err := parseUpstream(os.Getenv("RADICALE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	static, err := fs.Sub(dist, "dist")
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Addr:              ":8080",
		Handler:           newHandler(upstream, splitPaths(os.Getenv("EXTRA_CALENDARS")), static),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	log.Printf("écoute sur %s, Radicale : %s", srv.Addr, upstream.Redacted())
	log.Fatal(srv.ListenAndServe())
}
