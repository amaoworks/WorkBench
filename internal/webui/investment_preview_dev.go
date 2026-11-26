//go:build dev

package webui

import (
	"os"
	"path/filepath"
)

func (h *Handler) investmentPreviewHTML() ([]byte, error) {
	dir := os.Getenv("WORKBENCH_DEV_WEB_DIR")
	if dir == "" {
		return nil, os.ErrNotExist
	}
	return os.ReadFile(filepath.Join(dir, investmentPreviewEntry))
}
