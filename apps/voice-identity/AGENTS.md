# apps/voice-identity

The speech service (Python): audio in, numbers out, nothing stored. Speaker embeddings (MECT-B2, AntSpeaker's code fetched at a pinned commit) for the
voice server's recognition, and a block's speaker turns (Nemotron 3), language scores per turn (VoxLingua107) and words
(Parakeet Ultra) for its transcription (`docs/voice/processing.md`, "Who transcribes"). Its endpoints are listed at
the top of `app.py`. With `LIFE_SPEECH_MODE=recognition` it loads, downloads and checks the speaker model alone, and what
needs words answers 409. Audio stays in memory for one request and is never written or logged; a composer dictation's settled words and a digest of their audio wait in memory for its next request, about a minute at most; the voice embeddings of interactive or early requests (a "Hey Life", a press) wait there too, by a digest of their samples, for 60 s after their last use (at most 32). Life.app ships these
files and installs and runs them on the owner's Mac (`apps/server/src/host/processes/voice.ts`); a change to `uv.lock` reaches
it with the next Life.app build. The server calls it when `IDENTITY_URL` and `IDENTITY_SECRET` are set
(`docs/voice/providers.md`).

## Invariants

- **One contract, two Parakeet runtimes**, picked by the host with `SPEECH_RUNTIME` (mlx on macOS, onnx elsewhere),
  each a class with `tokens(samples)` in `PARAKEETS`. Nothing else branches on the runtime but which pinned Parakeet it downloads (`MODELS`). For ONNX, `ultra` uses blockwise 8-bit encoder weights (`MatMulNBits` bits=8, FP32 Conv & FP32 decoder_joint named `.int8.onnx` for `onnx-asr`'s loader) and `v3` is fp32.
- **Every model is pinned** to a revision in `MODELS`, verified at startup by self-check (in a short-lived child process when `IDLE_UNLOAD_SECONDS > 0` so the server boots lazy and the OS reclaims weights and C++/ONNX arenas immediately; in-process when `0`), unloaded after `IDLE_UNLOAD_SECONDS` idle (default 300 s, `0` disables; Parakeet and VoxLingua107 stay while composer dictation was used within a day and the computer isn't short of memory (`short_of_memory`), and on a Mac Parakeet's GPU memory then stays resident, `stay_ready`: macOS takes it back within seconds, which cost each dictation about 600 ms) and reloaded on demand, or by `POST /warm` (the voice server's call when a "Hey Life" wake is marked); one worker thread runs background requests.
- **Dictation goes next, nothing is cut.** `X-Priority: interactive` has one waiting place of its own and is taken
  before the ordinary queue; each priority keeps arrival order. An interactive `/transcribe` (the wake's block) runs
  beside the worker on the same models and yields to `/dictate` between model steps. Work whose caller stopped waiting or hung up never runs, and the
  idle worker holds nothing of a request (`run_next`).
- **Routing is the voice server's** (`apps/voice-server/src/transcribe/route-turns.ts`): the service answers what it heard, nothing
  about cloud routing.

## Running and testing

It uses `uv` with Python 3.12; torch comes from the CPU-only index on Linux. `test_contract.py` needs no models and
no dependencies, and the gate runs it with any `python3`. `test_app.py` needs the models (a made-up two-voice clip,
`fixtures/two-voices.ogg`, made with macOS `say`). Run it before publishing changes to the models or their code.

```bash
cd apps/voice-identity && uv sync
MODEL_DIR=/tmp/speech uv run python app.py download   # once; the image's MODEL_DIR is its /models volume
MODEL_DIR=/tmp/speech uv run python -m unittest -v test_app
```

In Docker: `docker build -t speech apps/voice-identity`, then `docker run -v speech-models:/models -e IDENTITY_SECRET=…
speech` (the first start fetches about 3 GB), and the real test with `docker run --rm -v speech-models:/models speech
python -m unittest -v test_app`. `THREADS` caps torch's and onnxruntime's threads (all cores by default; one for torch on a Mac; on Windows the two libraries' own default).

On Windows use `SPEECH_RUNTIME=onnx` and `LIFE_SPEECH_MODEL=ultra` or `v3`.
Windows setup runs `python app.py verify` offline for files and runtime only. Keep the service startup self-check.
Ship `fixtures/two-voices.ogg` beside the service for packaging CI's full offline `python app.py check`.
Each choice has a revision-specific directory. The default Mac and Linux directories stay unchanged.
