package investment

import "net/http"

func (m *Module) serveTerminal(w http.ResponseWriter, r *http.Request) {
	if m.deps.Terminal == nil {
		http.Error(w, "investment terminal unavailable", http.StatusServiceUnavailable)
		return
	}
	m.deps.Terminal(w, r)
}
