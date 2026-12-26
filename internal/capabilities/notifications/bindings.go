package notifications

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"workbench/internal/contracts"
	db "workbench/internal/foundation/database/sqlc"
)

func (c *Channels) allowRequest(key string, max int) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	times := c.rates[key]
	for len(times) > 0 && !times[0].After(now.Add(-10*time.Minute)) {
		times = times[1:]
	}
	if len(times) >= max {
		return false
	}
	c.rates[key] = append(times, now)
	return true
}

func codeHash(code string) string {
	h := sha256.Sum256([]byte(code))
	return hex.EncodeToString(h[:])
}

func generation(ctx context.Context, q *db.Queries, ch string) (int64, error) {
	if ch == "wechat" {
		return 0, nil
	}
	raw, err := q.GetChannelSetting(ctx, ch)
	if err != nil {
		return 0, err
	}
	var cfg struct {
		Enabled    bool
		Generation int64
	}
	if json.Unmarshal([]byte(raw), &cfg) != nil || !cfg.Enabled {
		return 0, errors.New("channel disabled")
	}
	return cfg.Generation, nil
}

func (c *Channels) issue(ctx context.Context, uid, ch string) (string, time.Time, error) {
	q := db.New(c.db)
	gen, err := generation(ctx, q, ch)
	if err != nil {
		return "", time.Time{}, err
	}
	var key [16]byte
	rand.Read(key[:])
	code := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(key[:])
	expires := c.now().UTC().Add(10 * time.Minute)
	err = q.IssueBindCode(ctx, db.IssueBindCodeParams{UserID: uid, Channel: ch, Generation: gen, CodeHash: codeHash(code), ExpiresAt: expires.UnixMilli()})
	return code, expires, err
}

func clearBinding(ctx context.Context, q *db.Queries, uid, ch string) error {
	if err := q.RemoveBindCode(ctx, db.RemoveBindCodeParams{UserID: uid, Channel: ch}); err != nil {
		return err
	}
	return q.RemoveBinding(ctx, db.RemoveBindingParams{UserID: uid, Channel: ch})
}

func (c *Channels) bind(ctx context.Context, p db.ResolvePeerParams, code string) bool {
	if p.Channel != "telegram" && p.Channel != "feishu" || p.PeerID == "" {
		return false
	}
	if p.Channel == "telegram" {
		c.tg.mu.Lock()
		defer c.tg.mu.Unlock()
	}
	tx, err := c.db.BeginTx(ctx, nil)
	if err != nil {
		return false
	}
	defer tx.Rollback()
	q := db.New(tx)
	gen, err := generation(ctx, q, p.Channel)
	if err != nil || p.Generation != gen {
		return false
	}
	now := c.now().UnixMilli()
	uid, err := q.ConsumeBindCode(ctx, db.ConsumeBindCodeParams{Channel: p.Channel, Generation: gen, CodeHash: codeHash(code), ExpiresAt: now})
	if err != nil {
		return false
	}
	ok, err := c.users.IsUserActiveTx(ctx, tx, uid)
	if err != nil || !ok {
		return false
	}
	if q.RemoveBinding(ctx, db.RemoveBindingParams{UserID: uid, Channel: p.Channel}) != nil {
		return false
	}
	if q.InsertBinding(ctx, db.InsertBindingParams{UserID: uid, Channel: p.Channel, Generation: gen, PeerID: p.PeerID, BindingID: uuid.NewString(), Enabled: 1, Verified: 1, ActivatedAt: now}) != nil {
		return false
	}
	if p.Channel == "telegram" && q.SaveTelegramRecipient(ctx, db.SaveTelegramRecipientParams{UserID: uid, ChatID: p.PeerID, Enabled: 1, BotGeneration: gen, ActivatedAt: now}) != nil {
		return false
	}
	return tx.Commit() == nil
}

func (c *Channels) resolve(ctx context.Context, tx *sql.Tx, p db.ResolvePeerParams) (db.ChannelBinding, error) {
	q := db.New(tx)
	gen, err := generation(ctx, q, p.Channel)
	if err != nil || gen != p.Generation {
		return db.ChannelBinding{}, contracts.ErrUnauthenticated
	}
	b, err := q.ResolvePeer(ctx, p)
	if err != nil {
		return b, err
	}
	active, err := c.users.IsUserActiveTx(ctx, tx, b.UserID)
	if err != nil || !active {
		return b, contracts.ErrUnauthenticated
	}
	return b, nil
}
