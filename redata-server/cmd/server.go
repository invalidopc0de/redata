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
