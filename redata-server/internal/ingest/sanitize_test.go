package ingest

import "testing"

func TestSanitizeColumn(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{name: "plain", in: "thrust", want: "thrust"},
		{name: "lowercases", in: "Thrust", want: "thrust"},
		{name: "spaces and punctuation collapse", in: "Thrust  Value!", want: "thrust_value"},
		{name: "underscore runs collapse", in: "a__b", want: "a_b"},
		{name: "single underscore kept", in: "a_b", want: "a_b"},
		{name: "leading digit prefixed", in: "9lives", want: "_9lives"},
		{name: "leading underscore trimmed then digit rule", in: "_9lives", want: "_9lives"},
		{name: "keyword suffixed", in: "select", want: "select_"},
		{name: "type name suffixed", in: "timestamp", want: "timestamp_"},
		{name: "empty falls back", in: "  ", want: "col"},
		{name: "punctuation only falls back", in: "!!!", want: "col"},
		{name: "bracketed unit-ish name", in: "thrust [lbf]", want: "thrust_lbf"},
		{name: "trailing punctuation trimmed", in: "ego-", want: "ego"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := SanitizeColumn(tt.in); got != tt.want {
				t.Errorf("SanitizeColumn(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestSplitUnit(t *testing.T) {
	tests := []struct {
		column   string
		wantName string
		wantUnit string
	}{
		{column: "thrust [lbf]", wantName: "thrust", wantUnit: "lbf"},
		{column: "ego (N)", wantName: "ego", wantUnit: "N"},
		{column: "pressure", wantName: "pressure", wantUnit: ""},
		{column: "  thrust  [kN]  ", wantName: "thrust", wantUnit: "kN"},
		{column: "[lbf]", wantName: "[lbf]", wantUnit: ""},
		{column: "a [x] [y]", wantName: "a [x]", wantUnit: "y"},
		{column: "thrust (lbf", wantName: "thrust (lbf", wantUnit: ""},
	}
	for _, tt := range tests {
		t.Run(tt.column, func(t *testing.T) {
			name, unit := splitUnit(tt.column)
			if name != tt.wantName || unit != tt.wantUnit {
				t.Errorf("splitUnit(%q) = (%q, %q), want (%q, %q)",
					tt.column, name, unit, tt.wantName, tt.wantUnit)
			}
		})
	}
}
