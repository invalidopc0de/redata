#!/usr/bin/env python3
"""Rocket-telemetry demo loader for reData.

Loads a realistic 10-minute suborbital test flight into a fresh stack:
ONE run (the flight) carrying SIX concurrent telemetry streams — the
stream-hierarchy shape — at sample rates spanning 1 Hz to 5000 Hz:

    stream         rate     channels  rows (10 min)   subsystem
    nav.gps        1 Hz     8           600          GPS/nav receiver
    prop.thrmcl   10 Hz    16         6,000          propulsion thermocouples
    veh.state     10 Hz     4         6,000          flight-computer state word
    struct.strain 100 Hz    8        60,000          strain-gauge bridge
    imu.core    1000 Hz    12       600,000          IMU A/B (redundant)
    eng.vib     5000 Hz     4     3,000,000          engine vibration/acoustic
    ---------------------------------------------------------------
    total                    52    3,672,600 rows on the run's one table

The flight is a small sounding-rocket profile: pad hold, ignition at
T+45 s, liftoff T+50 s, MECO T+125 s, apogee ~44 km at ~T+3 min,
ballistic descent with a drogue shock near 12 km, impact ~T+9.4 min,
quiet recovery tail. Every channel derives from ONE shared flight
profile (thrust, altitude, velocity, specific force, dynamic pressure),
so the streams agree event-for-event — ignition shakes the strain
bridges, heats the thermocouples, spikes the IMU, and lights up the
vibration channels at the same instants, exactly as a real TM downlink
would.

The veh.state stream carries the demo's non-float channel types: the
flight computer's state word — a state-machine mode code (an enum: the
code→label map rides the CHANNEL's metadata — the ingest contract's
file-level declaration, distributed by column at discovery — since
reData stays config-agnostic), two digital states as booleans (main
valve, gimbal limit switch), and the recorder clock as epoch
nanoseconds (int64, past 2^53 — the float64 wire's documented ceiling).
The run records a config_hash property too: the catalog holds no
vehicle config (REQ-arch.config-agnostic), only a hash of the database
the flight flew with.

Data path: the recorded-file path a ground recorder hands over — per
stream, Parquet chunks of <= 300k rows (what Trino's 1 GiB heap takes
comfortably), each carrying the reserved `stream_id`/`msg_id` string
columns (the dedup pair) and a microsecond-precision UTC `timestamp`
column, uploaded through the `redata` client's `upload_file`. The run's
Iceberg table widens additively as each stream's chunks arrive, and
every row carries its stream's own monotonically increasing message
counter (zero-padded, as transmitters do).

Device timing: no two devices share a crystal. The GPS/nav receiver and
the flight computer's state word are PPS-disciplined to GPS time — the
campaign reference — while the other four free-run on their own
crystals: a constant offset plus a skew in ppm (DEVICE_TIMING).
Cross-stream events therefore land up to ~240 ms apart in recorded
time, and the gap grows across the flight with the skew. That is what
real multi-device TM looks like — and what the sub-second plot
resolution is for: zoom into ignition on two streams and watch the
transient stagger.

Usage:
    clients/python/.venv/bin/python scripts/rocket_telemetry_demo.py \
        [base_url]                      # default http://localhost:8080
        [--variant V]                   # nominal (default), dropout,
                                        #   outliers, buffered — see below
        [--run-name NAME]               # default pf07-<variant>
        [--job-timeout SECONDS]         # default 900
        [--keep-files]                  # keep the Parquet chunks

The server sits behind the login wall: export REDATA_TOKEN with an
issued API token (or the dev stack's REDATA_BOOTSTRAP_TOKEN value) —
the client attaches it to every request.

The run is KEPT on success (it is the demo); failures keep everything
for diagnosis. Rerun after a stack wipe, or pass --run-name for more.

Failure variants — the same flight profile, each into its own run with
one simulated downlink fault, so the Explore plot shows what the
envelope and the null contract are for:

    dropout    every stream goes silent T+300..T+332 (a downlink blackout
               during quiet descent): the window's buckets come back null
               in values/valuesMin/valuesMax, so band AND line break —
               dropouts read as gaps, not zeros.
    outliers   four single-sample sensor glitches (a stuck-ADC ~50 g spike
               on IMU A, a thermocouple blip below ambient, a strain
               spike, a 25 g bolt-tone hit on the vibration rig): each
               becomes one tall thin envelope bucket while the bucket
               average barely moves — what min/max carries that avg
               hides.
    buffered   arrival-time timestamp jitter (±max(1 µs, 0.4 sample
               intervals)) plus the eng.vib chunks uploaded in reverse
               segment order — a recorder buffer flushed out of order.
               Samples sit off the nominal grid; ingest and the
               (stream_id, msg_id) dedup must not care about arrival
               order.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import shutil
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

# The redata client lives in the repo, not (necessarily) installed.
_REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_REPO / "clients" / "python" / "src"))

from redata import Client, IngestJobStatus  # noqa: E402

# --------------------------------------------------------------------------
# Campaign identity
# --------------------------------------------------------------------------
SYSTEM_NAME = "pathfinder"

# The state word's state machine: the codes gen_state assigns to
# veh.state.mode. reData is config-agnostic (REQ-arch) — the code→label
# map is not catalog metadata; it rides the channel's metadata, declared
# by the source at ingest (CHANNEL_METADATA below).
MODE_LABELS = {
    0: "PAD_HOLD",
    1: "IGNITION",
    2: "BOOST",
    3: "COAST",
    4: "APOGEE",
    5: "DESCENT",
    6: "DROGUE",
    7: "LANDED",
}

# The per-channel metadata the ingest contract carries: the state word's
# enum map rides the mode CHANNEL (the round-2 follow-up moved it off the
# run's properties — the encoding belongs to the source system, and the
# source system belongs to the channel). Keys are Parquet source columns,
# values the channels' metadata objects; they ride the files as
# file-level key-value metadata (the Parquet format carries no per-column
# schema metadata) and discovery distributes them by column.
CHANNEL_METADATA = {
    "veh.state": {
        "mode": {
            "enum_map": {str(code): label for code, label in MODE_LABELS.items()}
        },
    },
}

# The vehicle config database the flight flew with. reData never stores
# it (REQ-arch.config-agnostic); the run records a hash of it for
# traceability — which config a run flew with, without holding the
# config. The windows mirror the state word's behavior below.
CONFIG_DB = {
    "vehicle": "PF07",
    "motor": "HRP-7 solid (RP-1/LOX)",
    "burn_time_s": 75.0,
    "tvc_authority_deg": 8.0,
    "gimbal_slew_windows_s": [[50.0, 58.0], [62.0, 72.0]],
    "valve_window_s": [45.0, 125.0],
    "telemetry": {"frame_ms": 20, "interleave": "tdm"},
}
CONFIG_HASH = hashlib.sha256(
    json.dumps(CONFIG_DB, sort_keys=True).encode("utf-8")).hexdigest()

RUN_PROPERTIES = {
    "vehicle": "Pathfinder SLV (sounding rocket)",
    "test-id": "PF07",
    "site": "White Sands Range",
    "propellant": "LOX / RP-1",
    "operator": "reData demo",
    # Hash of the config database the flight flew with (the config
    # itself lives outside reData). Genuinely run-level values stay
    # run properties; the enum map moved to the channel's metadata
    # (CHANNEL_METADATA).
    "config_hash": CONFIG_HASH,
}

# Inter-device timing: no two devices share a crystal. The GPS/nav
# receiver and the flight computer's state word are PPS-disciplined to
# GPS time — the campaign reference — so they get (0, 0); the other
# four free-run on their own crystals: a constant offset (s) plus a
# skew (ppm) relative to the reference. Over the 600 s flight the skew
# adds up to ~11 ms; the worst cross-device misalignment stays under
# ~250 ms — well inside the ±2 s timing-bound checks below, and exactly
# the scale the sub-second plot resolution exposes (zoom into ignition
# on two streams: the transient staggers).
DEVICE_TIMING = {
    # label: (offset seconds, skew ppm)
    "nav.gps":       (0.0,    0.0),   # PPS-disciplined reference
    "veh.state":     (0.0,    0.0),   # PPS-disciplined (flight computer)
    "prop.thrmcl":   (0.042, -6.0),   # thermocouple scanner
    "struct.strain": (-0.115, 11.0),  # strain-bridge recorder
    "imu.core":      (0.008, -2.5),   # IMU A/B unit
    "eng.vib":       (-0.230, 18.0),  # vibration/acoustic recorder
}

# Failure variants (--variant): one simulated downlink fault each, on top
# of the same flight profile. See the module docstring for the demo story.
T_BLACKOUT = (300.0, 332.0)   # dropout: wall-clock window (rel. to start), closed
OUTLIERS = {                  # outliers: channel spec -> (t seconds, value)
    "imu.core": {"accel_x_a [m/s2]": (150.0, 490.0)},       # stuck ADC, ~50 g
    "prop.thrmcl": {"nozzle_ext [degC]": (140.0, -60.0)},   # TC blip
    "struct.strain": {"skin_2 [ue]": (160.0, 8000.0)},      # strain spike
    "eng.vib": {"turbine_lat [g]": (170.0, 25.0)},          # bolt-tone hit
}
RUN_NAMES = {"nominal": "pf07-flight", "dropout": "pf07-dropout",
             "outliers": "pf07-outliers", "buffered": "pf07-buffered"}
VARIANT_BLURB = {
    "dropout": "downlink blackout T+300..T+332 — gaps, not zeros",
    "outliers": "four single-sample sensor glitches — envelope spikes",
    "buffered": "arrival-time jitter + reversed eng.vib chunk order",
}

# Raw series query WITH the envelope fields: the Python client's Series
# deliberately exposes only averages, so the variant checks prove the
# min/max contract through this query instead.
ENVELOPE_QUERY = """
query SeriesEnvelope($input: SeriesInput!) {
  series(input: $input) {
    timestamps
    values
    valuesMin
    valuesMax
  }
}
"""

# --------------------------------------------------------------------------
# Flight profile — one shared physics model every stream derives from
# --------------------------------------------------------------------------
G = 9.80665
DURATION = 600.0          # seconds of telemetry
GRID_HZ = 10              # physics grid; streams interpolate from it
T_IGN, T_LIFTOFF, T_MECO = 45.0, 50.0, 125.0
BURN_SF = 19.81           # specific force at full thrust (~2 g)
VT_ASCENT, VT_DESCENT = 1500.0, 120.0
DROGUE_ALT = 12_000.0     # m — drogue shock at this altitude
SEGMENT_ROWS = 300_000    # <= this per Parquet chunk (Trino heap)
RHO0 = 1.225


def _smoothstep(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


def _thrust(t: np.ndarray) -> np.ndarray:
    up = _smoothstep((t - T_IGN) / 5.0)
    down = 1.0 - _smoothstep((t - (T_MECO - 5.0)) / 5.0)
    ripple = 1.0 + 0.008 * np.sin(2.0 * np.pi * 2.7 * t)
    return np.clip(up * down, 0.0, 1.0) * ripple


class Flight:
    """The shared profile, simulated once on a 10 Hz grid.

    `start_epoch` is the campaign's wall start (epoch seconds); the
    state word's recorder-clock channel derives from it."""

    def __init__(self, start_epoch: float = 0.0) -> None:
        self.start_epoch = start_epoch
        n = int(DURATION * GRID_HZ) + 1
        self.t = np.arange(n) / GRID_HZ
        self.th = np.where((self.t >= T_IGN) & (self.t <= T_MECO),
                           _thrust(self.t), 0.0)
        self.v = np.zeros(n)
        self.h = np.zeros(n)
        self.sf = np.full(n, G)          # specific force (accelerometer)
        self.landed = np.zeros(n, dtype=bool)
        self._simulate()
        # Event times for the generators' transients.
        post = np.nonzero((self.t > T_MECO) & (self.v <= 0.0))[0]
        self.t_apo = float(self.t[post[0]]) if len(post) else DURATION
        below = np.nonzero(self.landed
                           | ((self.h <= DROGUE_ALT) & (self.t > self.t_apo)))[0]
        self.t_drogue = float(self.t[below[0]]) if len(below) else DURATION
        self.t_impact = (float(self.t[np.nonzero(self.landed)[0][0]])
                         if self.landed.any() else DURATION)
        # Drogue-deployment shock rides on the descent specific force.
        shock = 2.0 * G * np.exp(-(self.t - self.t_drogue) / 1.2)
        self.sf += np.where((self.t > self.t_drogue) & ~self.landed, shock, 0.0)
        self.q = self._dynamic_pressure()
        self.q_norm = self.q / max(self.q.max(), 1e-9)
        self.dr = self._downrange()

    def _simulate(self) -> None:
        v = h = 0.0
        for i, ti in enumerate(self.t):
            th = float(self.th[i])
            if i > 0:
                if ti < T_LIFTOFF:
                    a = 0.0
                    self.sf[i] = G
                elif ti <= T_MECO:
                    a = BURN_SF * th - G
                    self.sf[i] = BURN_SF * th
                elif v > 0.0:  # coasting up: gravity + mild drag
                    a = -G - (G / VT_ASCENT**2) * v * v
                    self.sf[i] = (G / VT_ASCENT**2) * v * v
                else:          # descending: gravity + drag to terminal
                    a = -G - (G / VT_DESCENT**2) * abs(v) * v
                    self.sf[i] = min(G, (G / VT_DESCENT**2) * v * v)
                v += a / GRID_HZ
                h += v / GRID_HZ
                if h <= 0.0 and ti > T_MECO:
                    self.landed[i:] = True
                    self.v[i:] = 0.0
                    self.h[i:] = 0.0
                    self.sf[i:] = G
                    return
                self.v[i], self.h[i] = v, h

    def _dynamic_pressure(self) -> np.ndarray:
        rho = RHO0 * np.exp(-self.h / 8500.0)
        return 0.5 * rho * self.v**2

    def _downrange(self) -> np.ndarray:
        v_h = 0.55 * np.maximum(self.v, 0.0) * _smoothstep((self.t - 52.0) / 25.0)
        decay = np.where(self.t > self.t_apo,
                         np.exp(-(self.t - self.t_apo) / 300.0), 1.0)
        v_h *= decay
        return np.concatenate([[0.0], np.cumsum((v_h[1:] + v_h[:-1]) / 2.0) / GRID_HZ])

    def at(self, t: np.ndarray, values: np.ndarray) -> np.ndarray:
        """Interpolate a grid profile onto an arbitrary sample grid."""
        return np.interp(t, self.t, values)


