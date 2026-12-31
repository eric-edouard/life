# Microsoft MAI Transcribe 2.5 through OpenRouter

Checked 14 December 2026. The [model](https://openrouter.ai/microsoft/mai-transcribe-2.5) costs $0.10 per audio hour.
The [speech catalog](https://openrouter.ai/api/v1/audio/transcriptions/models) lists Azure with word and segment
timestamps, diarization, verbose JSON and up to 1,000 keyterms. Azure appears in the
[zero retention catalog](https://openrouter.ai/api/v1/endpoints/zdr).

Life posts Ogg Opus in JSON to [audio transcriptions](https://openrouter.ai/docs/guides/overview/multimodal/stt).
The request permits Azure alone, requests zero retention and denies collection. No redirects or alternative provider.
The adapter aligns timed words to the returned text to preserve spacing, then stores the usual transcript shape.
When the timed words and segments agree on a mask, Life keeps that mask only if it replaces letters one
for one in the full text. An empty answer without language or words counts as metered silence only when
one empty segment spans the entire recording. Missing word timestamps, speaker labels, usage or text
alignment leave the send uncertain. Never retry it automatically.
