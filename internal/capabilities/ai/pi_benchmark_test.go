package ai

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"workbench/internal/contracts"
)

func BenchmarkPiIPCPing(b *testing.B) {
	r := NewRuntime("", nil, 0)
	defer r.Close()
	r.SetEnabled(true)
	ping := func() {
		if _, err := r.run(b.Context(), request{Op: "ping"}, nil); err != nil {
			b.Fatal(err)
		}
	}
	ping()
	b.ResetTimer()
	for b.Loop() {
		ping()
	}
}

func BenchmarkPiTextMock(b *testing.B) {
	r := NewRuntime("", nil, 0)
	defer r.Close()
	r.SetEnabled(true)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, completion)
	}))
	defer server.Close()
	p := &PiProvider{Runtime: r, Endpoint: Endpoint{"openai-completions", server.URL, "key"}, Profiles: map[string]string{"default": "mock"}}
	ctx := aiUserContext("owner")
	input := contracts.GenerateRequest{Messages: []contracts.AIMessage{TextMessage("user", "ping")}}
	for i := 0; i <= b.N; i++ {
		if i == 1 {
			b.ResetTimer()
		}
		v, err := p.generate(ctx, "text", "text", input, nil)
		if err != nil || v.Text != "OK" {
			b.Fatalf("text %q: %v", v.Text, err)
		}
	}
	b.StopTimer()
}

// Sample a full tool turn. The mock timestamps both the tool request and the
// first text chunk, so relay time excludes upstream inference and tool latency.
func BenchmarkPiStream(b *testing.B) {
	db := openAIDatabase(b)
	seedUsers(b, db.SQL())
	var writes atomic.Int32
	tool := continuationWriteTool(&writes)
	tool.Name = "news.create_digest"
	tools, err := NewToolRuntime(db.SQL(), []contracts.AITool{tool}, func(contracts.ModuleID) bool { return true })
	if err != nil {
		b.Fatal(err)
	}
	var sequence atomic.Int32
	sent := make(chan time.Time, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		if !strings.Contains(string(body), "tool_call_id") {
			chunk := strings.Replace(toolCompletion, "call1", fmt.Sprint("call", sequence.Add(1)), 1)
			sent <- time.Now()
			fmt.Fprintf(w, chunk, "1")
		} else {
			sent <- time.Now()
			io.WriteString(w, completion)
		}
	}))
	defer server.Close()
	r := NewRuntime("", nil, 0)
	defer r.Close()
	r.SetEnabled(true)
	p := &PiProvider{Runtime: r, Endpoint: Endpoint{"openai-completions", server.URL, "key"}, Profiles: map[string]string{"default": "mock"}}
	g, _ := NewGateway(p, tools)
	ctx := aiUserContext("owner")
	input := contracts.GenerateRequest{Messages: []contracts.AIMessage{TextMessage("user", "ping")}}
	var cold, ttft, relay, roundtrip []time.Duration
	for range 20 {
		start := time.Now()
		if _, err := r.run(ctx, request{Op: "ping"}, nil); err != nil {
			b.Fatal(err)
		}
		cold = append(cold, time.Since(start))
		r.SetEnabled(false)
		r.SetEnabled(true)
	}
	for i := 0; i <= b.N; i++ {
		start := time.Now()
		stream, err := g.Stream(ctx, input)
		if err != nil {
			b.Fatal(err)
		}
		var first time.Time
		for event := range stream.Events() {
			if event.Err != nil {
				b.Fatal(event.Err)
			}
			if event.Text != "" && first.IsZero() {
				first = time.Now()
			}
		}
		stream.Close()
		if first.IsZero() || len(sent) != 2 {
			b.Fatal("incomplete tool turn")
		}
		toolAt, textAt := <-sent, <-sent
		if i > 0 {
			ttft = append(ttft, first.Sub(start))
			relay = append(relay, first.Sub(textAt))
			roundtrip = append(roundtrip, textAt.Sub(toolAt))
		} else {
			b.ResetTimer()
		}
	}
	b.StopTimer()
	if writes.Load() != int32(b.N+1) {
		b.Fatal("tool was not executed")
	}
	for name, values := range map[string][]time.Duration{"cold": cold, "ttft": ttft, "relay": relay, "tool": roundtrip} {
		slices.Sort(values)
		b.ReportMetric(float64(values[(len(values)-1)/2].Microseconds()), name+"-median-us")
		b.ReportMetric(float64(values[(len(values)*95-1)/100].Microseconds()), name+"-p95-us")
	}
	for name, pid := range map[string]int{"Go": os.Getpid(), "Node": r.child.cmd.Process.Pid} {
		out, err := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", "rss=,pcpu=").Output()
		if err != nil {
			b.Fatal(err)
		}
		var rss, cpu float64
		if _, err = fmt.Sscan(string(out), &rss, &cpu); err != nil {
			b.Fatal(err)
		}
		b.ReportMetric(rss, name+"-RSS-KiB")
		b.ReportMetric(cpu, name+"-CPU-%")
	}
}
