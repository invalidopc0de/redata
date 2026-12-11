// Package buildinfo carries the running build's identity (REQ-ops.version):
// the version endpoint reports it, so the UI, the e2e gates, and support
// can tell exactly what is running. The values stamp at image build via
// linker flags (the Dockerfile passes the host's git state through build
// args); an unstamped build falls back to a startup git lookup of the live
// tree, and a build with neither — the container, where no git metadata
// exists — answers the defaults below.
package buildinfo

import (
	"os/exec"
	"strings"
	"sync"
)

// The stamped values, set by linker flags at build time; the initializers
// are the fallback source when nothing stamps them (the version constant
// REQ-ops.version asks for, overridable by the same flags).
var (
	Version = "dev"
	Commit  string
	Branch  string
	BuiltAt string
	// Dirty is the string "true"/"false" — linker flags set strings only.
	Dirty string
)

// Info is the version endpoint's payload.
type Info struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	Branch  string `json:"branch"`
	BuiltAt string `json:"builtAt"`
	Dirty   bool   `json:"dirty"`
}

var resolveOnce sync.Once
var resolved Info

// Resolve returns the build's identity, resolving once: the stamps when
// the build carried them, else a git lookup of the live tree (dev runs
// report the tree they run from), else the defaults. The lookup caches —
// a server answers from memory for its whole life, and a container without
// git metadata never retries.
func Resolve() Info {
	resolveOnce.Do(func() {
		resolved = Info{
			Version: Version,
			Commit:  Commit,
			Branch:  Branch,
			BuiltAt: BuiltAt,
			Dirty:   Dirty == "true",
		}
		if resolved.Commit != "" {
			return
		}
		if head, err := gitOutput("rev-parse", "HEAD"); err == nil {
			resolved.Commit = head
		}
		if branch, err := gitOutput("rev-parse", "--abbrev-ref", "HEAD"); err == nil {
			resolved.Branch = branch
		}
		if status, err := gitOutput("status", "--porcelain", "--untracked-files=no"); err == nil {
			resolved.Dirty = strings.TrimSpace(status) != ""
		}
	})
	return resolved
}

// gitOutput runs a git command in the working directory and returns its
// trimmed stdout; the error carries the failure (no git binary, or not a
// repository — the container's case).
func gitOutput(args ...string) (string, error) {
	out, err := exec.Command("git", args...).Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}
