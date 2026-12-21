# Smart Turn v3.2

`smart-turn-v3.2.mlmodelc` is Pipecat's Smart Turn v3.2 end-of-turn model (https://github.com/pipecat-ai/smart-turn,
https://huggingface.co/pipecat-ai/smart-turn-v3 revision `f766f81d3cfdf7737ac64aad813d91bbfd56bf93`,
`smart-turn-v3.2-gpu.onnx`; BSD 2-Clause, Copyright (c) 2024-2025, Daily; see `NOTICE`), converted to Core ML by
aufklarer: https://huggingface.co/aufklarer/Smart-Turn-v3.2-CoreML revision
`75f069717f500947195fa1945c46ddb472559cff` (BSD 2-Clause), fetched 2026-12-21, unchanged but for the folder's name.

Input: `audio` float32 [1, 128000], the last 8 s of 16 kHz mono speech, most recent last, zeros in front; the
Whisper log-mel front-end and its normalisation are inside the model. Output: `probability` float32 [1, 1], the
chance the speaker finished the turn (complete from 0.5). 8 M parameters, float16 weights.

Pinned SHA-256 (checked by `SmartTurnTests` and `scripts/voice/score-smart-turn.py`):

```
1646746d0029e78d26be065e62602d4f89e51013ec238b653adf7d7d21057f89  analytics/coremldata.bin
9245ac99889c9d738cba6c89da9e851fd16488bf8effbc15a109d06b401c9383  coremldata.bin
41a6d9ac0f7d01d738e56ecdf4435e55f139591541b7cf1a4dba6b9ce2f1c9ef  model.mil
b6295316741a0149e1fcab7cdf030e1b9bfb0eef778207accee91a2a9703a39c  weights/weight.bin
```
