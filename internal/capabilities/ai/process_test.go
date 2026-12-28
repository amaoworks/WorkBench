package ai

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestWorkerLifecycle(t *testing.T) {
	r := NewRuntime("", nil, 0)
	defer r.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	ping := func() error { _, err := r.run(ctx, request{Op: "ping"}, nil); return err }
	if ping() == nil || r.child != nil {
		t.Fatal("disabled worker started")
	}
	started := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/models" {
			io.WriteString(w, `{"data":[]}`)
			return
		}
		started <- struct{}{}
		<-req.Context().Done()
	}))
	defer server.Close()
	e := Endpoint{"openai-responses", server.URL, "key"}
	if _, err := r.ListModels(ctx, e); err != nil || r.child != nil {
		t.Fatalf("draft probe leaked child: %v", err)
	}
	r.SetEnabled(true)
	if r.child != nil {
		t.Fatal("eager start")
	}
	for _, disable := range []bool{false, true} {
		done := make(chan error, 1)
		go func() { _, err := r.ListModels(ctx, Endpoint{e.API, e.BaseURL + "/wait", e.APIKey}); done <- err }()
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		r.mu.Lock()
		w := r.child
		r.mu.Unlock()
		if disable {
			r.SetEnabled(false)
		} else {
			_ = w.cmd.Process.Kill()
		}
		if err := <-done; err == nil {
			t.Fatal("inflight request survived shutdown")
		}
		if disable && ping() == nil {
			t.Fatal("disabled worker accepted ping")
		}
		r.SetEnabled(true)
		if err := ping(); err != nil {
			t.Fatal(err)
		}
	}
	r.mu.Lock()
	r.idle = 25 * time.Millisecond
	w := r.child
	r.mu.Unlock()
	if err := ping(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-w.done:
	case <-ctx.Done():
		t.Fatal("idle child still alive")
	}
}
