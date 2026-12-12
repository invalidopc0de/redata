package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"

	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/handler/extension"
	"github.com/99designs/gqlgen/graphql/handler/lru"
	"github.com/99designs/gqlgen/graphql/handler/transport"
	"github.com/99designs/gqlgen/graphql/playground"
	"github.com/invalidopc0de/redata-server/graph"
	"github.com/invalidopc0de/redata-server/internal/artifacts"
	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/config"
	"github.com/invalidopc0de/redata-server/internal/ingest"
	"github.com/invalidopc0de/redata-server/internal/series"
	"github.com/invalidopc0de/redata-server/internal/server"
	"github.com/invalidopc0de/redata-server/internal/stats"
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
	// D8), then start the pipeline when the timeseries config is complete.
	// A server without that config still serves metadata features; the
	// timeseries endpoints answer 503 with the reason until it is supplied.
	marked, err := db.MarkInterruptedJobs(ctx)
	if err != nil {
		log.Fatalf("redata-server: marking interrupted ingest jobs: %v", err)
	}
	if marked > 0 {
		log.Printf("redata-server: marked %d interrupted ingest job(s) failed; re-upload to ingest", marked)
	}

	// Auth (the full login wall, auth design): the server refuses to start
	// without the OIDC configuration — the wall has no auth-off mode, and
	// discovery needs the IdP up (compose gates the start on its health).
	if verr := cfg.ValidateAuth(); verr != nil {
		log.Fatalf("redata-server: %v", verr)
	}
	authSvc, aerr := auth.NewService(ctx, auth.Config{
		Issuer:         cfg.Auth.Issuer,
		InternalOrigin: cfg.Auth.InternalOrigin,
		ClientID:       cfg.Auth.ClientID,
		RedirectBase:   cfg.Auth.RedirectBase,
		AdminEmail:     cfg.Auth.AdminEmail,
		BootstrapToken: cfg.Auth.BootstrapToken,
	}, db)
	if aerr != nil {
		log.Fatalf("redata-server: auth: %v", aerr)
	}

	// The object store (artifacts design D1: the artifacts slice takes
	// the telemetry ingest path's bucket handling). Built once and shared
	// by the timeseries pipeline and the artifacts surface; nil when the
	// server has no S3 config, in which case both say why they are off.
	var objectStore *ingest.ObjectStore
	if cfg.S3.Endpoint != "" && cfg.S3.AccessKey != "" && cfg.S3.SecretKey != "" {
		objectStore, err = ingest.NewObjectStore(cfg.S3)
		if err != nil {
			log.Fatalf("redata-server: creating object store: %v", err)
		}
		if err := objectStore.EnsureBuckets(ctx); err != nil {
			log.Fatalf("redata-server: ensuring buckets: %v", err)
		}
	}

	var uploadHandler http.Handler
	var tsBundle *timeseries
	if verr := cfg.ValidateTimeseries(); verr != nil {
		log.Printf("redata-server: timeseries ingest disabled: %v", verr)
		uploadHandler = ingest.UnavailableHandler(verr)
	} else {
		ts, serr := startTimeseries(ctx, cfg, db, objectStore)
		if serr != nil {
			log.Fatalf("redata-server: timeseries startup: %v", serr)
		}
		tsBundle = ts
		uploadHandler = ingest.NewUploadHandler(db, db, db, ts.files, ts.service, cfg.Ingest.MaxUploadBytes)
	}

	// Artifacts (design D2/D3): the REST surface over the object store.
	var artifactsHandler http.Handler
	if objectStore == nil {
		artifactsHandler = artifacts.UnavailableHandler(
			errors.New("s3 endpoint and credentials not configured"))
	} else {
		artifactsHandler = artifacts.NewHandler(db, db, db, objectStore, cfg.Artifacts.MaxBytes)
	}

	var seriesService *series.Service
	var statsService *stats.Service
	if tsBundle != nil {
		seriesService = series.NewService(db, tsBundle.engine, series.Config{
			Catalog:   cfg.Trino.Catalog,
			Namespace: cfg.Trino.Namespace,
		})
		statsService = stats.NewService(db, tsBundle.engine, stats.Config{
			Catalog:   cfg.Trino.Catalog,
			Namespace: cfg.Trino.Namespace,
		})
	}

	srv := handler.New(graph.NewExecutableSchema(graph.Config{
		Resolvers: &graph.Resolver{
			SystemStore:     db,
			GroupStore:      db,
			RunStore:        db,
			PropertyStore:   db,
			ChannelStore:    db,
			StreamStore:     db,
			IngestStore:     db,
			SnapshotStore:   db,
			AnnotationStore: db,
			ReviewStore:     db,
			ArtifactStore:   db,
			TokenStore:      db,
			RoleStore:       db,
			RbacStore:       db,
			AuthStateStore:  db,
			Plot:            seriesService,
			Stats:           statsService,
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

	router := server.NewRouter(srv, playground.Handler("reData GraphQL", "/query"), uploadHandler, artifactsHandler, cfg.StaticDir, cfg.DocsDir)
	// The wall fronts the whole router: the auth routes live on the edge,
	// everything else requires a session (docs and static assets public).
	handler := auth.Mount(authSvc, router)

	port := os.Getenv("PORT")
	if port == "" {
		port = defaultPort
	}

	log.Printf("redata-server: listening on :%s (GraphQL at /query, playground at /playground)", port)
	log.Fatal(http.ListenAndServe(":"+port, handler))
}

// timeseries bundles the running ingest pipeline's pieces.
type timeseries struct {
	service *ingest.Service
	files   *ingest.ObjectStore
	engine  *trino.Client
}

// startTimeseries prepares the ingest infrastructure: the object-store
// client (built by the caller — the artifacts surface shares it), the
// Trino connection, and the worker pool. The upload handler builds on the
// returned pieces.
func startTimeseries(
	ctx context.Context,
	cfg *config.Config,
	jobs ingest.JobStore,
	objectStore *ingest.ObjectStore,
) (*timeseries, error) {
	engine, err := trino.New(cfg.Trino.URL, cfg.Trino.User)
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
	return &timeseries{service: svc, files: objectStore, engine: engine}, nil
}

// Compile-time wiring checks: the concrete types satisfy the pipeline's
// seams as passed above.
var (
	_ auth.AuthStore    = (*store.Postgres)(nil)
	_ ingest.JobStore   = (*store.Postgres)(nil)
	_ ingest.FileStore  = (*ingest.ObjectStore)(nil)
	_ ingest.SQLBackend = (*trino.Client)(nil)
	_ ingest.RunLookup  = (*store.Postgres)(nil)
	_ ingest.JobWrites  = (*store.Postgres)(nil)
	_ ingest.UploadSink = (*ingest.ObjectStore)(nil)
	_ ingest.JobQueue   = (*ingest.Service)(nil)
	_ series.Reader     = (*trino.Client)(nil)
	_ stats.Reader      = (*trino.Client)(nil)
	_ store.RbacStore   = (*store.Postgres)(nil)
)
