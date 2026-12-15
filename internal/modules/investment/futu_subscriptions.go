package investment

import (
	"context"
	"errors"

	"workbench/internal/contracts"
)

type subKey struct {
	symbol string
	period string
}

type browserSubKey struct {
	symbol     string
	resolution string
	session    string
}

func streamKeys(key browserSubKey) []subKey {
	if key.resolution == "" {
		return []subKey{{symbol: key.symbol}}
	}
	period := futuPeriods[key.resolution].stream
	switch key.session {
	case "night":
		return []subKey{{key.symbol, period + "_ovn"}}
	case "premarket", "postmarket":
		return []subKey{{key.symbol, period + "_ba"}}
	case "extended":
		return []subKey{{key.symbol, period}, {key.symbol, period + "_ba"}}
	case "equity24h":
		return []subKey{{key.symbol, period}, {key.symbol, period + "_ba"}, {key.symbol, period + "_ovn"}}
	default:
		return []subKey{{key.symbol, period}}
	}
}

func (g *futuGateway) browserCommand(ctx context.Context, command, owner, generation, symbol, resolution, session string) (string, bool, error) {
	g.subMu.Lock()
	defer g.subMu.Unlock()
	principal, _ := contracts.CurrentPrincipal(ctx)

	g.mu.Lock()
	current := g.generationTokenLocked()
	var client *futuWSClient
	if generation == current && principal.UserID != "" {
		for peer := range g.clients {
			if peer.userID == principal.UserID && peer.sessionID == principal.SessionID && peer.owner == owner && peer.generation == generation {
				client = peer
				break
			}
		}
	}
	if client == nil {
		g.mu.Unlock()
		return current, false, nil
	}
	if resolution == "" {
		session = ""
	} else {
		period, ok := futuPeriods[resolution]
		if !ok {
			g.mu.Unlock()
			return current, false, errors.New("不支持的 K 线周期")
		}
		if !client.main {
			session = "night"
		}
		if session == "" {
			session = "regular"
		}
		if _, err := futuSession(session); err != nil || (period.minutes == 0 && session != "regular") {
			g.mu.Unlock()
			return current, false, errors.New("无效的交易时段")
		}
		if (session == "night" || session == "equity24h") && !client.upstream.market.config.OvernightEnabled {
			g.mu.Unlock()
			return current, false, errOverlayOff
		}
	}
	key := browserSubKey{symbol, resolution, session}
	_, held := client.subs[key]
	if (command == "ADD") == held {
		g.mu.Unlock()
		return current, true, nil
	}
	if command == "ADD" {
		total := 0
		for peer := range g.clients {
			if peer.userID == client.userID {
				total += len(peer.subs)
			}
		}
		if len(client.subs) >= 64 || total >= 128 {
			g.mu.Unlock()
			return current, false, errors.New("订阅数量超过限制")
		}
	}
	g.mu.Unlock()

	upstream := client.upstream
	keys := streamKeys(key)
	if command == "ADD" {
		if _, err := upstream.market.requireEquities(ctx, []string{symbol}); err != nil {
			return current, false, err
		}
		g.mu.Lock()
		_, online := g.clients[client]
		if !online || g.client != upstream {
			g.mu.Unlock()
			return g.currentGeneration(), false, nil
		}
		client.subs[key] = struct{}{}
		g.mu.Unlock()
		for i, up := range keys {
			if err := g.holdStream(ctx, upstream, up); err != nil {
				g.mu.Lock()
				delete(client.subs, key)
				g.mu.Unlock()
				for _, held := range keys[:i] {
					_ = g.releaseStream(ctx, upstream, held)
				}
				return g.currentGeneration(), false, err
			}
		}
		if resolution == "" {
			if rows, _, err := upstream.market.stockQuotes(ctx, []string{symbol}); err == nil {
				if q, ok := rows[symbol].quote(symbol, "", g.deps.now(), upstream.market.config.OvernightEnabled, !client.main); ok {
					g.broadcastQuote(upstream, q, client.main, true)
				}
			}
		}
	} else {
		g.mu.Lock()
		delete(client.subs, key)
		g.mu.Unlock()
		for _, up := range keys {
			if err := g.releaseStream(ctx, upstream, up); err != nil {
				return g.currentGeneration(), false, err
			}
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	_, online := g.clients[client]
	return g.generationTokenLocked(), online && g.client == upstream, nil
}

func (g *futuGateway) currentGeneration() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.generationTokenLocked()
}

// subMu serializes reference updates with upstream commands and disconnect cleanup.
func (g *futuGateway) holdStream(ctx context.Context, client *futuStream, key subKey) error {
	g.mu.Lock()
	if g.client != client {
		g.mu.Unlock()
		return errors.New("富途连接已变更")
	}
	refs := g.refs[key]
	if refs == 0 && len(g.refs) >= 1024 {
		g.mu.Unlock()
		return errors.New("共享行情订阅额度已用尽")
	}
	g.mu.Unlock()
	if refs == 0 {
		if err := client.subscribe(ctx, key, true); err != nil {
			return err
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.client != client {
		return errors.New("富途连接已变更")
	}
	g.refs[key] = refs + 1
	return nil
}

func (g *futuGateway) releaseStream(ctx context.Context, client *futuStream, key subKey) error {
	g.mu.Lock()
	if g.client != client {
		g.mu.Unlock()
		return nil
	}
	refs := g.refs[key]
	if refs <= 1 {
		delete(g.refs, key)
	} else {
		g.refs[key] = refs - 1
	}
	g.mu.Unlock()
	if refs != 1 {
		return nil
	}
	if err := client.subscribe(ctx, key, false); err != nil {
		client.close()
		return err
	}
	return nil
}
