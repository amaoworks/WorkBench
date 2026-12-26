package todo

import (
	"context"
	"path/filepath"
	"testing"
	"testing/fstest"

	"workbench/internal/contracts"
	workbenchdb "workbench/internal/foundation/database"
)

func TestOwnershipMigrationBackfillsLegacyData(t *testing.T) {
	ctx := context.Background()
	db, err := workbenchdb.Open(ctx, workbenchdb.Config{Path: filepath.Join(t.TempDir(), "legacy.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.MigrateCore(ctx); err != nil {
		t.Fatal(err)
	}
	legacy := fstest.MapFS{}
	for _, name := range []string{"00001_todo.sql", "00002_wallos.sql", "00003_priority_category.sql", "00004_revision_idempotency.sql"} {
		data, err := migrations.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		legacy["migrations/"+name] = &fstest.MapFile{Data: data}
	}
	if err := db.MigrateModule(ctx, "todo", contracts.MigrationSet{FS: legacy, Dir: "migrations"}); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO todo_tasks(id, title, created_at, updated_at, due_at) VALUES ('legacy-task', 'Existing task', 1, 1, 1000)`,
		`INSERT INTO notifications(id, recipient_id, source_module, external, severity, title, content, idempotency_key, created_at)
		 VALUES ('due', 'owner', 'todo', 1, 'warning', 'due', 'Existing task', 'todo:due:legacy-task:1000', 1001)`,
		`INSERT INTO todo_create_requests(request_key, request_hash, response_json) VALUES ('same', 'hash', '{"id":"legacy-task"}')`,
		`INSERT INTO todo_wallos_settings(id, config, last_sync, last_error) VALUES (1, '{"apiKey":"legacy-secret"}', 123, 'old status')`,
		`INSERT INTO todo_wallos_occurrences(source, subscription_id, payment_date, task_id) VALUES ('source', '1', '2026-09-10', 'legacy-task')`,
	} {
		if _, err := db.SQL().ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"00005_user_ownership.sql", "00006_due_reminders.sql"} {
		path := "migrations/" + name
		data, err := migrations.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		legacy[path] = &fstest.MapFile{Data: data}
	}
	if err := db.MigrateModule(ctx, "todo", contracts.MigrationSet{FS: legacy, Dir: "migrations"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.SQL().Exec(`INSERT INTO todo_tasks(id,title,created_at,updated_at,due_at,completed_at) VALUES ('pending','pending',1,1,2000,NULL),('done','done',1,1,3000,4000)`); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateModule(ctx, "todo", contracts.MigrationSet{FS: migrations, Dir: "migrations"}); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"todo_tasks", "todo_reminders", "todo_task_completions", "todo_create_requests", "todo_wallos_occurrences"} {
		var owner string
		if err := db.SQL().QueryRowContext(ctx, "SELECT user_id FROM "+table).Scan(&owner); err != nil || owner != contracts.LegacyUserID {
			t.Fatalf("%s owner = %q, %v", table, owner, err)
		}
	}
	var id string
	var count int
	if err := db.SQL().QueryRow("SELECT COUNT(*),MIN(id) FROM todo_reminders").Scan(&count, &id); err != nil || count != 1 || id != "pending" {
		t.Fatalf("backfill %d %s %v", count, id, err)
	}
	if err := db.SQL().QueryRow("SELECT task_id FROM todo_task_completions WHERE completed_at=4000 AND scheduled_due_at=3000").Scan(&id); err != nil || id != "done" {
		t.Fatalf("completion %s %v", id, err)
	}
	// Natural keys are unique within an owner, not across owners.
	for _, statement := range []string{
		`INSERT INTO todo_create_requests(user_id, request_key, request_hash, response_json) VALUES ('bob', 'same', 'new-hash', '{}')`,

		`INSERT INTO todo_wallos_occurrences(user_id, source, subscription_id, payment_date, task_id) VALUES ('bob', 'source', '1', '2026-09-10', 'bob-task')`,
	} {
		if _, err := db.SQL().ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
		if _, err := db.SQL().ExecContext(ctx, statement); err == nil {
			t.Fatalf("duplicate owner key accepted: %s", statement)
		}
	}
}