# --------------------------------------------------------------------------
# Stream generators — each returns {channel spec: array} over its sample
# grid. Channel specs carry the "name [unit]" convention the server splits.
# --------------------------------------------------------------------------
LAT0, LON0 = 32.40, -106.60


def gen_gps(f: Flight, t: np.ndarray, rng: np.random.Generator) -> dict:
    h = f.at(t, f.h)
    dr = f.at(t, f.dr)
    v = f.at(t, f.v)
    v_h = 0.55 * np.maximum(v, 0.0) * _smoothstep((t - 52.0) / 25.0)
    v_h *= np.where(t > f.t_apo, np.exp(-(t - f.t_apo) / 300.0), 1.0)
    # Satellite count: a real receiver holds a level and gains/loses
    # satellites over tens of seconds. A fresh uniform draw per sample
    # makes the trace read as white noise — levels jumping every second.
    # Piecewise-constant walk instead: hold each level for 10-60 samples
    # (the GPS grid is 1 Hz), then step -1/0/+1, clamped to 6..12.
    sats = np.empty(t.size, dtype=np.int64)
    level, hold = 8, 0
    for i in range(t.size):
        if hold == 0:
            level = int(np.clip(level + rng.integers(-1, 2), 6, 12))
            hold = int(rng.integers(10, 61))
        sats[i] = level
        hold -= 1
    return {
        "lat [deg]": LAT0 + np.degrees(0.06 * dr / 111_320.0),
        "lon [deg]": LON0 + np.degrees(dr / (111_320.0 * math.cos(math.radians(LAT0)))),
        "alt [m]": h,
        "vel_north [m/s]": 0.06 * v_h,
        "vel_east [m/s]": v_h,
        "vel_up [m/s]": v,
        "sats": sats.astype(np.int64),
        "hdop": 1.0 + 0.25 * rng.standard_normal(t.size),
    }


