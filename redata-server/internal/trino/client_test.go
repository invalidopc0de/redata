package trino

import "testing"

func TestBuildDSN(t *testing.T) {
	tests := []struct {
		name string
		url  string
		user string
		want string
	}{
		{name: "injects user", url: "http://trino:8080", user: "redata", want: "http://redata@trino:8080"},
		{name: "host only", url: "http://localhost:8889", user: "mark", want: "http://mark@localhost:8889"},
		{name: "empty user leaves url", url: "http://trino:8080", user: "", want: "http://trino:8080"},
		{name: "existing user wins", url: "http://ops@trino:8080", user: "redata", want: "http://ops@trino:8080"},
		{name: "https preserved", url: "https://trino.example.com", user: "redata", want: "https://redata@trino.example.com"},
		{name: "unparseable url passes through", url: "http://[::1", user: "redata", want: "http://[::1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := buildDSN(tt.url, tt.user); got != tt.want {
				t.Errorf("buildDSN(%q, %q) = %q, want %q", tt.url, tt.user, got, tt.want)
			}
		})
	}
}

func TestQuoteIdent(t *testing.T) {
	if got, want := QuoteIdent(`thrust [lbf]`), `"thrust [lbf]"`; got != want {
		t.Errorf("QuoteIdent = %q, want %q", got, want)
	}
	if got, want := QuoteIdent(`we"ird`), `"we""ird"`; got != want {
		t.Errorf("QuoteIdent embedded quote = %q, want %q", got, want)
	}
}
