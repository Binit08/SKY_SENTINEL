# SkySentinel local P0 checkpoint

## Acceptance criteria

1. The server owns a fixed 1 Hz North gate simulation. Starting commits frame 0. Pausing and restarting preserve the last committed frame. Resuming waits one media second for the next frame. Time spent stopped adds no observations.
2. Count only intervals bounded by adjacent confirmed gate observations. An ID switch does not reset occupancy. A brief gap earns no time. Save at most one alert per episode, including across retries and restarts.
3. Each local browser session controls and reads only its own missions. Reload, filtering and evidence review use committed frames. A new threshold starts a separate mission and leaves earlier evidence intact.

## Frozen examples

Both runs use `north-gate-v1`, 25 simulated observations at 00:00 through 00:24. Frames 0–2 show a truck, 3 is clear, 4–21 show a person except for unknown frame 12, and 22–24 are clear. The raw ID changes from 7 to 24 at frame 9.

| Threshold | Expected evidence |
| --- | --- |
| 10 s | One alert at 16 after 7 s before the gap and 3 s after recovery. Start 4, last seen 21, clear confirmed at 22. |
| 20 s | No alert. The episode contains only 15 confirmed seconds. Searching for trucks in [1000, 3000) ms returns frames 1 and 2. |

## Scope and prompt history

The starting request was “lets begin”. The repository handoff in README.md supplied the first implementation scope. These are local acceptance criteria inferred from that handoff and ARCHITECTURE.md. No external assignment brief or earlier prompt history was supplied.

Assume one local process, SQLite, a fixed camera and scripted text observations. Occupancy says nothing about continuous identity or intent. Public hosting, paid services and production access controls are outside this checkpoint.

## Baseline

Python 3.12.9 with the pinned requirements, before edits, ran `python -m unittest -v` with 8 tests in 0.155s, OK. Starlette warned that the current httpx TestClient integration is deprecated.