# Thermocouple channels: (base, burn target, ascent lag tau) in degC/s.
THRMCL = {
    "chamber_wall": (21.0, 640.0, 4.0),
    "nozzle_throat": (21.0, 1350.0, 6.0),
    "nozzle_ext": (21.0, 890.0, 10.0),
    "turbine_in": (21.0, 720.0, 8.0),
    "turbine_ex": (21.0, 540.0, 9.0),
    "gas_gen": (21.0, 1080.0, 7.0),
    "lox_tank": (-175.0, -166.0, 150.0),
    "fuel_tank": (-38.0, -26.0, 150.0),
    "dome_fwd": (21.0, 420.0, 15.0),
    "dome_aft": (21.0, 380.0, 15.0),
    "skin_fwd": (21.0, 85.0, 25.0),
    "skin_mid": (21.0, 65.0, 30.0),
    "skin_aft": (21.0, 110.0, 20.0),
    "fin_root": (21.0, 95.0, 22.0),
    "payload_bay": (21.0, 38.0, 40.0),
    "ambient": (21.0, 21.0, 60.0),
}


def gen_thrmcl(f: Flight, t: np.ndarray, rng: np.random.Generator) -> dict:
    dt = 1.0 / GRID_HZ
    th = f.at(t, f.th)
    out: dict[str, np.ndarray] = {}
    for name, (base, burn, tau) in THRMCL.items():
        vals = np.empty(t.size)
        temp = base
        cool_tau = 4.0 * tau
        for i in range(t.size):
            hot = th[i] > 0.05
            target = burn if hot else base
            temp += (target - temp) * min(1.0, dt / (tau if hot else cool_tau))
            vals[i] = temp
        sigma = 0.3 if "tank" in name else (0.2 if name == "ambient" else 1.2)
        out[f"{name} [degC]"] = vals + rng.standard_normal(t.size) * sigma
    return out


