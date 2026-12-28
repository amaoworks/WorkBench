package webui

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestInvestmentTerminalMissingEntryReturnsUnavailable(t *testing.T) {
	t.Setenv("WORKBENCH_DEV_WEB_DIR", t.TempDir())
	handler := (&Handler{assets: fstest.MapFS{}}).InvestmentTerminal()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/investment/terminal?symbol=MSFT", nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("missing terminal entry: got %d, want 503", response.Code)
	}
}

func TestInvestmentTerminalEntryIsProtectedAndServedNoStore(t *testing.T) {
	const html = `<div id="investment-preview">loading</div>`
	devDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(devDir, investmentPreviewEntry), []byte(html), 0o600); err != nil {
		t.Fatalf("write dev terminal html: %v", err)
	}
	t.Setenv("WORKBENCH_DEV_WEB_DIR", devDir)
	files := fstest.MapFS{
		"index.html":           &fstest.MapFile{Data: []byte("<html>spa</html>")},
		investmentPreviewEntry: &fstest.MapFile{Data: []byte(html)},
	}
	handler := &Handler{assets: files, files: http.FileServer(http.FS(files))}

	direct := httptest.NewRecorder()
	handler.ServeHTTP(direct, httptest.NewRequest(http.MethodGet, "/"+investmentPreviewEntry, nil))
	if direct.Code != http.StatusNotFound {
		t.Fatalf("direct terminal html status = %d, want 404", direct.Code)
	}

	terminal := httptest.NewRecorder()
	handler.InvestmentTerminal().ServeHTTP(terminal, httptest.NewRequest(http.MethodGet, "/investment/terminal", nil))
	if terminal.Code != http.StatusOK || terminal.Header().Get("Cache-Control") != "no-store" || !strings.Contains(terminal.Body.String(), `id="investment-preview"`) {
		t.Fatalf("terminal response: status=%d cache=%q body=%q", terminal.Code, terminal.Header().Get("Cache-Control"), terminal.Body.String())
	}
}

func TestEmbeddedInvestmentTerminalIsServed(t *testing.T) {
	handler, err := New()
	if err != nil {
		t.Fatalf("New(): %v", err)
	}
	direct := httptest.NewRecorder()
	handler.ServeHTTP(direct, httptest.NewRequest(http.MethodGet, "/"+investmentPreviewEntry, nil))
	if direct.Code != http.StatusNotFound {
		t.Fatalf("embedded direct terminal html status = %d, want 404", direct.Code)
	}
	terminal := httptest.NewRecorder()
	handler.InvestmentTerminal().ServeHTTP(terminal, httptest.NewRequest(http.MethodGet, "/investment/terminal", nil))
	if terminal.Code == http.StatusServiceUnavailable {
		t.Skip("dev build without WORKBENCH_DEV_WEB_DIR")
	}
	if terminal.Code != http.StatusOK || !strings.Contains(terminal.Body.String(), `id="investment-preview"`) {
		t.Fatalf("embedded terminal: status=%d body=%q", terminal.Code, terminal.Body.String())
	}
}

func TestHashedAssetEncodingAndCaching(t *testing.T) {
	const name = "assets/index-abc123_X.js"
	files := fstest.MapFS{name: {Data: []byte("original")}, name + ".gz": {Data: []byte("gzip")}, name + ".br": {Data: []byte("br")}}
	h := &Handler{assets: files, files: http.FileServer(http.FS(files))}
	for _, tc := range []struct{ accept, encoding, body string }{
		{"", "", "original"}, {"gzip, br", "br", "br"}, {"gzip;q=0.8,br;q=0.2", "gzip", "gzip"}, {"br;q=0, *;q=0.5", "gzip", "gzip"}, {"gzip;q=0", "", "original"},
	} {
		r := httptest.NewRequest("GET", "/"+name, nil)
		r.Header.Set("Accept-Encoding", tc.accept)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 || w.Header().Get("Content-Encoding") != tc.encoding || w.Body.String() != tc.body || !strings.Contains(w.Header().Get("Content-Type"), "javascript") || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") || w.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatalf("%q: %d %v %s", tc.accept, w.Code, w.Header(), w.Body)
		}
	}
}
