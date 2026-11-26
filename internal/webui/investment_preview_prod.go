//go:build !dev

package webui

import "io/fs"

func (h *Handler) investmentPreviewHTML() ([]byte, error) {
	return fs.ReadFile(h.assets, investmentPreviewEntry)
}