def gen_state(f: Flight, t: np.ndarray, rng: np.random.Generator) -> dict:
    """The flight computer's state word (veh.state): the enum mode code,
    two digital states, and the recorder clock — the demo's non-float
    channel types (MODE_LABELS carries the enum's code→label map)."""
    landed = f.at(t, f.landed.astype(np.float64)) > 0.5
    # The state machine, stepwise: each transition overwrites the
    # earlier states (the codes match MODE_LABELS).
    mode = np.zeros(t.size, dtype=np.int64)                  # PAD_HOLD
    mode[t >= T_IGN] = 1                                     # IGNITION
    mode[t >= T_LIFTOFF] = 2                                 # BOOST
    mode[t >= T_MECO] = 3                                    # COAST
    mode[(t >= f.t_apo) & (t < f.t_apo + 10.0)] = 4          # APOGEE
    mode[(t >= f.t_apo + 10.0) & (t < f.t_drogue)] = 5       # DESCENT
    mode[(t >= f.t_drogue) & ~landed] = 6                    # DROGUE
    mode[landed] = 7                                         # LANDED
    return {
        "mode": mode,
        # Main valve: open through the burn window (CONFIG_DB).
        "valve_open": (t >= T_IGN) & (t < T_MECO),
        # Gimbal limit switch: the pitch program's two slew windows —
        # the kick off the pad and the mid-course ease.
        "limit_switch": ((t >= 50.0) & (t <= 58.0))
        | ((t >= 62.0) & (t <= 72.0)),
        # Recorder clock: epoch nanoseconds as int64 — past 2^53 (~104
        # days of ns), the float64 wire's documented ceiling. The state
        # word shares the GPS/PPS reference, so this is device wall time.
        "clock_ns": np.round((f.start_epoch + t) * 1_000_000_000.0
                             ).astype(np.int64),
    }


# Strain channels: (thrust coeff, bending coeff, 43 Hz, 118 Hz, MECO shock,
# drogue shock), microstrain.
STRAIN = {
    "thrust_struct": (-2200.0, 0.0, 140.0, 70.0, -1800.0, 0.0),
    "mount_fwd": (-1200.0, 0.0, 110.0, 60.0, -2400.0, 0.0),
    "mount_aft": (-1500.0, 0.0, 130.0, 75.0, -2600.0, 0.0),
    "skin_1": (-300.0, 900.0, 160.0, 90.0, -400.0, 0.0),
    "skin_2": (-300.0, -700.0, 150.0, 85.0, -350.0, 0.0),
    "skin_3": (-300.0, 800.0, 155.0, 88.0, -380.0, 0.0),
    "fin_root": (-250.0, 1600.0, 200.0, 120.0, -300.0, 900.0),
    "payload_rail": (-150.0, 350.0, 90.0, 40.0, -200.0, 500.0),
}


def gen_strain(f: Flight, t: np.ndarray, rng: np.random.Generator) -> dict:
    th = f.at(t, f.th)
    q = f.at(t, f.q_norm)
    landed = f.at(t, f.landed.astype(np.float64)) > 0.5
    out: dict[str, np.ndarray] = {}
    for c, (name, (kc, kb, k43, k118, k_meco, k_drogue)) in enumerate(STRAIN.items()):
        phase = c * 0.7
        vals = (
            kc * th
            + kb * q
            + k43 * th * np.sin(2.0 * np.pi * 43.0 * t + phase)
            + k118 * th * np.sin(2.0 * np.pi * 118.0 * t + 2.0 * phase)
            + k_meco * np.exp(-np.clip(t - T_MECO, 0.0, None) / 0.35) * (t > T_MECO)
            + k_drogue * np.exp(-np.clip(t - f.t_drogue, 0.0, None) / 0.5)
            * (t > f.t_drogue)
            + rng.standard_normal(t.size) * 18.0
        )
        vals[landed] = rng.standard_normal(int(landed.sum())) * 18.0
        out[f"{name} [ue]"] = vals
    return out


def gen_imu(f: Flight, t: np.ndarray, rng: np.random.Generator) -> dict:
    sf = f.at(t, f.sf)
    th = f.at(t, f.th)
    # Pitch program: kick at liftoff, hold through the turn, ease at MECO.
    pitch = (
        1.8 * _smoothstep((t - 50.0) / 8.0) * (1.0 - _smoothstep((t - 62.0) / 10.0))
        + 0.9 * _smoothstep((t - 62.0) / 10.0) * (1.0 - _smoothstep((t - 115.0) / 10.0))
        + 0.15 * _smoothstep((t - f.t_apo) / 20.0)
    )
    roll = 0.35 * th + 0.05
    out: dict[str, np.ndarray] = {}
    for unit, scale, bias in (("a", 1.0, 0.01), ("b", 1.002, 0.015)):
        w = lambda n: rng.standard_normal(n)  # noqa: E731
        out[f"accel_x_{unit} [m/s2]"] = (
            0.12 * G * th * w(t.size)
            + 0.3 * th * np.sin(2.0 * np.pi * 0.05 * t)
            + w(t.size) * 0.02
        )
        out[f"accel_y_{unit} [m/s2]"] = 0.10 * G * th * w(t.size) + w(t.size) * 0.02
        out[f"accel_z_{unit} [m/s2]"] = (
            sf * scale + bias
            + 0.20 * G * th * w(t.size)
            + 0.06 * G * th * np.sin(2.0 * np.pi * 210.0 * t)
            + w(t.size) * 0.02
        )
        out[f"gyro_x_{unit} [deg/s]"] = pitch + w(t.size) * 0.012
        out[f"gyro_y_{unit} [deg/s]"] = roll + w(t.size) * 0.012
        out[f"gyro_z_{unit} [deg/s]"] = (
            0.06 * th * np.sin(2.0 * np.pi * 0.03 * t) + w(t.size) * 0.012)
    return out


