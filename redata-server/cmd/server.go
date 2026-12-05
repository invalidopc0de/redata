package main

import (
	"context"
	"log"
	"net/http"
	"os"

	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/handler/extension"
	"github.com/99designs/gqlgen/graphql/handler/lru"
	"github.com/99designs/gqlgen/graphql/handler/transport"
	"github.com/99designs/gqlgen/graphql/playground"
	"github.com/invalidopc0de/redata-server/graph"
	"github.com/invalidopc0de/redata-server/internal/config"
	"github.com/invalidopc0de/redata-server/internal/ingest"
	"github.com/invalidopc0de/redata-server/internal/server"
	"github.com/invalidopc0de/redata-server/internal/store"
	"github.com/vektah/gqlparser/v2/ast"
)

const defaultPort = "8080"

func main() {
	cfg, err := config.Load("")
	if err != nil {
		log.Fatalf("redata-server: loading config: %v", err)
	}

	ctx := context.Background()
	db, err := store.Open(ctx, cfg.Postgres.DSN())
	if err != nil {
		log.Fatalf("redata-server: opening store: %v", err)
	}
	defer db.Close()

	// Timeseries ingest (design D10-D12): fail — not silently resume — any
	// jobs a previous shutdown left in flight (re-ingest is not idempotent,
	// D8), then provision the object-store buckets when the timeseries
	// config is complete. A server without that config still serves metadata
	// features; timeseries endpoints report a clear error until it is
	// supplied.
	marked, err := db.MarkInterruptedJobs(ctx)
	if err != nil {
		log.Fatalf("redata-server: marking interrupted ingest jobs: %v", err)
	}
	if marked > 0 {
		log.Printf("redata-server: marked %d interrupted ingest job(s) failed; re-upload to ingest", marked)
	}
	if err := cfg.ValidateTimeseries(); err != nil {
		log.Printf("redata-server: timeseries ingest disabled: %v", err)
	} else if _, perr := provisionTimeseries(ctx, cfg); perr != nil {
		log.Fatalf("redata-server: timeseries provisioning: %v", perr)
	}

	srv := handler.New(graph.NewExecutableSchema(graph.Config{
		Resolvers: &graph.Resolver{
			SystemStore:   db,
			RunStore:      db,
			PropertyStore: db,
		},
	}))

	srv.AddTransport(transport.Options{})
	srv.AddTransport(transport.GET{})
	srv.AddTransport(transport.POST{})

	srv.SetQueryCache(lru.New[*ast.QueryDocument](1000))

	srv.Use(extension.Introspection{})
	srv.Use(extension.AutomaticPersistedQuery{
		Cache: lru.New[string](100),
	})

	router := server.NewRouter(srv, playground.Handler("reData GraphQL", "/query"), cfg.StaticDir)

	port := os.Getenv("PORT")
	if port == "" {
		port = defaultPort
	}

	log.Printf("redata-server: listening on :%s (GraphQL at /query, playground at /playground)", port)
	log.Fatal(http.ListenAndServe(":"+port, router))
}

// provisionTimeseries prepares the ingest infrastructure: the object-store
// client plus idempotent bucket provisioning. The upload endpoint and worker
// pool (later steps of the slice) build on the returned store.
func provisionTimeseries(ctx context.Context, cfg *config.Config) (*ingest.ObjectStore, error) {
	store, err := ingest.NewObjectStore(cfg.S3)
	if err != nil {
		return nil, err
	}
	if err := store.EnsureBuckets(ctx); err != nil {
		return nil, err
	}
	log.Printf("redata-server: timeseries ingest ready (staging s3://%s, warehouse s3://%s)",
		cfg.S3.StagingBucket, cfg.S3.WarehouseBucket)
	return store, nil
}
