package webui

import (
	"embed"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
)

//go:embed dist/*
var assets embed.FS

var hashedAsset = regexp.MustCompile(`^assets/[^/]+-[a-zA-Z0-9_-]{8}\.(js|css)$`)

const investmentPreviewEntry = "investment-preview.html"

type Handler struct {
	assets fs.FS
	files  http.Handler
}

func New() (*Handler, error) {
	dist, err := fs.Sub(assets, "dist")
	if err != nil {
		return nil, err
	}
	return &Handler{assets: dist, files: http.FileServer(http.FS(dist))}, nil
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if name == investmentPreviewEntry || strings.HasSuffix(name, ".br") || strings.HasSuffix(name, ".gz") {
		http.NotFound(w, r)
		return
	}
	if name == "." || name == "" {
		name = "index.html"
	}
	if info, err := fs.Stat(h.assets, name); err == nil && !info.IsDir() {
		if hashedAsset.MatchString(name) {
			w.Header().Add("Vary", "Accept-Encoding")
			encoding := h.encoding(name, r.Header.Values("Accept-Encoding"))
			if encoding == "" {
				http.Error(w, "unsupported encoding", http.StatusNotAcceptable)
				return
			}
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			if encoding != "identity" {
				w.Header().Set("Content-Encoding", encoding)
				w.Header().Set("Content-Type", mime.TypeByExtension(path.Ext(name)))
				http.ServeFileFS(w, r, h.assets, name+encodingSuffix[encoding])
				return
			}
		} else if name == "index.html" {
			w.Header().Set("Cache-Control", "no-cache")
		}
		h.files.ServeHTTP(w, r)
		return
	}
	index, err := fs.ReadFile(h.assets, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = w.Write(index)
}

func (h *Handler) InvestmentTerminal() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		entry, err := h.investmentPreviewHTML()
		if err != nil {
			http.Error(w, "investment terminal unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(entry)
	}
}

var encodingSuffix = map[string]string{"br": ".br", "gzip": ".gz"}

func (h *Handler) encoding(name string, headers []string) string {
	quality := map[string]float64{}
	for _, header := range headers {
		for part := range strings.SplitSeq(strings.ToLower(header), ",") {
			token, params, has := strings.Cut(part, ";")
			q := 1.0
			if has {
				key, value, _ := strings.Cut(params, "=")
				v, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				if strings.TrimSpace(key) != "q" || err != nil || !(v >= 0 && v <= 1) {
					v = 0
				}
				q = v
			}
			quality[strings.TrimSpace(token)] = q
		}
	}
	best := ""
	score := 0.0
	for _, coding := range []string{"br", "gzip", "identity"} {
		q, ok := quality[coding]
		if !ok {
			q, ok = quality["*"]
			if coding == "identity" && (!ok || q > 0) {
				if best == "" {
					return "identity"
				}
				break
			}
		}
		if q <= score {
			continue
		}
		if coding != "identity" {
			if _, err := fs.Stat(h.assets, name+encodingSuffix[coding]); err != nil {
				continue
			}
		}
		best, score = coding, q
	}
	return best
}