def gen_vib(f: Flight, t: np.ndarray, rng: np.random.Generator) -> dict:
    th = f.at(t, f.th)
    landed = f.at(t, f.landed.astype(np.float64)) > 0.5
    w = rng.standard_normal(t.size)
    sine = lambda hz, ph=0.0: np.sin(2.0 * np.pi * hz * t + ph)  # noqa: E731
    out = {
        "turbine_axial [g]": (
            0.30 * th * sine(118.0) + 0.10 * th * sine(236.0)
            + 0.05 * th * sine(354.0) + 0.22 * th * w + 0.07 * th * sine(590.0)
        ),
        "turbine_lat [g]": (
            0.18 * th * sine(94.0) + 0.06 * th * sine(188.0) + 0.15 * th * w),
        "nozzle [g]": 0.35 * th * w + 0.12 * th * sine(43.0) + 0.15 * th * sine(7.5),
        "acoustic [Pa]": (
            900.0 * th * w + 180.0 * th * sine(197.0)
            + 25.0 * (t < T_IGN) * rng.standard_normal(t.size)
        ),
    }
    quiet = 0.002 * rng.standard_normal(t.size)
    for name in out:
        arr = out[name]
        arr[landed] = quiet[landed]
        out[name] = arr
    return out


# (label, rate Hz, channels expected, generator, msg_id offset, rng seed)
STREAMS = [
    ("nav.gps", 1, 8, gen_gps, 1042, 101),
    ("prop.thrmcl", 10, 16, gen_thrmcl, 77, 202),
    ("veh.state", 10, 4, gen_state, 4242, 606),
    ("struct.strain", 100, 8, gen_strain, 3311, 303),
    ("imu.core", 1000, 12, gen_imu, 5150, 404),
    ("eng.vib", 5000, 4, gen_vib, 90210, 505),
]


