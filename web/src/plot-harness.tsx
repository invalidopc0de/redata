// Dev visual harness: mounts TimeseriesPlot with synthetic telemetry so the
// plot can be checked in a real browser (bands, gaps, zoom, crosshair,
// readout) without the ingest stack the e2e specs need. The dev server
// serves it at /harness.html; the production build ignores it.
/* eslint-disable react-refresh/only-export-components -- a dev entry point:
   the component and the createRoot call share this file on purpose. */
import { StrictMode, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import TimeseriesPlot, {
  type TimeseriesPlotHandle,
} from './components/TimeseriesPlot';
import type { PlotChannel, SeriesResult } from './api/timeseries';

const BASE_S = Date.parse('2026-12-01T00:00:00Z') / 1000;
const STEP_S = 0.2; // 5 Hz grid — the 1 ms storage precision's busy cousin
const N = 3000; // 10 minutes of buckets

const timestamps: number[] = [];
for (let i = 0; i < N; i++) timestamps.push(BASE_S + i * STEP_S);

/** A channel whose buckets are non-null only within [from, to] (inclusive
 * indices), values a phase-shifted sine, envelope ±spread. */
function channelData(
  phase: number,
  spread: number,
  from: number,
  to: number,
): { values: (number | null)[]; valuesMin: (number | null)[]; valuesMax: (number | null)[] } {
  const values: (number | null)[] = [];
  const valuesMin: (number | null)[] = [];
  const valuesMax: (number | null)[] = [];
  for (let i = 0; i < N; i++) {
    if (i < from || i > to) {
      values.push(null);
      valuesMin.push(null);
      valuesMax.push(null);
      continue;
    }
    const avg = 50000 + 20000 * Math.sin(i / 220 + phase) + 1500 * Math.sin(i / 7);
    const w = spread * (1 + 0.5 * Math.sin(i / 33 + phase));
    values.push(avg);
    valuesMin.push(avg - w);
    valuesMax.push(avg + w);
  }
  return { values, valuesMin, valuesMax };
}

// A: the full-span dense channel, with a 300-bucket data gap mid-run.
// rowCount 30000 → sample interval (0.02 s) UNDER the bucket step (0.2 s)
// → no dots (a dot would be a mean pretending to be a sample).
const A = channelData(0, 900, 0, N - 1);
for (let i = 1200; i <= 1500; i++) {
  A.values[i] = null;
  A.valuesMin[i] = null;
  A.valuesMax[i] = null;
}
// B: a band segment (400 buckets), the rest of the grid empty.
const B = channelData(2.1, 600, 200, 600);
// C: five honest samples — interval == bucket step → dots DO draw (the
// dot IS the sample, D5 amendment).
const C = channelData(4.2, 300, 900, 904);

const mkChannel = (
  id: string,
  name: string,
  rowCount: number,
  tsMin: string,
  tsMax: string,
): PlotChannel => ({
  id,
  name,
  unit: 'lbf',
  sourceColumn: `${name} [lbf]`,
  rowCount,
  tsMin,
  tsMax,
  runId: 'run-h1',
  runName: 'Harness Fire #1',
});

const CHANNELS: PlotChannel[] = [
  mkChannel('ch-a', 'thrust', 30000, '2026-12-01T00:00:00Z', '2026-12-01T00:09:59.8Z'),
  mkChannel('ch-b', 'thrust aux', 20000, '2026-12-01T00:00:40Z', '2026-12-01T00:01:59.8Z'),
  mkChannel('ch-c', 'pulse', 5, '2026-12-01T00:02:59.8Z', '2026-12-01T00:03:00.6Z'),
];

const SERIES: SeriesResult[] = [
  {
    channel: { id: 'ch-a', name: 'thrust', unit: 'lbf' },
    timestamps,
    ...A,
  },
  {
    channel: { id: 'ch-b', name: 'thrust aux', unit: 'lbf' },
    timestamps,
    ...B,
  },
  {
    channel: { id: 'ch-c', name: 'pulse', unit: 'lbf' },
    timestamps,
    ...C,
  },
];

function Harness() {
  const plotRef = useRef<TimeseriesPlotHandle>(null);
  const [info, setInfo] = useState('—');

  return (
    <div className="min-h-screen bg-background p-6 text-foreground">
      <h1 className="mb-1 text-sm font-semibold">
        TimeseriesPlot — dev harness
      </h1>
      <p className="mb-3 text-xs text-muted-foreground">
        hover for the readout · wheel = pan · middle-drag = pan · ctrl+wheel =
        zoom · drag = zoom rect · buttons drive the handle
      </p>
      <div className="mb-3 flex gap-2 text-xs">
        <button
          className="rounded border border-border px-2 py-1"
          onClick={() => plotRef.current?.resetZoom()}
        >
          Reset zoom
        </button>
        <button
          className="rounded border border-border px-2 py-1"
          onClick={() => {
            const zoom = plotRef.current?.getZoomedXRange() ?? null;
            const visible = plotRef.current?.getVisibleXRange() ?? null;
            const width = plotRef.current?.getPlotWidth() ?? null;
            setInfo(
              `zoomed=${JSON.stringify(zoom)} visible=${JSON.stringify(visible)} width=${width}`,
            );
          }}
        >
          Zoom state
        </button>
      </div>
      <div className="relative h-[560px] w-[1100px] border border-border">
        <TimeseriesPlot ref={plotRef} channels={CHANNELS} series={SERIES} />
      </div>
      <pre className="mt-2 font-mono text-[0.6875rem] text-muted-foreground">
        {info}
      </pre>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
