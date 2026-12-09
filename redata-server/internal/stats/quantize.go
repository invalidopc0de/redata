package stats

import (
	"math"
	"slices"
)

// Detection bounds. minUniques is the evidence floor: fewer distinct
// sampled values than this and any "step" is noise fitting, so the answer
// is null. explainFraction is the significance threshold — a candidate step
// must explain (as integer multiples, within multipleTol) at least this
// fraction of the sorted-unique adjacent differences; a continuous or
// noisy channel's differences admit no such candidate and report null
// (design D8: wrong-but-null beats wrong-and-confident). multipleTol is
// the relative slack for the multiple test: stored grid values are exact
// in double, so the slack only absorbs representation error, never real
// noise — a jittered channel falls below explainFraction by design.
// maxCandidates caps the mode-bin candidate set: the step survives on
// support (it is the most common difference whenever consecutive levels
// are sampled), and scoring at most maxCandidates candidates keeps the
// detection bounded at 80k samples regardless of how many distinct
// differences the sample holds.
const (
	minUniques      = 16
	explainFraction = 0.9
	multipleTol     = 1e-9
	maxCandidates   = 64
)

// quantizationStep detects a channel's uniform quantization step (design
// D8, fork E(i)): a quantized channel's sampled values sit on an
// equally-spaced grid, so the differences between sorted unique values are
// all integer multiples of the step, with the step itself the most common
// difference whenever consecutive levels are sampled. Every distinct
// difference is a candidate; the winner explains the most differences,
// then carries the most support, then is the finest (a harmonic of the
// true step can only out-explain it when the step itself never appears —
// in that case the finest fully-explaining observed spacing is the honest
// answer, and D8's acceptance sample hits every level so the true step
// wins outright).
func quantizationStep(values []float64) *float64 {
	uniq := sortedUnique(values)
	if len(uniq) < minUniques {
		return nil
	}
	diffs := make([]float64, 0, len(uniq)-1)
	for i := 1; i < len(uniq); i++ {
		diffs = append(diffs, uniq[i]-uniq[i-1])
	}

	// Candidate steps (the mode bin): each distinct difference with its
	// support count, capped at the most-supported maxCandidates — the
	// step wins on support, and the cap bounds the scoring cost.
	type candidate struct {
		step  float64
		count int
	}
	seen := map[float64]*candidate{}
	candidates := make([]candidate, 0, len(diffs))
	for _, d := range diffs {
		if c, ok := seen[d]; ok {
			c.count++
			continue
		}
		c := candidate{step: d, count: 1}
		seen[d] = &c
		candidates = append(candidates, c)
	}
	slices.SortFunc(candidates, func(a, b candidate) int {
		return b.count - a.count
	})
	if len(candidates) > maxCandidates {
		candidates = candidates[:maxCandidates]
	}

	best := -1
	bestScore := 0.0
	for i := range candidates {
		score := explainScore(diffs, candidates[i].step)
		wins := best == -1 || score > bestScore+1e-12 ||
			(math.Abs(score-bestScore) <= 1e-12 && (candidates[i].count > candidates[best].count ||
				(candidates[i].count == candidates[best].count &&
					candidates[i].step < candidates[best].step)))
		if wins {
			best = i
			bestScore = score
		}
	}
	if bestScore < explainFraction {
		return nil
	}
	step := candidates[best].step
	return &step
}

// explainScore is the fraction of diffs that are positive integer multiples
// of step within the relative tolerance.
func explainScore(diffs []float64, step float64) float64 {
	if step <= 0 {
		return 0
	}
	var explained int
	for _, d := range diffs {
		m := math.Round(d / step)
		if m < 1 {
			continue
		}
		if math.Abs(d-m*step) <= multipleTol*m*step {
			explained++
		}
	}
	return float64(explained) / float64(len(diffs))
}

// sortedUnique filters non-finite values (a null already dropped; NaN/Inf
// would poison the sort) and returns the ascending distinct values.
func sortedUnique(values []float64) []float64 {
	out := make([]float64, 0, len(values))
	for _, v := range values {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			out = append(out, v)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}
