# SkySentinel · local starter

A single-operator simulation. Python 3.12. No credentials, model downloads or external services at runtime.

    python -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    python -m unittest -v
    python -m uvicorn app:app --host 127.0.0.1 --port 8100

Open http://127.0.0.1:8100/ or /docs for the interactive API. The SQLite file defaults to sky.sqlite in the working directory. Set SKY_DB to override. Stop with Ctrl+C.

Run the default patrol. The browser submits one observation at a time. Frames 0–2 show a truck. Gate occupancy starts at 4, the raw ID changes at 9, and frame 12 is unknown. Seven observed seconds plus three after recovery produce a single alert at 16. Frame 22 confirms a clear gate. Filter by truck, refresh, then run a new patrol at 20 seconds. There are only 15 confirmed seconds, so expect no alert. To query by time try GET /missions/{id}/frames?object=truck&start_ms=1000&end_ms=3000.

This is a text simulation with preset classifications and telemetry. The strip represents this built-in scenario. The browser drives ingestion, so closing it pauses progress. The last mission ID lives in localStorage. Only one observation per second and one zone occupancy rule are implemented. No claim of continuous person identity, real video analysis, hosted service, AI integration or public security controls. Do not expose this development server.

## Continue in Codex

Open this folder and use the following instruction.

> Read ARCHITECTURE.md, app.py, index.html and test_app.py. Run the eight baseline tests. Start at the first incomplete P0 checkpoint. Preserve the API behavior where possible. First move the canned timeline into a server-owned fixture and derive the strip from persisted frames. Add tests proving that two clients cannot interfere and an interrupted mission resumes without a second alert. Keep the simulation runnable without network services. Report test output and unresolved risks before expanding scope. No deployment or paid resources without my approval.
