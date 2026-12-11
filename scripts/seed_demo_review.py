#!/usr/bin/env python3
"""Demo-review seeder for the reData reviews slice.

Seeds ONE realistic review on the loaded demo run (pf07-flight-v6 by
default) at the board's check density (reviews amendment A1: ~12 checks
per verification, Mark's 10-20 band) exercising every aggregate path
(design D3): an error-severity fail, a warning-severity fail, an error
status, and a clean pass — each in its own verification, so the board's
right pane renders the fail / warning / error / pass aggregate icons with
checks nested beneath them. Check names are pyreviewer's catalog checks
and messages follow its review-message convention (pyreviewer design
A-3): a descriptive, outcome-specific sentence stating what was checked,
the extent examined, and on FAIL the key finding. The review stays
RUNNING: the board's left pane shows it the moment the page opens (and
keeps polling while it runs), which is the morning test-drive's visible
artifact.

The structural NeverAbove fail (thrust_struct) carries ~40 offense
anchors (reviews amendment A2): its exceeded samples clustered into
bursts, so the board's morning stack shows the aggregated shape —
merged counted span chips, the show-all toggle, and the Explore jump's
lane bands.

The server sits behind the login wall: export REDATA_TOKEN with an
issued API token (or the dev stack's REDATA_BOOTSTRAP_TOKEN value) —
every request carries it as a bearer credential.

Usage: python3 scripts/seed_demo_review.py [base_url]   (default
http://localhost:8080)

Idempotent: a review with the seed's name already on the run is left
alone (re-running does not stack duplicates).
"""
from __future__ import annotations

import datetime
import json
import os
import sys
import urllib.error
import urllib.request

BASE = (
    sys.argv[1]
    if len(sys.argv) > 1
    else os.environ.get("REDATA_URL", "http://localhost:8080")
).rstrip("/")

TOKEN = os.environ.get("REDATA_TOKEN", "")
AUTH_HEADERS = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}

RUN_NAME = "pf07-flight-v6"
REVIEW_NAME = "post-flight-v6"

# The review's client metadata: the properties grid the board's header
# renders (run-browser Properties idiom).
METADATA = {
    "operator": "reData demo",
    "campaign": "PF07",
    "test-id": "PF07-POSTFLIGHT",
    "vehicle": "Pathfinder SLV (sounding rocket)",
}

