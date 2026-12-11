package store

import (
	"context"
	"reflect"
	"testing"
)

// The per-user state bundle's persistence (auth design: "Per-user state"):
// the empty-bundle read for a never-written user, the whole-bundle
// upsert, and the per-user separation. Like the rest of the suite they
// need REDATA_TEST_POSTGRES_URL and skip without it.

func TestAuthStateRoundTrip(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.UpsertAuthUser(ctx, "bob", "bob@example.com", "Bob"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}

	// A user who never wrote state reads the empty bundle — not an error.
	empty, err := p.GetAuthState(ctx, "alice")
	if err != nil {
		t.Fatalf("GetAuthState (never written): %v", err)
	}
	if len(empty.Favorites) != 0 || len(empty.Views) != 0 || len(empty.HiddenPresets) != 0 {
		t.Errorf("never-written bundle = %+v, want empty", empty)
	}

	// The round trip keeps the bundle whole, order included.
	st := AuthState{
		Favorites:     []string{"s2", "s1"},
		Views:         []AuthStateView{{Name: "my view", Params: "q=HITL"}},
		HiddenPresets: []string{"Vehicle V42"},
	}
	if err := p.PutAuthState(ctx, "alice", st); err != nil {
		t.Fatalf("PutAuthState: %v", err)
	}
	got, err := p.GetAuthState(ctx, "alice")
	if err != nil {
		t.Fatalf("GetAuthState: %v", err)
	}
	if !reflect.DeepEqual(got, st) {
		t.Errorf("GetAuthState = %+v, want %+v", got, st)
	}

	// The write replaces the whole bundle — it does not merge.
	replaced := AuthState{Favorites: []string{"s9"}}
	if err := p.PutAuthState(ctx, "alice", replaced); err != nil {
		t.Fatalf("PutAuthState (replace): %v", err)
	}
	got, err = p.GetAuthState(ctx, "alice")
	if err != nil {
		t.Fatalf("GetAuthState (replaced): %v", err)
	}
	if !reflect.DeepEqual(got, replaced) {
		t.Errorf("replaced bundle = %+v, want %+v", got, replaced)
	}

	// Per-user separation: bob reads his own (empty) bundle.
	bobState, err := p.GetAuthState(ctx, "bob")
	if err != nil {
		t.Fatalf("GetAuthState (bob): %v", err)
	}
	if len(bobState.Favorites) != 0 || len(bobState.Views) != 0 || len(bobState.HiddenPresets) != 0 {
		t.Errorf("bob's bundle = %+v, want empty (no cross-user read)", bobState)
	}
}
