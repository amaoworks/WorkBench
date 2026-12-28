package ai

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"workbench/internal/foundation/database/sqlc"
)

var errWorker = errors.New("AI runtime unavailable")

type Runtime struct {
	mu              sync.Mutex
	path            string
	idle            time.Duration
	timer           *time.Timer
	enabled, closed bool
	child           *worker
	next            uint64
	chat, text      chan struct{}
	queries         *dbsqlc.Queries
}

func NewRuntime(path string, db *sql.DB, idle time.Duration) *Runtime {
	if idle <= 0 {
		idle = 5 * time.Minute
	}
	r := &Runtime{path: path, idle: idle, chat: make(chan struct{}, 4), text: make(chan struct{}, 4)}
	if db != nil {
		r.queries = dbsqlc.New(db)
	}
	return r
}

func bundle(path string) string {
	if path == "" {
		path = os.Getenv("WORKBENCH_AI_RUNTIME")
	}
	if path != "" {
		abs, _ := filepath.Abs(path)
		return abs
	}
	exe, _ := os.Executable()
	path = filepath.Join(filepath.Dir(exe), "ai-runtime/runtime.mjs")
	if _, err := os.Stat(path); err == nil {
		return path
	}
	for dir, _ := os.Getwd(); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		candidate := filepath.Join(dir, "ai-runtime/dist/runtime.mjs")
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return path
}

type worker struct {
	cmd     *exec.Cmd
	ctx     context.Context
	cancel  context.CancelFunc
	out     chan any
	done    chan struct{}
	mu      sync.Mutex
	pending map[string]*pendingRequest
}

type pendingRequest struct {
	frames []frame
	ready  chan struct{}
}

func start(path string) (*worker, error) {
	ctx, cancel := context.WithCancel(context.Background())
	w := &worker{ctx: ctx, cancel: cancel, out: make(chan any, 32), done: make(chan struct{}), pending: make(map[string]*pendingRequest)}
	cmd := exec.Command("node", "--permission", "--allow-fs-read="+path, "--max-old-space-size=128", path)
	w.cmd = cmd
	cmd.Env = []string{"NODE_ENV=production", "TZ=UTC"}
	in, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		in.Close()
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		cancel()
		return nil, err
	}
	go func() {
		defer in.Close()
		enc := json.NewEncoder(in)
		for {
			select {
			case msg := <-w.out:
				if enc.Encode(msg) != nil {
					cancel()
					return
				}
			case <-w.done:
				return
			}
		}
	}()
	go func() {
		defer close(w.done)
		scan := bufio.NewScanner(stdout)
		scan.Buffer(nil, 8<<20)
		for scan.Scan() {
			var f frame
			if json.Unmarshal(scan.Bytes(), &f) != nil {
				break
			}
			// A slow stream or a nested business call must never stall other requests.
			w.mu.Lock()
			if p := w.pending[f.ID]; p != nil {
				p.frames = append(p.frames, f)
				select {
				case p.ready <- struct{}{}:
				default:
				}
			}
			w.mu.Unlock()
		}
		if ctx.Err() == nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
		cancel()
	}()
	return w, nil
}

func (r *Runtime) SetEnabled(enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.enabled = enabled
	if !enabled {
		r.stop()
	}
}

func (r *Runtime) Close() {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	r.stop()
}

func (r *Runtime) stop() {
	if r.timer != nil {
		r.timer.Stop()
		r.timer = nil
	}
	w := r.child
	if w == nil {
		return
	}
	r.child = nil
	w.cancel()
	select {
	case w.out <- map[string]string{"op": "shutdown"}:
	default:
	}
	select {
	case <-w.done:
	case <-time.After(2 * time.Second):
		_ = w.cmd.Process.Kill()
		<-w.done
	}
}

func (r *Runtime) begin(req *request, p *pendingRequest) (*worker, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed || (!r.enabled && req.Op != "models" && req.Op != "test") {
		return nil, ErrUnavailable
	}
	if r.timer != nil {
		r.timer.Stop()
		r.timer = nil
	}
	if r.child != nil && r.child.ctx.Err() != nil {
		r.stop()
	}
	if r.child == nil {
		w, err := start(bundle(r.path))
		if err != nil {
			return nil, err
		}
		r.child = w
	}
	r.next++
	req.ID = strconv.FormatUint(r.next, 10)
	w := r.child
	w.mu.Lock()
	w.pending[req.ID] = p
	w.mu.Unlock()
	return w, nil
}

func (r *Runtime) release(w *worker, id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	w.mu.Lock()
	delete(w.pending, id)
	empty := len(w.pending) == 0
	w.mu.Unlock()
	if r.child != w || !empty {
		return
	}
	if !r.enabled || w.ctx.Err() != nil {
		r.stop()
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(r.idle, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.timer == timer {
			r.stop()
		}
	})
	r.timer = timer
}

func (r *Runtime) run(ctx context.Context, req request, handle func(context.Context, frame) (string, error)) (frame, error) {
	permit := r.text
	if req.Op == "chat" {
		permit = r.chat
	}
	select {
	case permit <- struct{}{}:
		defer func() { <-permit }()
	case <-ctx.Done():
		return frame{}, ctx.Err()
	}
	p := &pendingRequest{ready: make(chan struct{}, 1)}
	w, err := r.begin(&req, p)
	if err != nil {
		return frame{}, err
	}
	defer r.release(w, req.ID)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(w.ctx, cancel)
	defer stop()
	select {
	case w.out <- req:
	case <-ctx.Done():
		return frame{}, ctx.Err()
	}
	terminal := false
	defer func() {
		if !terminal {
			select {
			case w.out <- map[string]string{"id": req.ID, "op": "abort"}:
			case <-w.done:
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			if w.ctx.Err() != nil {
				return frame{}, errWorker
			}
			return frame{}, ctx.Err()
		case <-p.ready:
			w.mu.Lock()
			frames := p.frames
			p.frames = nil
			w.mu.Unlock()
			for _, f := range frames {
				if ctx.Err() != nil {
					return frame{}, ctx.Err()
				}
				switch f.Type {
				case "done":
					terminal = true
					return f, nil
				case "error":
					terminal = true
					return frame{}, errors.New("AI request failed")
				case "tool.call":
					if req.Op != "chat" {
						return frame{}, errWorker
					}
				}
				if handle == nil {
					continue
				}
				value, err := handle(ctx, f)
				if err != nil {
					return frame{}, err
				}
				if f.Type == "tool.call" {
					select {
					case w.out <- map[string]string{"op": "tool.result", "id": req.ID, "callId": f.CallID, "text": value}:
					case <-ctx.Done():
						return frame{}, ctx.Err()
					}
				}
			}
		}
	}
}
