# Gemini Live voice

This optional Bun plugin reads Life’s written answers aloud. Google may charge your Gemini account. It receives the answer’s words and fixed reading instructions, never the recording, the question as a separate input or other thread entries. The answer itself can quote private information. Long answers may be shortened. The plugin cannot approve, send or act through Life.

From the repository root, with `GEMINI_API_KEY` set in your shell, run

```sh
bun life plugin install ./examples/plugins/gemini-voice
printf '%s' "$GEMINI_API_KEY" | bun life plugin secret set gemini-voice GEMINI_API_KEY --stdin
```

Approve the plugin on your phone. Leave only one voice plugin enabled. The plugin opens a new connection to Google for each answer and returns 24 kHz mono PCM. It has no package dependencies.

To stop sharing answers, turn it off under **Plugins** in Settings or run `bun life plugin disable gemini-voice`.
