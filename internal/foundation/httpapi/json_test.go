package httpapi

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDecodeRejectsTrailingJSON(t *testing.T) {
	for _, body := range []string{"{} null", "{} {", "{} []"} {
		if Decode(httptest.NewRecorder(), httptest.NewRequest("POST", "/", strings.NewReader(body)), new(struct{}), 100) == nil {
			t.Error(body)
		}
	}
}
