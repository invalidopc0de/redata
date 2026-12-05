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
	"github.com/invalidopc0de/redata-server/internal/trino"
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
	} else if _, perr := startTimeseries(ctx, cfg, db); perr != nil {
		log.Fatalf("redata-server: timeseries startup: %v", perr)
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

// startTimeseries prepares the ingest infrastructure: the object-store
// client plus idempotent bucket provisioning, the Trino connection, and the
// worker pool. The upload endpoint (next step of the slice) enqueues jobs
// into the returned service.
func startTimeseries(ctx context.Context, cfg *config.Config, jobs ingest.JobStore) (*ingest.Service, error) {
	objectStore, err := ingest.NewObjectStore(cfg.S3)
	if err != nil {
		return nil, err
	}
	if err := objectStore.EnsureBuckets(ctx); err != nil {
		return nil, err
	}
	engine, err := trino.New(cfg.Trino.URL)
	if err != nil {
		return nil, err
	}
	svc := ingest.NewService(jobs, objectStore, engine, ingest.TrinoConfig{
		Catalog:        cfg.Trino.Catalog,
		Namespace:      cfg.Trino.Namespace,
		StagingCatalog: cfg.Trino.StagingCatalog,
	}, cfg.Ingest.Workers)
	svc.Start(ctx)
	log.Printf("redata-server: timeseries ingest ready (staging s3://%s, warehouse s3://%s, trino %s, %d workers)",
		cfg.S3.StagingBucket, cfg.S3.WarehouseBucket, cfg.Trino.URL, cfg.Ingest.Workers)
	return svc, nil
}

// Compile-time wiring checks: the concrete types satisfy the pipeline's
// seams as passed above.
var (
	_ ingest.JobStore   = (*store.Postgres)(nil)
	_ ingest.FileStore  = (*ingest.ObjectStore)(nil)
	_ ingest.SQLBackend = (*trino.Client)(nil)
)