# --------------------------------------------------------------------------
# Chunk writing
# --------------------------------------------------------------------------
def write_chunks(stream_label: str, rate: int, msg_offset: int,
                 channels: dict, n: int, start_epoch: float,
                 out_dir: Path, ts_us: np.ndarray | None = None,
                 msg_idx: np.ndarray | None = None,
                 column_metadata: dict | None = None) -> list[Path]:
    """Slice one stream's channels into <= SEGMENT_ROWS-row Parquet chunks
    with the reserved stream_id/msg_id columns, client-convention types.

    ts_us is the device-timed wall grid in epoch microseconds the caller
    derives (offset+skew per DEVICE_TIMING, then any variant fault on
    top); msg_idx overrides the message counters — dropout keeps the
    ORIGINAL ones (the transmitter kept counting through the blackout).
    The defaults (the uniform arange(n)/rate grid) remain for standalone
    use.

    column_metadata declares the stream's per-channel metadata (source
    column → metadata object): it rides every chunk as file-level
    key-value metadata under the ingest contract's key, and discovery
    distributes it to the channels by column.
    """
    slug = stream_label.replace(".", "_")
    paths: list[Path] = []
    if ts_us is None:
        ts_us = np.round(
            (start_epoch + np.arange(n) / rate) * 1_000_000.0
        ).astype(np.int64)
    if msg_idx is None:
        msg_idx = np.arange(n)
    names = list(channels)
    for seg, lo in enumerate(range(0, n, SEGMENT_ROWS)):
        hi = min(lo + SEGMENT_ROWS, n)
        arrays = {"timestamp": pa.array(ts_us[lo:hi], type=pa.timestamp("us"))}
        for name in names:
            arr = channels[name][lo:hi]
            arrays[name] = (pa.array(arr.astype(np.int64))
                            if arr.dtype == np.int64 else pa.array(arr))
        arrays["msg_id"] = pa.array(
            [f"{msg_offset + i:08d}" for i in msg_idx[lo:hi]], type=pa.string())
        arrays["stream_id"] = pa.array([stream_label] * (hi - lo), type=pa.string())
        schema = pa.schema([(k, v.type) for k, v in arrays.items()])
        if column_metadata:
            # The ingest contract's declaration: file-level key-value
            # metadata mapping source columns to metadata objects —
            # pyarrow's schema metadata lands in the Parquet file's
            # key-value metadata, which discovery reads and distributes
            # by column.
            schema = schema.with_metadata({
                b"redata.channel_metadata":
                    json.dumps(column_metadata).encode("utf-8"),
            })
        table = pa.Table.from_arrays(list(arrays.values()), schema=schema)
        path = out_dir / f"pf07_{slug}_seg{seg:03d}.parquet"
        pq.write_table(table, path, compression="snappy")
        paths.append(path)
    return paths


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------
def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("base_url", nargs="?", default="http://localhost:8080")
    p.add_argument("--variant", choices=tuple(RUN_NAMES), default="nominal",
                   help="failure-mode flight (see the module docstring)")
    p.add_argument("--run-name", default=None,
                   help="default: pf07-<variant>")
    p.add_argument("--job-timeout", type=float, default=900.0)
    p.add_argument("--keep-files", action="store_true")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    variant = args.variant
    run_name = args.run_name or RUN_NAMES[variant]
    failures: list[str] = []

    def check(ok: bool, label: str, detail: str = "") -> bool:
        print(f"      [{'ok ' if ok else 'FAIL'}] {label}"
              + (f" — {detail}" if detail else ""))
        if not ok:
            failures.append(label)
        return ok

    print("pathfinder PF07 — rocket telemetry demo loader")
    print(f"  server:  {args.base_url}")
    if variant != "nominal":
        print(f"  variant: {variant} — {VARIANT_BLURB[variant]}")
    print("  device clocks vs the GPS/PPS reference:")
    for label, _rate, _wc, _gen, _off, _seed in STREAMS:
        off_s, skew_ppm = DEVICE_TIMING[label]
        ref = "   (reference)" if (off_s, skew_ppm) == (0.0, 0.0) else ""
        print(f"    {label:<14} {off_s * 1000.0:+7.1f} ms  "
              f"{skew_ppm:+5.1f} ppm{ref}")
    print("  profile: pad hold → ignition T+45 → liftoff T+50 → MECO T+125")
    start = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(seconds=DURATION)
    start_epoch = start.timestamp()
    flight = Flight(start_epoch)
    print(f"           → apogee {flight.h.max()/1000:.1f} km at T+{flight.t_apo:.0f}s,"
          f" drogue T+{flight.t_drogue:.0f}s, impact T+{flight.t_impact:.0f}s")

    tmp = Path(tempfile.mkdtemp(prefix="pf07-"))
    handles: list = []
    total_rows = 0
    gen_total = 0.0
    try:
        # -- generate every stream's chunks --------------------------------
        expected_rows: dict[str, int] = {}
        for label, rate, want_channels, gen, msg_offset, seed in STREAMS:
            n = int(DURATION * rate)
            t = np.arange(n) / rate
            rng = np.random.default_rng(seed)
            tg = time.monotonic()
            channels = gen(flight, t, rng)
            check(len(channels) == want_channels,
                  f"{label}: {want_channels} channels", f"got {len(channels)}")
            # -- device clock: this device's offset+skew vs the GPS reference.
            #    Values stay on the shared physics grid (events happen
            #    simultaneously); only each device's RECORDED times differ —
            #    exactly how real multi-device TM looks.
            off_s, skew_ppm = DEVICE_TIMING[label]
            rel = off_s + t * (1.0 + skew_ppm * 1e-6)  # wall seconds, rel. start
            wall = start_epoch + rel
            # -- variant fault injection (the module docstring tells the story)
            ts_us = msg_idx = None
            if variant == "dropout":
                # The blackout is a ground-station event: it hits every
                # device over the same WALL-clock window; each device's
                # recorded gap shifts by its own offset/skew.
                keep = (rel < T_BLACKOUT[0]) | (rel > T_BLACKOUT[1])
                channels = {k: v[keep] for k, v in channels.items()}
                ts_us = np.round(wall[keep] * 1_000_000.0).astype(np.int64)
                # Original counters: the transmitter kept counting through
                # the blackout, so msg_ids gap exactly where data is missing.
                msg_idx = np.nonzero(keep)[0]
            elif variant == "outliers":
                for spec, (t_spike, value) in OUTLIERS.get(label, {}).items():
                    channels[spec][int(round(t_spike * rate))] = value
            elif variant == "buffered":
                # Arrival-time stamps on top of the device clock:
                # ±max(1 µs, 0.4 intervals). The 1 µs floor keeps the jitter
                # visible in the µs-precision column; at >=1 kHz it
                # legitimately reorders samples, as real arrival-time stamps
                # do.
                span = max(1.0, 400_000.0 / rate)
                ts_us = np.round(wall * 1_000_000.0
                                 + rng.uniform(-span, span, t.size)).astype(np.int64)
            if ts_us is None:
                ts_us = np.round(wall * 1_000_000.0).astype(np.int64)
            n_out = len(next(iter(channels.values())))
            expected_rows[label] = n_out
            paths = write_chunks(label, rate, msg_offset, channels, n_out,
                                 start_epoch, tmp, ts_us=ts_us,
                                 msg_idx=msg_idx,
                                 column_metadata=CHANNEL_METADATA.get(label))
            elapsed = time.monotonic() - tg
            gen_total += elapsed
            total_rows += n_out
            dropped = n - n_out
            print(f"  {label:<14} {rate:>5} Hz  {n_out:>9,} rows"
                  + (f"  (-{dropped:,} blackout)" if dropped else "")
                  + f"  {len(channels):>2} ch  {len(paths):>2} chunks  "
                  f"generated in {elapsed:.1f}s")

        with Client(args.base_url) as client:
            # System (reuse if present) and the run.
            systems = client._gql("query { systems { id name } }", {})["systems"]
            system_id = next((s["id"] for s in systems
                              if s["name"] == SYSTEM_NAME), None)
            if system_id is None:
                system_id = client._gql(
                    "mutation($i: NewSystem!) { createSystem(input: $i) { id } }",
                    {"i": {"name": SYSTEM_NAME}})["createSystem"]["id"]
            try:
                run = client.create_run(run_name, system_id=system_id)
            except Exception as exc:  # noqa: BLE001 — surface a clear hint
                sys.exit(f"createRun failed ({exc}) — a run named "
                         f"'{run_name}' may already exist; pass --run-name")
            for name, value in RUN_PROPERTIES.items():
                client._gql(
                    "mutation($i: NewRunProperty!) { setRunProperty(input: $i) { id } }",
                    {"i": {"runId": run.id, "name": name, "value": value}})
            if variant != "nominal":
                client._gql(
                    "mutation($i: NewRunProperty!) { setRunProperty(input: $i) { id } }",
                    {"i": {"runId": run.id, "name": "demo-variant",
                           "value": variant}})
            print(f"\n  run '{run.name}' ({run.id}) on system '{SYSTEM_NAME}'")

            # -- upload + wait (the server serializes jobs per run) --------
            n_chunks = len(list(tmp.glob("pf07_*.parquet")))
            print(f"[upload] pushing {n_chunks} chunks ...", end="", flush=True)
            t_up = time.monotonic()
            for label, *_ in STREAMS:
                slug = label.replace(".", "_")
                paths = sorted(tmp.glob(f"pf07_{slug}_seg*.parquet"))
                if variant == "buffered" and label == "eng.vib":
                    # Buffered replay: the vibration recorder's buffer
                    # flushed out of order — later segments arrive first.
                    paths = paths[::-1]
                for path in paths:
                    handles.append(client.upload_file(run, path))
            upload_s = time.monotonic() - t_up
            print(f" {len(handles)} chunks in {upload_s:.1f}s")

            print(f"[wait]   waiting for {len(handles)} ingest jobs "
                  f"(timeout {args.job_timeout:.0f}s) ...", flush=True)
            t_wait = time.monotonic()
            settled = [h.wait(timeout=args.job_timeout) for h in handles]
            wait_s = time.monotonic() - t_wait
            print(f" settled in {wait_s:.1f}s")

            # -- verify ----------------------------------------------------
            print("[verify]")
            bad = [j.id for j in settled if j.status is not IngestJobStatus.COMPLETE]
            check(not bad, "all jobs COMPLETE", f"{len(bad)} non-complete")
            bad_dedup = [j.id for j in settled if j.deduplicated_rows != 0]
            check(not bad_dedup, "every job deduplicated 0 rows (all unique)",
                  f"{len(bad_dedup)} non-zero")

            streams = {s.label: s for s in run.streams()}
            check(set(streams) == {s[0] for s in STREAMS},
                  f"run carries the {len(STREAMS)} streams",
                  f"got {sorted(streams)}")
            for label, _rate, want_ch, _gen, _off, _seed in STREAMS:
                got = streams.get(label)
                check(got is not None and got.channel_count == want_ch,
                      f"{label}: {want_ch} channels in catalog",
                      f"got {got.channel_count if got else 'missing'}")

            channels = run.channels()
            total_ch = sum(s[2] for s in STREAMS)
            check(len(channels) == total_ch,
                  f"{total_ch} channels total", f"got {len(channels)}")
            by_q = {ch.qualified_name: ch for ch in channels}
            wrong = [ch.qualified_name for ch in channels
                     if ch.row_count != expected_rows[ch.stream.label]]
            check(not wrong, "row counts exact per channel",
                  f"{len(wrong)} off, e.g. {wrong[:3]}")
            # Units and qualified naming (the "name [unit]" convention).
            cw = by_q.get("prop.thrmcl.chamber_wall")
            check(cw is not None and cw.unit == "degC",
                  "unit convention split ('chamber_wall [degC]')",
                  f"unit={getattr(cw, 'unit', None)}")
            az = by_q.get("imu.core.accel_z_a")
            check(az is not None and az.unit == "m/s2",
                  "IMU unit 'm/s2' parsed", f"unit={getattr(az, 'unit', None)}")
            # Channel types: the catalog records what Iceberg holds — the
            # state word's enum codes and recorder clock are bigint, the
            # digital states boolean.
            for qname, want_type in (("veh.state.mode", "bigint"),
                                     ("veh.state.valve_open", "boolean"),
                                     ("veh.state.limit_switch", "boolean"),
                                     ("veh.state.clock_ns", "bigint")):
                ch = by_q.get(qname)
                check(ch is not None and ch.value_type == want_type,
                      f"{qname}: value_type {want_type}",
                      f"got {getattr(ch, 'value_type', None)}")
            # The enum map rides the CHANNEL now (the round-2 follow-up):
            # the mode channel's metadata declares it; the run's
            # properties no longer carry it.
            mode_ch = by_q.get("veh.state.mode")
            emap = (mode_ch.metadata or {}).get("enum_map") if mode_ch else None
            check(isinstance(emap, dict) and len(emap) == len(MODE_LABELS)
                  and emap.get("0") == "PAD_HOLD",
                  "mode channel carries the enum map (per-channel metadata)",
                  f"metadata={getattr(mode_ch, 'metadata', None)}")

            # Stored-data spot checks against the flight profile.
            def iso(off: float) -> str:
                return ((start + timedelta(seconds=off))
                        .isoformat().replace("+00:00", "Z"))

            def mean_of(qname: str, lo: float, hi: float, buckets: int):
                ch = by_q[qname]
                series = client.series([ch], since=iso(lo), until=iso(hi),
                                       buckets=buckets)
                vals = [v for v in series.values[ch.name] if v is not None]
                return (sum(vals) / len(vals)) if vals else None

            pad_mean = mean_of("imu.core.accel_z_a", 8, 42, 30)
            check(pad_mean is not None and abs(pad_mean - G) < 0.6,
                  f"IMU on-pad specific force ≈ 1 g ({pad_mean:.2f} m/s²)"
                  if pad_mean else "IMU pad value missing", "")
            burn_mean = mean_of("imu.core.accel_z_a", 60, 110, 50)
            check(burn_mean is not None and 15.0 < burn_mean < 24.0,
                  f"IMU burn specific force ≈ 2 g ({burn_mean:.2f} m/s²)"
                  if burn_mean else "IMU burn value missing", "")
            chamber = mean_of("prop.thrmcl.chamber_wall", 95, 112, 15)
            check(chamber is not None and 450.0 < chamber < 800.0,
                  f"chamber-wall TC mid-burn ({chamber:.0f} °C)"
                  if chamber else "chamber TC value missing", "")
            alt_ch = by_q["nav.gps.alt"]
            series = client.series([alt_ch], since=iso(0), until=iso(DURATION),
                                   buckets=600)
            alt_max = max((v for v in series.values[alt_ch.name]
                           if v is not None), default=None)
            # Round-trip fidelity: the stored apogee must match the
            # simulated profile, not a hand-guessed range.
            sim_apo = float(flight.h.max())
            check(alt_max is not None
                  and abs(alt_max - sim_apo) < 0.10 * sim_apo,
                  f"GPS apogee round-trips the profile "
                  f"({alt_max/1000:.1f} km stored vs {sim_apo/1000:.1f} km "
                  f"simulated)" if alt_max else "GPS apogee missing", "")
            # High-rate presence: series buckets are >= 1 s, so 5000 Hz
            # content averages toward zero by design — the proof the
            # stream landed is the exact row counts above plus timing
            # bounds on the 5000 Hz grid.
            vib_ch = by_q["eng.vib.turbine_axial"]
            ts_ok = (vib_ch.ts_min is not None and vib_ch.ts_max is not None
                     and abs((vib_ch.ts_min - start).total_seconds()) < 2.0
                     and abs((vib_ch.ts_max - start).total_seconds()
                             - DURATION) < 2.0)
            check(ts_ok,
                  "5000 Hz stream timing bounds the window",
                  f"ts_min={vib_ch.ts_min} ts_max={vib_ch.ts_max}")
            series = client.series([vib_ch], since=iso(80), until=iso(100),
                                   buckets=20)
            vib_vals = [v for v in series.values[vib_ch.name]
                        if v is not None]
            sane = bool(vib_vals) and all(abs(v) < 0.5 for v in vib_vals)
            rms = (math.sqrt(sum(v * v for v in vib_vals) / len(vib_vals))
                   if vib_vals else 0.0)
            check(sane, f"engine vibration queries sane mid-burn "
                        f"(bucket-mean RMS {rms:.3f} g)", "")

            # The channel-type proofs: a boolean bucket's average is a
            # duty cycle (open through the burn, closed on the pad), the
            # state machine steps through its enum codes, and the ns
            # epoch rides the float64 wire past 2^53 — exact in storage
            # (bigint), rounded on the wire (the documented ceiling). The
            # clock window sits clear of the dropout variant's blackout.
            valve_burn = mean_of("veh.state.valve_open", 60, 110, 25)
            check(valve_burn is not None and valve_burn > 0.9,
                  f"valve duty cycle mid-burn ≈ 1 ({valve_burn:.2f})"
                  if valve_burn is not None else "valve burn value missing", "")
            valve_pad = mean_of("veh.state.valve_open", 5, 40, 10)
            check(valve_pad is not None and valve_pad < 0.1,
                  f"valve closed on the pad (duty {valve_pad:.2f})"
                  if valve_pad is not None else "valve pad value missing", "")
            mode_series = client.series([by_q["veh.state.mode"]],
                                        since=iso(0), until=iso(DURATION),
                                        buckets=600)
            mode_vals = [v for v in mode_series.values["mode"]
                         if v is not None]
            codes = {round(v) for v in mode_vals}
            check(len(codes) >= 4 and all(0.0 <= v <= 7.0 for v in mode_vals),
                  f"state machine steps its enum codes ({len(codes)} distinct)",
                  f"codes={sorted(codes)}")
            clock_series = client.series([by_q["veh.state.clock_ns"]],
                                         since=iso(340), until=iso(342),
                                         buckets=5)
            ns_vals = [v for v in clock_series.values["clock_ns"]
                       if v is not None]
            check(bool(ns_vals) and all(v > 2.0 ** 53 for v in ns_vals),
                  "clock_ns queries past 2^53 (the float64 wire ceiling)",
                  f"{len(ns_vals)} non-null buckets")

            # -- variant-specific proofs (the fault must be IN the data) ----
            if variant == "dropout":
                # Buckets fully inside the blackout come back null in ALL
                # THREE arrays (the all-or-nothing contract) — band and line
                # break there; the buckets on either side carry data. The
                # GPS stream is the PPS-disciplined reference (zero offset,
                # zero skew), so its recorded times ARE the campaign wall
                # times and the window below needs no device correction.
                row = client._gql(ENVELOPE_QUERY, {"input": {
                    "channelIds": [by_q["nav.gps.alt"].id],
                    "from": iso(298), "to": iso(334), "buckets": 36}}
                    )["series"][0]

                def nulls(field: str) -> list[int]:
                    return [i for i, v in enumerate(row[field]) if v is None]

                want = [i for i in range(36)
                        if T_BLACKOUT[0] <= 298 + i <= T_BLACKOUT[1]]
                check(nulls("values") == nulls("valuesMin") == nulls("valuesMax")
                      == want,
                      f"blackout T+{T_BLACKOUT[0]:.0f}..T+{T_BLACKOUT[1]:.0f} reads as "
                      f"{len(want)} all-null buckets (values/valuesMin/valuesMax)",
                      f"null indices — values {nulls('values')[:4]}, min "
                      f"{nulls('valuesMin')[:4]}, max {nulls('valuesMax')[:4]}, "
                      f"want {want[:4]}")
            elif variant == "outliers":
                # Each glitch must survive into storage inside the envelope:
                # one bucket's min (or max) carries it. Windows/bucket counts
                # put ~1-5 samples per bucket at the spike, so the envelope
                # field crosses the threshold while the physics does not.
                proofs = {
                    "imu.core.accel_x_a": (149.5, 150.5, 100, "valuesMax", 400.0),
                    "prop.thrmcl.nozzle_ext": (139.5, 140.5, 10, "valuesMin", -40.0),
                    "struct.strain.skin_2": (159.5, 160.5, 100, "valuesMax", 4000.0),
                    "eng.vib.turbine_lat": (169.5, 170.5, 1000, "valuesMax", 10.0),
                }
                for qname, (lo, hi, buckets, field, thresh) in proofs.items():
                    row = client._gql(ENVELOPE_QUERY, {"input": {
                        "channelIds": [by_q[qname].id],
                        "from": iso(lo), "to": iso(hi), "buckets": buckets}}
                        )["series"][0]
                    hit = any(v is not None
                              and (v > thresh if thresh > 0 else v < thresh)
                              for v in row[field])
                    check(hit, f"{qname}: glitch lands in {field} "
                               f"({'>' if thresh > 0 else '<'} {thresh:g})", "")
                # And on the 5 kHz rig the hit is ONE sample, not a sustained
                # excursion: at most a bucket or two of the average is loud.
                row = client._gql(ENVELOPE_QUERY, {"input": {
                    "channelIds": [by_q["eng.vib.turbine_lat"].id],
                    "from": iso(169.5), "to": iso(170.5), "buckets": 1000}}
                    )["series"][0]
                loud = [v for v in row["values"]
                        if v is not None and abs(v) > 10.0]
                check(len(loud) <= 2,
                      "the 25 g hit touches ≤ 2 buckets of average "
                      "(one sample, not a sustained excursion)",
                      f"{len(loud)} loud buckets")
            elif variant == "buffered":
                print("      [note] arrival-time jitter + reversed eng.vib chunk "
                      "order: deep-zoom any channel — samples sit off the "
                      "nominal grid")

            # -- summary ----------------------------------------------------
            print("\n  summary")
            print(f"    rows          {total_rows:,} across {len(handles)} chunks"
                  f" ({upload_s:.1f}s upload, {wait_s:.1f}s settle)")
            print(f"    generation    {gen_total:.1f}s client-side")
            print(f"    throughput    {total_rows / max(wait_s, 1e-9):,.0f} "
                  f"rows/s server-side settle")
            print(f"    channels      {len(channels)} on the run's one table")
            print(f"\n  open the run:  {args.base_url}/run/{run.id}")
            if failures:
                print(f"\nRESULT: FAIL — {len(failures)} check(s) failed: "
                      + "; ".join(failures))
                print(f"  (Parquet chunks kept for diagnosis in {tmp}; "
                      "the run is kept too)")
                return 1
            print("\nRESULT: PASS — demo data loaded and verified")
    finally:
        if args.keep_files or failures:
            print(f"\n  Parquet chunks kept in {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
