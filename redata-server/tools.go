//go:build tools

// Tools pinning: keeps code-generation dependencies (gqlgen) in go.mod and
// vendor/ without compiling them into the server binary. Run `go generate
// ./...` (see graph/resolver.go) to use them.

package tools

import (
	_ "github.com/99designs/gqlgen"
)