# One row per recorded check: (verification, check, params, status,
# severity, message, details). The streams' sample counts over the
# 10-minute flight (demo loader): prop.thrmcl and veh.state at 10 Hz
# carry 6000 samples, struct.strain at 100 Hz 60000, imu.core at 1000 Hz
# 600000, eng.vib at 5000 Hz 3000000. Messages are pyreviewer A-3:
# "Checked that <channel> <criterion> across <extent> — <finding>" on
# FAIL, the bare description on PASS, the convention's fixed sentences
# on SKIP/ERROR.
#
# The verification aggregates (D3): structural FAILs twice at error
# severity (the MECO shock overran two strain limits), propellant FAILs
# once at warning severity (the fuel tank warmed past its caution band),
# thermal carries one ERROR (a skin TC the template expected never
# registered), recovery passes clean with the un-flown recovery
# hardware's channels skipping.
CHECKS = [
    # structural — airframe loads: strain bridges, IMU, engine vibration
    (
        "structural",
        "NeverAbove",
        {"channel": "thrust_struct", "limit": 900.0},
        "FAIL",
        "ERROR",
        "Checked that thrust_struct never exceeded 900.0 across 60000 "
        "samples — 412 of 60000 samples exceeded in bursts across the "
        "MECO shock and post-shock ringing; max 1013.6 at index 12504",
        {
            "limit": 900.0,
            "count": 412,
            "first_index": 6000,
            "last_index": 23200,
            "max_value": 1013.6,
            "max_index": 12504,
            "evaluated": 60000,
        },
    ),
    (
        "structural",
        "NeverAbove",
        {"channel": "skin_1", "limit": 850.0},
        "FAIL",
        "ERROR",
        "Checked that skin_1 never exceeded 850.0 across 60000 samples — "
        "9 of 60000 samples exceeded; max 902.1 at index 12507",
        {
            "limit": 850.0,
            "count": 9,
            "first_index": 12495,
            "last_index": 12560,
            "max_value": 902.1,
            "max_index": 12507,
            "evaluated": 60000,
        },
    ),
    (
        "structural",
        "NeverAbove",
        {"channel": "skin_2", "limit": 850.0},
        "PASS",
        "ERROR",
        "Checked that skin_2 never exceeded 850.0 across 60000 samples",
        {"limit": 850.0, "evaluated": 60000},
    ),
    (
        "structural",
        "NeverAbove",
        {"channel": "skin_3", "limit": 850.0},
        "PASS",
        "ERROR",
        "Checked that skin_3 never exceeded 850.0 across 60000 samples",
        {"limit": 850.0, "evaluated": 60000},
    ),
    (
        "structural",
        "NeverBelow",
        {"channel": "fin_root", "limit": -400.0},
        "PASS",
        "ERROR",
        "Checked that fin_root never dropped below -400.0 across 60000 "
        "samples",
        {"limit": -400.0, "evaluated": 60000},
    ),
    (
        "structural",
        "WithinRange",
        {"channel": "mount_fwd", "low": -300.0, "high": 300.0},
        "PASS",
        "ERROR",
        "Checked that mount_fwd stayed within -300.0 and 300.0 across "
        "60000 samples",
        {"low": -300.0, "high": 300.0, "evaluated": 60000},
    ),
    (
        "structural",
        "WithinRange",
        {"channel": "mount_aft", "low": -350.0, "high": 350.0},
        "PASS",
        "ERROR",
        "Checked that mount_aft stayed within -350.0 and 350.0 across "
        "60000 samples",
        {"low": -350.0, "high": 350.0, "evaluated": 60000},
    ),
    (
        "structural",
        "WithinRange",
        {"channel": "payload_rail", "low": -500.0, "high": 500.0},
        "PASS",
        "ERROR",
        "Checked that payload_rail stayed within -500.0 and 500.0 across "
        "60000 samples",
        {"low": -500.0, "high": 500.0, "evaluated": 60000},
    ),
    (
        "structural",
        "SampleRate",
        {"channel": "accel_x_a", "expected_hz": 1000.0, "tolerance": 0.2},
        "PASS",
        "ERROR",
        "Checked that accel_x_a sampled at 1000.0 Hz (±0.2 relative) "
        "across 600000 samples",
        {
            "expected_hz": 1000.0,
            "tolerance": 0.2,
            "evaluated": 600000,
            "actual_hz": 999.99,
            "median_interval_seconds": 0.00100001,
            "n_intervals": 599999,
        },
    ),
    (
        "structural",
        "SampleRate",
        {"channel": "gyro_x_a", "expected_hz": 1000.0, "tolerance": 0.2},
        "PASS",
        "ERROR",
        "Checked that gyro_x_a sampled at 1000.0 Hz (±0.2 relative) "
        "across 600000 samples",
        {
            "expected_hz": 1000.0,
            "tolerance": 0.2,
            "evaluated": 600000,
            "actual_hz": 1000.01,
            "median_interval_seconds": 0.00099999,
            "n_intervals": 599999,
        },
    ),
    (
        "structural",
        "RateOfChange",
        {"channel": "accel_z_a", "max_abs_per_s": 250.0},
        "PASS",
        "ERROR",
        "Checked that accel_z_a changed by no more than 250.0 per second "
        "across 600000 samples",
        {"max_abs_per_s": 250.0, "evaluated": 600000, "worst_abs_per_s": 187.4},
    ),
    (
        "structural",
        "Outlier",
        {"channel": "acoustic", "threshold": 3.5},
        "PASS",
        "ERROR",
        "Checked that acoustic had no outliers (modified z-score "
        "threshold 3.5) across 3000000 samples",
        {"threshold": 3.5, "evaluated": 3000000},
    ),
    (
        "structural",
        "NeverAbove",
        {"channel": "nozzle", "limit": 120.0},
        "PASS",
        "ERROR",
        "Checked that nozzle never exceeded 120.0 across 3000000 samples",
        {"limit": 120.0, "evaluated": 3000000},
    ),
    (
        "structural",
        "RateOfChange",
        {"channel": "turbine_axial", "max_abs_per_s": 4000.0},
        "PASS",
        "ERROR",
        "Checked that turbine_axial changed by no more than 4000.0 per "
        "second across 3000000 samples",
        {"max_abs_per_s": 4000.0, "evaluated": 3000000, "worst_abs_per_s": 3116.2},
    ),
    # propellant — feed-system thermocouples and the valve state word
    (
        "propellant",
        "NeverAbove",
        {"channel": "fuel_tank", "limit": 65.0},
        "FAIL",
        "WARNING",
        "Checked that fuel_tank never exceeded 65.0 across 6000 samples — "
        "312 of 6000 samples exceeded; max 68.9 at index 1254",
        {
            "limit": 65.0,
            "count": 312,
            "first_index": 1180,
            "last_index": 1490,
            "max_value": 68.9,
            "max_index": 1254,
            "evaluated": 6000,
        },
    ),
    (
        "propellant",
        "NeverBelow",
        {"channel": "lox_tank", "limit": -190.0},
        "PASS",
        "ERROR",
        "Checked that lox_tank never dropped below -190.0 across 6000 "
        "samples",
        {"limit": -190.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "WithinRange",
        {"channel": "gas_gen", "low": 300.0, "high": 900.0},
        "PASS",
        "ERROR",
        "Checked that gas_gen stayed within 300.0 and 900.0 across 6000 "
        "samples",
        {"low": 300.0, "high": 900.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "WithinRange",
        {"channel": "turbine_in", "low": -130.0, "high": -60.0},
        "PASS",
        "ERROR",
        "Checked that turbine_in stayed within -130.0 and -60.0 across "
        "6000 samples",
        {"low": -130.0, "high": -60.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "WithinRange",
        {"channel": "turbine_ex", "low": -80.0, "high": -20.0},
        "PASS",
        "ERROR",
        "Checked that turbine_ex stayed within -80.0 and -20.0 across "
        "6000 samples",
        {"low": -80.0, "high": -20.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "WithinRange",
        {"channel": "chamber_wall", "low": 200.0, "high": 1400.0},
        "PASS",
        "ERROR",
        "Checked that chamber_wall stayed within 200.0 and 1400.0 across "
        "6000 samples",
        {"low": 200.0, "high": 1400.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "NeverAbove",
        {"channel": "dome_fwd", "limit": 250.0},
        "PASS",
        "ERROR",
        "Checked that dome_fwd never exceeded 250.0 across 6000 samples",
        {"limit": 250.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "NeverAbove",
        {"channel": "dome_aft", "limit": 250.0},
        "PASS",
        "ERROR",
        "Checked that dome_aft never exceeded 250.0 across 6000 samples",
        {"limit": 250.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "NotNull",
        {"channel": "valve_open"},
        "PASS",
        "ERROR",
        "Checked that valve_open had no missing samples across 6000 "
        "samples",
        {"evaluated": 6000},
    ),
    (
        "propellant",
        "MissingData",
        {"channel": "valve_open", "max_gap": 2.0},
        "PASS",
        "ERROR",
        "Checked that valve_open never had a sample gap longer than 2.0 "
        "seconds across 6000 samples",
        {"max_gap_seconds": 2.0, "evaluated": 6000},
    ),
    (
        "propellant",
        "Staleness",
        {"channel": "turbine_ex", "max_age": 60.0},
        "PASS",
        "ERROR",
        "Checked that turbine_ex was no staler than 60.0 seconds at the "
        "window end",
        {"max_age_seconds": 60.0, "age_seconds": 0.1},
    ),
    (
        "propellant",
        "Outlier",
        {"channel": "gas_gen", "threshold": 3.5},
        "PASS",
        "ERROR",
        "Checked that gas_gen had no outliers (modified z-score threshold "
        "3.5) across 6000 samples",
        {"threshold": 3.5, "evaluated": 6000},
    ),
    # thermal — skin and nozzle thermocouples, ambient, payload bay
    (
        "thermal",
        "NeverAbove",
        {"channel": "nozzle_throat", "limit": 1600.0},
        "PASS",
        "ERROR",
        "Checked that nozzle_throat never exceeded 1600.0 across 6000 "
        "samples",
        {"limit": 1600.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NeverAbove",
        {"channel": "nozzle_ext", "limit": 400.0},
        "PASS",
        "ERROR",
        "Checked that nozzle_ext never exceeded 400.0 across 6000 samples",
        {"limit": 400.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NeverAbove",
        {"channel": "skin_mid", "limit": 120.0},
        "PASS",
        "ERROR",
        "Checked that skin_mid never exceeded 120.0 across 6000 samples",
        {"limit": 120.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NeverAbove",
        {"channel": "skin_aft", "limit": 110.0},
        "PASS",
        "ERROR",
        "Checked that skin_aft never exceeded 110.0 across 6000 samples",
        {"limit": 110.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NeverAbove",
        {"channel": "skin_fwd", "limit": 115.0},
        "PASS",
        "ERROR",
        "Checked that skin_fwd never exceeded 115.0 across 6000 samples",
        {"limit": 115.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NeverAbove",
        {"channel": "payload_bay", "limit": 60.0},
        "PASS",
        "ERROR",
        "Checked that payload_bay never exceeded 60.0 across 6000 samples",
        {"limit": 60.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NeverBelow",
        {"channel": "skin_aft", "limit": -60.0},
        "PASS",
        "ERROR",
        "Checked that skin_aft never dropped below -60.0 across 6000 "
        "samples",
        {"limit": -60.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "WithinRange",
        {"channel": "ambient", "low": 15.0, "high": 35.0},
        "PASS",
        "ERROR",
        "Checked that ambient stayed within 15.0 and 35.0 across 6000 "
        "samples",
        {"low": 15.0, "high": 35.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "WithinRange",
        {"channel": "payload_bay", "low": 5.0, "high": 50.0},
        "PASS",
        "ERROR",
        "Checked that payload_bay stayed within 5.0 and 50.0 across 6000 "
        "samples",
        {"low": 5.0, "high": 50.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "RateOfChange",
        {"channel": "nozzle_throat", "max_abs_per_s": 40.0},
        "PASS",
        "ERROR",
        "Checked that nozzle_throat changed by no more than 40.0 per "
        "second across 6000 samples",
        {"max_abs_per_s": 40.0, "evaluated": 6000, "worst_abs_per_s": 33.8},
    ),
    (
        "thermal",
        "RateOfChange",
        {"channel": "skin_mid", "max_abs_per_s": 25.0},
        "PASS",
        "ERROR",
        "Checked that skin_mid changed by no more than 25.0 per second "
        "across 6000 samples",
        {"max_abs_per_s": 25.0, "evaluated": 6000, "worst_abs_per_s": 19.6},
    ),
    (
        "thermal",
        "Outlier",
        {"channel": "ambient", "threshold": 3.5},
        "PASS",
        "ERROR",
        "Checked that ambient had no outliers (modified z-score threshold "
        "3.5) across 6000 samples",
        {"threshold": 3.5, "evaluated": 6000},
    ),
    (
        "thermal",
        "SampleRate",
        {"channel": "chamber_wall", "expected_hz": 10.0, "tolerance": 0.2},
        "PASS",
        "ERROR",
        "Checked that chamber_wall sampled at 10.0 Hz (±0.2 relative) "
        "across 6000 samples",
        {
            "expected_hz": 10.0,
            "tolerance": 0.2,
            "evaluated": 6000,
            "actual_hz": 10.0,
            "median_interval_seconds": 0.1,
            "n_intervals": 5999,
        },
    ),
    (
        "thermal",
        "MissingData",
        {"channel": "skin_fwd", "max_gap": 2.0},
        "PASS",
        "ERROR",
        "Checked that skin_fwd never had a sample gap longer than 2.0 "
        "seconds across 6000 samples",
        {"max_gap_seconds": 2.0, "evaluated": 6000},
    ),
    (
        "thermal",
        "NotNull",
        {"channel": "nozzle_throat"},
        "PASS",
        "ERROR",
        "Checked that nozzle_throat had no missing samples across 6000 "
        "samples",
        {"evaluated": 6000},
    ),
    (
        "thermal",
        "Staleness",
        {"channel": "skin_4", "max_age": 120.0},
        "ERROR",
        "ERROR",
        "check raised ChannelNotFoundError: channel 'skin_4' not found on "
        "source 'prop.thrmcl'",
        {
            "max_age_seconds": 120.0,
            "exception": "ChannelNotFoundError: channel 'skin_4' not found "
            "on source 'prop.thrmcl'",
        },
    ),
    # recovery — payload hardware and the flight-mode word; the
    # un-flown recovery suite's channels carry no samples on this
    # vehicle, so their checks skip (no evidence is not a pass)
    (
        "recovery",
        "NeverAbove",
        {"channel": "payload_rail", "limit": 500.0},
        "PASS",
        "ERROR",
        "Checked that payload_rail never exceeded 500.0 across 60000 "
        "samples",
        {"limit": 500.0, "evaluated": 60000},
    ),
    (
        "recovery",
        "NotNull",
        {"channel": "limit_switch"},
        "PASS",
        "ERROR",
        "Checked that limit_switch had no missing samples across 6000 "
        "samples",
        {"evaluated": 6000},
    ),
    (
        "recovery",
        "IsIn",
        {"channel": "mode", "allowed": [0, 1, 2, 3, 4, 5, 6, 7]},
        "PASS",
        "ERROR",
        "Checked that mode was one of [0, 1, 2, 3, 4, 5, 6, 7] across "
        "6000 samples",
        {"allowed": [0, 1, 2, 3, 4, 5, 6, 7], "evaluated": 6000},
    ),
    (
        "recovery",
        "NeverBelow",
        {"channel": "chute_drogue", "limit": 0.0},
        "SKIP",
        "ERROR",
        "series 'chute_drogue' is empty — nothing to evaluate (no "
        "evidence is not a pass)",
        {"limit": 0.0, "evaluated": 0},
    ),
    (
        "recovery",
        "WithinRange",
        {"channel": "chute_main", "low": 0.0, "high": 100.0},
        "SKIP",
        "ERROR",
        "series 'chute_main' is empty — nothing to evaluate (no evidence "
        "is not a pass)",
        {"low": 0.0, "high": 100.0, "evaluated": 0},
    ),
    (
        "recovery",
        "SampleRate",
        {"channel": "steerable_arm", "expected_hz": 100.0, "tolerance": 0.2},
        "SKIP",
        "ERROR",
        "series 'steerable_arm' is empty — nothing to evaluate (no "
        "evidence is not a pass)",
        {"expected_hz": 100.0, "tolerance": 0.2, "evaluated": 0},
    ),
    (
        "recovery",
        "NotNull",
        {"channel": "beacon_406"},
        "SKIP",
        "ERROR",
        "series 'beacon_406' is empty — nothing to evaluate (no evidence "
        "is not a pass)",
        {"evaluated": 0},
    ),
    (
        "recovery",
        "Outlier",
        {"channel": "baro_alt_b", "threshold": 3.5},
        "SKIP",
        "ERROR",
        "series 'baro_alt_b' is empty — nothing to evaluate (no evidence "
        "is not a pass)",
        {"threshold": 3.5, "evaluated": 0},
    ),
    (
        "recovery",
        "MissingData",
        {"channel": "imu_c_accel", "max_gap": 2.0},
        "SKIP",
        "ERROR",
        "series 'imu_c_accel' is empty — nothing to evaluate (no evidence "
        "is not a pass)",
        {"max_gap_seconds": 2.0, "evaluated": 0},
    ),
    (
        "recovery",
        "RateOfChange",
        {"channel": "avionics_temp_b", "max_abs_per_s": 10.0},
        "SKIP",
        "ERROR",
        "series 'avionics_temp_b' is empty — nothing to evaluate (no "
        "evidence is not a pass)",
        {"max_abs_per_s": 10.0, "evaluated": 0},
    ),
    (
        "recovery",
        "NeverAbove",
        {"channel": "battery_volt_b", "limit": 16.8},
        "SKIP",
        "ERROR",
        "series 'battery_volt_b' is empty — nothing to evaluate (no "
        "evidence is not a pass)",
        {"limit": 16.8, "evaluated": 0},
    ),
]

# The bad-channel check's offense anchors (reviews amendment A2): the
# structural NeverAbove fail above clusters its 412 exceeded samples
# into 40 anchors — the client docstring's guidance (cluster violations
# into ranges; a per-sample list is the wrong shape). Bursts inside the
# board's 5-second render gap merge into counted span chips, so the
# morning stack shows the aggregated shape: six merged chips carrying
# counts plus four lone points (ten chips, past the eight-chip show-all
# threshold), and the Explore jump's lane bands.
#
# Each entry is (offset_seconds, to_offset_seconds | None) relative to
# the channel's tsMin, resolved at seed time: a demo reload shifts the
# wall clock, and the anchors must land inside the run's data for the
# board's chips to jump onto real instants. Gaps between bursts exceed
# the merge gap; within a burst every anchor sits within it of the
# running span's end, so each burst merges into one chip.
OFFENSE_CHECK = ("structural", "NeverAbove", "thrust_struct")
OFFENSE_BURSTS: list[tuple[float, float | None]] = [
    # Ignition load transient: six points, 0.8 s apart — one chip.
    (60.0, None),
    (60.8, None),
    (61.6, None),
    (62.4, None),
    (63.2, None),
    (64.0, None),
    # MECO shock over the strain peak: eight points across the excursion,
    # then a 0.2 s span — one chip of nine.
    (124.8, None),
    (124.95, None),
    (125.1, None),
    (125.25, None),
    (125.4, None),
    (125.55, None),
    (125.7, None),
    (125.85, None),
    (125.9, 126.1),
    # Post-shock ringing, first burst: six points, 0.8 s apart.
    (134.0, None),
    (134.8, None),
    (135.6, None),
    (136.4, None),
    (137.2, None),
    (138.0, None),
    # Ringing, second burst: three points and a short span.
    (146.0, None),
    (147.0, None),
    (148.0, None),
    (149.0, 149.4),
    # Ringing, third burst: seven points, 1 s apart.
    (160.0, None),
    (161.0, None),
    (162.0, None),
    (163.0, None),
    (164.0, None),
    (165.0, None),
    (166.0, None),
    # Ringing, fourth burst: four points, 1 s apart.
    (178.0, None),
    (179.0, None),
    (180.0, None),
    (181.0, None),
    # The tail: four lone points, 14 s apart — past the merge gap, so
    # each stays its own chip.
    (190.0, None),
    (204.0, None),
    (218.0, None),
    (232.0, None),
]


def offense_anchors(ts_min: str) -> list[dict]:
    """The burst offsets as {channel, from, to} anchors at the shared
    microsecond RFC3339 layout (the catalog bounds' shape), `ts_min` the
    channel's own start."""
    base = datetime.datetime.strptime(ts_min, "%Y-%m-%dT%H:%M:%S.%fZ").replace(
        tzinfo=datetime.timezone.utc
    )

    def at(offset: float) -> str:
        return (base + datetime.timedelta(seconds=offset)).strftime(
            "%Y-%m-%dT%H:%M:%S.%fZ"
        )

    return [
        {
            "channel": OFFENSE_CHECK[2],
            "from": at(start),
            "to": None if end is None else at(end),
        }
        for start, end in OFFENSE_BURSTS
    ]


def gql(query, variables=None):
    body = json.dumps({"query": query, "variables": variables or {}}).encode()
    headers = dict(AUTH_HEADERS)
    headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + "/query", data=body, headers=headers)
    try:
        with urllib.request.urlopen(req) as r:
            payload = json.loads(r.read())
    except urllib.error.HTTPError as exc:
        # The wall's 401 (no/expired token) and the server's error answers
        # surface as a message, not a traceback.
        raise SystemExit(f"HTTP {exc.code}: {exc.read().decode()[:200]}") from exc
    if payload.get("errors"):
        messages = "; ".join(e.get("message", str(e)) for e in payload["errors"])
        raise SystemExit(f"GraphQL errors: {messages}")
    return payload["data"]


def main() -> None:
    runs = gql(
        "query { runs(limit: 500) { id name } }",
    )["runs"]
    run = next((r for r in runs if r["name"] == RUN_NAME), None)
    if run is None:
        raise SystemExit(
            f"run {RUN_NAME!r} not found — load the demo run first "
            "(scripts/rocket_telemetry_demo.py)"
        )

    existing = gql(
        "query($runId: ID!) { reviews(runId: $runId) { id name status } }",
        {"runId": run["id"]},
    )["reviews"]
    for review in existing:
        if review["name"] == REVIEW_NAME:
            print(
                f"review {REVIEW_NAME!r} already exists on {RUN_NAME} "
                f"({review['id']}, {review['status']}) — leaving it alone"
            )
            return

    # The bad-channel check's anchors need the channel's own start (the
    # burst offsets resolve against it): a demo reload shifts the wall
    # clock, so the anchors are derived here, never hard-coded.
    channels = gql(
        "query($runId: ID!) { runChannels(runId: $runId) { name tsMin } }",
        {"runId": run["id"]},
    )["runChannels"]
    ts_min = next(
        (c["tsMin"] for c in channels if c["name"] == OFFENSE_CHECK[2]), None
    )
    if ts_min is None:
        raise SystemExit(
            f"channel {OFFENSE_CHECK[2]!r} not in run {RUN_NAME!r} — the "
            "demo loader must ship it (scripts/rocket_telemetry_demo.py)"
        )
    offenses = offense_anchors(ts_min)

    review_id = gql(
        "mutation($input: CreateReviewInput!) { "
        "createReview(input: $input) { id } }",
        {
            "input": {
                "runId": run["id"],
                "name": REVIEW_NAME,
                "metadata": json.dumps(METADATA),
            }
        },
    )["createReview"]["id"]

    # One verification per aggregate path (D3): the error-severity fails
    # win structural's aggregate; the warning-severity fail wins
    # propellant's; the error status wins thermal's; recovery passes
    # clean with its skips.
    counts: dict[str, list[str]] = {}
    for verification, check, params, status, severity, message, details in CHECKS:
        record_input: dict = {
            "reviewId": review_id,
            "verification": verification,
            "check": check,
            "params": json.dumps(params),
            "status": status,
            "severity": severity,
            "message": message,
            "details": json.dumps(details),
        }
        if (verification, check, params.get("channel")) == OFFENSE_CHECK:
            record_input["offenses"] = offenses
        gql(
            "mutation($input: RecordCheckResultInput!) { "
            "recordCheckResult(input: $input) { recordedAt } }",
            {"input": record_input},
        )
        counts.setdefault(verification, []).append(f"{status}/{severity}")

    for verification, results in counts.items():
        print(f"recorded {verification}: {len(results)} checks ({', '.join(results)})")
    print(
        f"recorded {len(offenses)} offense anchors on "
        f"{OFFENSE_CHECK[1]}({OFFENSE_CHECK[2]})"
    )

    print(
        f"\nreview {REVIEW_NAME!r} ({review_id}) is running on {RUN_NAME} — "
        f"open {BASE}/reviews?review={review_id}"
    )


if __name__ == "__main__":
    main()
