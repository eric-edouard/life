# Lightweight local STT and diarization for European languages on 8 GB CPU laptops

December 2026. Target hardware: modest CPU-only Windows laptops (e.g., Lenovo IdeaPad 3, 8 GB RAM, 4–8 CPU threads,
no discrete GPU) alongside Apple Silicon. Target languages: English, French, German and Spanish (plus FR+EN
code-switching).

## Why

Life's current Windows/Linux speech stack (`apps/voice-identity/app.py`) runs Parakeet Ultra
(`Masterx/parakeet-tdt-0.6b-ultra-onnx`) or Parakeet TDT 0.6B v3 (`istupakov/parakeet-tdt-0.6b-v3-onnx`) via
`onnx-asr` in **FP32**, alongside `nvidia/Nemotron-3-Diarization` (PyTorch/Transformers), `speechbrain/lang-id-voxlingua107-ecapa`
and `MECT-B2`. As measured in [transcription-bench.md](transcription-bench.md), Parakeet Ultra FP32 alone peaks at
**3.9 GB RAM** (5.1 GB total with all models loaded), which leaves too little headroom on an 8 GB Windows laptop
running the OS, Life and T3. Previously, naive ONNX INT8 exports of Parakeet Ultra and v3 dropped up to 87% of words.

Requirements for any replacement or quantization path:
1. High accuracy on EN, FR, DE, ES (ideally handling FR+EN code-switching without a fixed language prompt).
2. Word- or token-level timestamps (needed for speaker turn alignment and Hey Life verification).
3. Low RAM footprint (ideally < 1–1.5 GB for STT, keeping total speech service RAM well under 2.5 GB).
4. Fast x86_64 Windows CPU inference (well above 1× real time on 4–8 threads, no GPU required).
5. Open weights, fully offline.

---

## Key finding: why Parakeet ONNX INT8 dropped words — and how late-2026 runtimes fix it

Two independent root causes were identified for the Parakeet TDT 0.6B INT8 word-dropping bug:

1. **Quantizing sensitive FastConformer/TDT layers:** Documented in
   [k2-fsa/sherpa-onnx#4509](https://github.com/k2-fsa/sherpa-onnx/issues/4509) (*"[BUG] Parakeet TDT 0.6B v3 INT8 drops speech that the FP32 encoder recognizes"*). Naive post-training dynamic quantization of the FastConformer encoder's convolution blocks introduces numerical drift that disrupts the TDT duration-skip loop, causing premature blank emission and truncated speech. Keeping convolutions, normalization layers and LSTM prediction heads in FP32 while quantizing only `MatMul`/`Gemm` linear layers restores recognition.
2. **AVX2 16-bit accumulator saturation (`u8 × s8`):** Documented in
   [istupakov/onnx-asr](https://github.com/istupakov/onnx-asr). On older x86_64 CPUs with AVX2 but without AVX-512 VNNI (common on budget laptops like IdeaPad 3), ONNX Runtime's `vpmaddubsw` instruction saturates 16-bit intermediate accumulators unless weights are quantized with `reduce_range=True` (7-bit signed weights) or executed via a runtime with safe accumulation.

Because **Parakeet Ultra** (`moondream/parakeet-ultra`, a post-trained `nvidia/parakeet-tdt-0.6b-v3`) already won Life's
own benchmark by a wide margin (8.6% EN / 24.4% FR / 19.9% FR+EN distance from Scribe), fixing Parakeet's quantization
rather than downgrading to a weaker architecture is the highest-leverage path — with **IBM Granite Speech 5.0 470M TurboCTC**
emerging as the strongest genuinely new sub-500M European alternative.

---

## Top candidates compared

| Model | Params | Disk / Peak RAM (CPU) | EN / FR / DE / ES & code-switching | Word / token timestamps | CPU speed (4–8 threads) | Quantization status | Fit for Life (`LIFE_SPEECH_MODEL`) |
|---|---|---|---|---|---|---|---|
| **1. Parakeet Ultra / TDT 0.6B v3 (`Q8_0` GGUF via `NeMo-Speech.cpp`, or selective-INT8 ONNX)** | 600M | **GGUF `Q8_0`:** ~0.65–0.9 GB disk / ~1.0–1.3 GB RAM<br>**Selective INT8 ONNX:** ~0.65 GB disk / ~1.1–1.5 GB RAM | **25 EU langs** (EN/FR/DE/ES). Auto-LID, **best FR+EN code-switching** (19.9% on Life bench). FLEURS v3: ES 3.45%, EN 4.85%, DE 5.04%, FR 5.15%. | **Native** TDT token timestamps (`--timestamps` / `.with_timestamps()`). | **~6×+ RT** (`Q8_0` GGUF in `NeMo-Speech.cpp`); **~10–17× RT** (ONNX). | **Solved selectively:** `ggml` keeps conv/norm/LSTM in F32; ONNX needs MatMul-only + `reduce_range=True` (must verify on non-VNNI AVX2). | **Selective INT8 ONNX:** drop-in `LIFE_SPEECH_MODEL` swap.<br>**`NeMo-Speech.cpp`:** replaces Python ONNX + Torch Nemotron with one native C++ engine. |
| **2. IBM Granite Speech 5.0 470M TurboCTC** (`ibm-granite/granite-speech-5.0-470m-turboctc`, Apache 2.0) | 470M | **INT8 ONNX:** **~311 MB disk / ~550 MB RAM**<br>**BF16:** ~880 MB disk / ~2 GB RAM | **7 langs:** EN, FR, DE, ES, PT, IT, JA (Oct 2026 update). Shared 16,384 BPE vocab, no lang prompt, **native PnC**. Avg EN WER 5.51% (Open ASR). | **CTC frame-level** (80 ms stride, 8× downsampling); no extra aligner needed (~20 lines over CTC logits; wired in `audio.cpp`). | **Very fast** (non-autoregressive CTC, no decoder loop; ~20×+ RT on laptop hardware, ~0.45 s per 10 s on M1 Max). | **Proven selective INT8:** `diarizeapp/granite-speech-5.0-470m-turboctc-onnx` quantizes Conformer `MatMul` to INT8 while keeping CTC head FP32. | **High:** runs on existing `onnxruntime` dependency in `apps/voice-identity` with a thin CTC adapter (no new binary runtime). |
| **3. Whisper Large-v3-Turbo (`q5_0`/`q8_0` via `whisper.cpp`) or Lite-Whisper (`onnx-asr`)** | 809M (Turbo) / 485M (`Lite-fast`) | **`q5_0`:** ~547–574 MB disk / ~0.9–1.5 GB RAM<br>**`q8_0`:** ~874 MB disk / ~1.0–1.5 GB RAM<br>**Lite ONNX:** ~0.6–1.2 GB RAM | **99 langs** (strong monolingual EN/FR/DE/ES), **weak FR+EN code-switching** (51.7% on Life bench vs Ultra's 19.9%). | **Yes** (`-dtw` in `whisper.cpp`, `word_timestamps=True` in `faster-whisper`, `.with_timestamps()` in `onnx-asr`). | **~3–6× RT** (RTF 0.15–0.35 on modern laptop CPUs; ~1.5–3× RT on 4-core budget CPUs). | **Mature** (`q5_0` / `q8_0` GGML, CTranslate2 INT8, LiteASR PCA encoder compression). | **Lite-Whisper:** supported in `onnx-asr`. **`whisper.cpp`:** needs new runtime binding. Better as monolingual fallback than primary FR+EN model. |
| **4. NVIDIA Canary-180M-Flash** (`nvidia/canary-180m-flash`, `istupakov/canary-180m-flash-onnx`) | 182M | **INT8 ONNX:** **~212 MB disk** (132 MB enc + 79.5 MB dec) / ~0.5 GB RAM<br>**FP32 ONNX:** ~777 MB disk / ~1.3 GB RAM | **Exact 4 langs:** EN, FR, DE, ES. FLEURS: EN 5.98%, ES 6.54%, DE 7.33%, FR 8.53%. **Requires explicit `language=` prompt** (no auto-LID). | **Gap in ONNX:** experimental in NeMo only; **not exposed** in `istupakov/canary-180m-flash-onnx` without an external CTC aligner. | **Very fast** (17-layer FastConformer + 4-layer decoder; smallest encoder of the group). | **Official FP32 & INT8 ONNX** on Hugging Face. | **Drop-in `onnx-asr`**, but **blocked for Life as-is** by missing ONNX timestamps and mandatory language prompt (hurts `/dictate` & FR+EN switching). |
| **5. NVIDIA Nemotron 3.5 ASR Streaming 0.6B** (`nvidia/nemotron-3.5-asr-streaming-0.6b`) | 600M | **GGUF `Q8_0` / `sherpa-onnx` INT8:** ~0.6–0.9 GB disk / ~1.0–1.4 GB RAM | **~40 locales** (EN/FR/DE/ES, `auto` LID). FLEURS: ES ~5.5–7%, DE ~10.9–11.6%, **FR ~13–16%** (weaker FR than offline Parakeet). | **Native** RNN-T token timestamps + configurable 80–1120 ms streaming chunks. | **Multi-× RT** on CPU (`NeMo-Speech.cpp` / `sherpa-onnx`). | **GGUF (`F16`/`Q8_0`)** & `sherpa-onnx` INT8 available. | Useful only if Life moves to true low-latency live streaming; for offline blocks, Parakeet Ultra in the same `NeMo-Speech.cpp` engine is strictly more accurate on French. |

### Candidate details & primary sources

#### 1. Parakeet Ultra / Parakeet TDT 0.6B v3 (quantized)
- **Primary sources:** [nvidia/parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), [moondream/parakeet-ultra](https://huggingface.co/moondream/parakeet-ultra), [NVIDIA/NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp), [mudler/parakeet.cpp](https://github.com/mudler/parakeet.cpp), [k2-fsa/sherpa-onnx#4509](https://github.com/k2-fsa/sherpa-onnx/issues/4509), [mldecode/parakeet-ultra-onnx-int8](https://huggingface.co/mldecode/parakeet-ultra-onnx-int8).
- **Architecture:** 600M-parameter FastConformer encoder + Token-and-Duration Transducer (TDT) decoder. `moondream/parakeet-ultra` is a heavily post-trained checkpoint of `parakeet-tdt-0.6b-v3` with the identical architecture and tokenizer; weights remap cleanly into NeMo/GGUF layouts for drop-in use in `NeMo-Speech.cpp`.
- **Quantization:** `NeMo-Speech.cpp` / `parakeet.cpp` apply selective GGML quantization (`Q8_0` ~900 MB, `F16` ~1.4 GB, or `Q5_K_M`/`Q6_K`), keeping normalization, convolutional filters and LSTM prediction heads in `F32` while quantizing `mul_mat` linear weights. On ONNX Runtime, custom MatMul-only INT8 exports with `reduce_range=True` (excluding Conv and decoder/joint) can stay inside Life's existing `onnx-asr` pipeline, though community INT8 exports (such as `mldecode/parakeet-ultra-onnx-int8`, built for `sherpa-onnx`) must be verified against long-clip word-dropping on non-VNNI AVX2 CPUs.

#### 2. IBM Granite Speech 5.0 470M TurboCTC
- **Primary sources:** [ibm-granite/granite-speech-5.0-470m-turboctc](https://huggingface.co/ibm-granite/granite-speech-5.0-470m-turboctc), [diarizeapp/granite-speech-5.0-470m-turboctc-onnx](https://huggingface.co/diarizeapp/granite-speech-5.0-470m-turboctc-onnx).
- **Architecture:** 16-layer Conformer acoustic encoder with block self-attention, self-conditioning, 8× temporal downsampling (80 ms frames) and a single non-autoregressive CTC head over a 16,384-token multilingual BPE vocabulary. Updated in October 2026 to cover English, French, German, Spanish, Portuguese, Italian and Japanese with **native punctuation and capitalization** (Apache 2.0 license).
- **Why it stands out:** At **~311 MB INT8 ONNX / ~550 MB RAM**, it is less than one-sixth the RAM of Parakeet Ultra FP32, avoids autoregressive decoder overhead on CPU, needs no language prompt, and yields token timestamps directly from CTC frame positions (80 ms resolution, identical to FastConformer). Its open question is real-world French and FR+EN code-switching accuracy compared to Parakeet Ultra — IBM publishes multilingual FLEURS/CommonVoice/MLS comparisons as plots on the model card rather than raw tables.

#### 3. Whisper Large-v3-Turbo (`whisper.cpp` / `faster-whisper`) & Lite-Whisper (`efeslab/LiteASR`)
- **Primary sources:** [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp), [openai/whisper-large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo), [efeslab/LiteASR](https://github.com/efeslab/LiteASR) (EMNLP 2025), [efficient-speech/lite-whisper-large-v3-turbo](https://huggingface.co/efficient-speech/lite-whisper-large-v3-turbo), [onnx-community/lite-whisper-large-v3-turbo-ONNX](https://huggingface.co/onnx-community/lite-whisper-large-v3-turbo-ONNX).
- **Footprint & speed:** `whisper.cpp` `ggml-large-v3-turbo-q5_0.bin` is ~547–574 MB on disk (~1.0–1.5 GB RAM) with `-dtw` word timestamps and ~3–6× RT on modern laptop CPUs. `Lite-Whisper` applies activation-aware PCA compression to cut the 635M encoder to 313M (`-fast`, 485M total) or 374M (standard, 546M total) while leaving the 4-layer 172M decoder and timestamps intact, and is supported in `onnx-asr`.
- **Smaller / French-only Whisper variants:**
  - `whisper-small` (244M, ~190 MB `q5_0` / ~1.0–1.5 GB RAM): very light, but meaningfully weaker on accented French/German and noisy speech.
  - `bofenghuang/whisper-large-v3-french-distil` (758M, 2-layer decoder; ~4–7% FR WER on Common Voice/FLEURS) and `bofenghuang/whisper-medium-french` (769M; CV11 FR ~8.5–9.0%, FLEURS FR ~5.9–6.3%): strong monolingual French, but French-only (no EN/DE/ES or code-switching) and still ~1–1.5 GB quantized.
- **Limitation for Life:** Whisper's 30-second single-language-token conditioning caused **51.7% FR+EN distance** in Life's benchmark (`transcription-bench.md`), making it a poor primary choice for bilingual speakers.

#### 4. NVIDIA Canary-180M-Flash
- **Primary sources:** [nvidia/canary-180m-flash](https://huggingface.co/nvidia/canary-180m-flash), [istupakov/canary-180m-flash-onnx](https://huggingface.co/istupakov/canary-180m-flash-onnx), [istupakov/onnx-asr](https://github.com/istupakov/onnx-asr).
- **Strengths:** Tiny (182M params; **212 MB INT8 ONNX**, 777 MB FP32 ONNX) and laser-focused on exactly EN, DE, FR, ES with competitive FLEURS WER (EN 5.98%, ES 6.54%, DE 7.33%, FR 8.53%).
- **Why not primary:** Requires an explicit `language` prompt (no auto-LID), and `istupakov/canary-180m-flash-onnx` does not expose token timestamps in `onnx-asr` (unlike `nemo-canary-1b-v2-timestamps` in `onnx-asr >= 0.14.0`, which adds a separate CTC alignment graph on a 1B model).

#### 5. Evaluated and ruled out (for 8 GB Windows CPU + EN/FR/DE/ES + word timestamps)
- **Qwen3-ASR-0.6B** ([Qwen/Qwen3-ASR-0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B), [arXiv:2601.21337](https://arxiv.org/abs/2601.21337)): 52 languages/dialects, ~0.5 GB Q5 / ~1–1.5 GB RAM in `qwen3-asr.cpp`, but **no native timestamps** — requires pairing with `Qwen3-ForcedAligner-0.6B` (doubling the footprint to 1.2B params). Even `Qwen3-ASR-1.7B` scored 38.4% FR distance at 8× RT on Mac MLX in Life's bench.
- **Moonshine v2 / Streaming / Flavors** ([moonshine-ai/moonshine](https://github.com/moonshine-ai/moonshine), [arXiv:2509.02523](https://arxiv.org/abs/2509.02523)): Ultra-tiny (27M–245M), great for edge streaming, but official *Flavors* targeted AR/ZH/JA/KO/UK/VI and official streaming models are monolingual (EN, ES, DE; French is community-only `Cornebidouil/moonshine-tiny-fr` 27M), without native word timestamps or multi-language code-switching.
- **Meta Omnilingual ASR** ([facebookresearch/omnilingual-asr](https://github.com/facebookresearch/omnilingual-asr), `omniASR_CTC_300M` 325M / `1B` 975M): 1,600+ languages, but CTC variants emit lowercase text without punctuation (hurting German/French readability), rely on `fairseq2`/PyTorch, and lack out-of-the-box word timestamps.
- **SenseVoiceSmall** ([FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice)): Official open weights cover **only ZH, YUE, EN, JA, KO** — no FR, DE or ES.
- **Mistral Voxtral Mini (3B–4B)** ([mistral.ai](https://mistral.ai)), **IBM Granite Speech 4.0/5.0 2B+**, **Cohere Transcribe (2B)**: Too heavy for <1.5 GB RAM on an 8 GB CPU-only laptop (and Voxtral Mini/Realtime were parked on Life's bench for empty/looping outputs).
- **Kyutai STT 1B (`kyutai/stt-1b-en_fr`)**: EN+FR only (no DE/ES), ~6–8 GB CPU RAM, already scored 30.7% EN / 49.6% FR at 2× RT on Mac MLX in Life's bench.
- **NVIDIA Parakeet 110M (`nvidia/parakeet-tdt_ctc-110m`)**: English-only.

---

## Lightweight speaker diarization & joint STT + diarization

### Standalone diarization: keep `nvidia/Nemotron-3-Diarization`, move it off PyTorch on Windows
- **Primary sources:** [nvidia/Nemotron-3-Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization), [NVIDIA/NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp), [pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1), [Arm/nemotron-3-diarization-litert-int8](https://huggingface.co/Arm/nemotron-3-diarization-litert-int8).
- **State of the art (Dec 2026):** `Nemotron-3-Diarization` (~100M-parameter pure Transformer EEND with Arrival-Order Speaker Cache, up to 8 speakers, streaming + offline, 14.72% DER on Diarization-Bench) remains the best lightweight local diarizer. It outperforms NVIDIA's older 4-speaker `Sortformer` (6.4× throughput, 2× speaker cap) and cut speaker disagreement and speaker merges in half compared to `pyannote/speaker-diarization-community-1` on Life's clips (8.5% vs 15.7% disagreement; 8 vs 16 merged-speaker clips).
- **Immediate RAM win for Life:** Today `apps/voice-identity/app.py` runs Nemotron-3-Diarization through PyTorch + `transformers` in FP32 (~400 MB weights + PyTorch overhead). Running it as a **102 MB GGUF via `NVIDIA/NeMo-Speech.cpp`** (or INT8 ~104 MB) cuts its footprint to ~150–250 MB RAM while running at 100×+ RT.

### Joint STT + Diarization: one lightweight contender worth watching
- **Microsoft VibeVoice-ASR-BitNet** ([microsoft/VibeVoice-ASR-BitNet](https://huggingface.co/microsoft/VibeVoice-ASR-BitNet), [arXiv:2607.21075](https://arxiv.org/abs/2607.21075), MIT license): The only genuinely lightweight late-2026 joint ASR + diarization + timestamp model for CPUs. It pairs an INT8 (`I8_S`) ConvNeXt VAE tokenizer with a **Qwen2.5-1.5B** decoder quantized to **2-bit BitNet ternary (`I2_S`)**, compressing the full model from 4.62 GB to **1.58 GB**, achieving RTF < 1 on 3 x86/ARM CPU threads (1.6–2.3× faster than `whisper.cpp` at comparable size) across 50+ languages with code-switching and up to 60-minute context.
- **Why not replace Nemotron-3-Diarization yet:**
  1. Earlier VibeVoice-ASR runs on Life's clips were parked due to empty/looping outputs (`transcription-bench.md`).
  2. Outputs are primarily structured utterance/segment turns (`Who / When / What`) rather than guaranteed per-word timestamps needed for Life's Hey Life word windowing.
  3. Life still needs `MECT-B2` speaker embeddings to match local turns to persistent voice profiles; `Nemotron-3-Diarization` (102 MB GGUF) is already tiny and fast.
  4. Larger joint models (`Nemotron 3.5 Transcribe 30B-A4B`, full `VibeVoice-ASR 7B`) do not fit on an 8 GB CPU laptop.

---

## Recommendation & what to benchmark on Life's clips

### Recommended architecture path for 8 GB Windows laptops
1. **Short-term / zero-new-runtime experiments (stays inside `apps/voice-identity` ONNX Runtime):**
   - **Test selective-INT8 Parakeet Ultra ONNX** (MatMul-only INT8 with `reduce_range=True`, keeping FastConformer convolutions, norms and `decoder_joint` in FP32) via `LIFE_SPEECH_MODEL`. Target: ~1.1–1.5 GB RAM (down from 3.9 GB) with **zero accuracy regression** on EN/FR/FR+EN.
   - **Benchmark `ibm-granite/granite-speech-5.0-470m-turboctc` INT8 ONNX (`~311 MB`, `~550 MB RAM`)** with simple 80 ms CTC frame timestamps. If its FR, DE, ES and FR+EN drift is within a few points of Parakeet Ultra, it is the cleanest ultra-low-RAM `LIFE_SPEECH_MODEL` option for 8 GB machines.
2. **Medium-term / cleanest Windows footprint (`NVIDIA/NeMo-Speech.cpp`):**
   - Run **both Parakeet Ultra (`Q8_0` GGUF, ~0.7–0.9 GB) and `Nemotron-3-Diarization` (102 MB GGUF)** in one native C++ `ggml` engine (`NVIDIA/NeMo-Speech.cpp`), eliminating PyTorch/Transformers from Nemotron and bringing STT + diarization combined under **~1.5 GB RAM** on Windows CPU.
3. **Wild-card test:** Evaluate `microsoft/VibeVoice-ASR-BitNet` (1.58 GB) on a 10-clip subset of Life's multilingual/multi-speaker audio to check whether looping is fixed and whether its timestamps + diarization justify a separate BitNet runtime.

### Verified real-clip A/B result (Dec 2026): `maaaaat/parakeet-ultra-onnx` (`int8`)

Inspected and benchmarked `maaaaat/parakeet-ultra-onnx` (`b21e41758e4fdcfeb90a7a9020db8728aa3a9b6d`, CC-BY-4.0, 763 MB across 4 files) with `onnx-asr==0.12.0` + `onnxruntime==1.31.0` CPU (4 threads):

- **ONNX graph non-VNNI AVX2 audit:** `encoder-model.int8.onnx` (658 MB) uses 29 FP32 `Conv`, 265 `MatMulNBits(bits=8, block_size=64, accuracy_level=4)`, and 24 FP32 `MatMul` (zero `ConvInteger`, zero `MatMulInteger`, zero `DynamicQuantizeLinear`). `decoder_joint-model.int8.onnx` (69 MB) is 100% FP32 (`FLOAT` initializers only, 3 `MatMul`), named `.int8.onnx` solely for `onnx-asr`'s `quantization="int8"` loader. Immune to AVX2 16-bit `u8×s8` accumulator saturation.
- **Real pendant audio parity (vs MLX Parakeet Ultra archive transcripts):**
  - English (8 clips, 211 s): **3.72% median WER**, `1.018` word ratio, **0 truncations**, **0 ms median edge timestamp drift**, **33.2× RT**.
  - French (8 clips, 257 s): **5.38% median WER**, `1.027` word ratio, **0 truncations**, **40 ms median edge timestamp drift**, **34.9× RT**.
  - 109 s monologue (30 s sliced, matching `apps/voice-identity/app.py`, `enable_cpu_mem_arena=False`): **3.40 s (32× RT)**, **1,313 MB loaded / 2,089 MB peak RSS** (down from 3,900 MB FP32; Windows total download drops from 3.08 GB to 1.29 GB).

### Required benchmark matrix on Life's real clips (plus DE/ES clips)
Before shipping any change for Windows:
1. **Accuracy (text distance & drift vs Scribe):** EN, FR, FR+EN (existing 54-clip bench) **plus** new German and Spanish test clips (FLEURS/CommonVoice or real recordings).
2. **Non-VNNI AVX2 regression test:** Verify selective-INT8 ONNX and `Q8_0` GGUF on a real non-VNNI AVX2 CPU (or QEMU/CPU-flag-restricted run) across full 2-minute and 10-minute clips to guarantee zero silent word truncation.
3. **Timestamp alignment accuracy:** Check word onset/offset alignment against `Nemotron-3-Diarization` turns (speaker disagreement %) and Hey Life wake-phrase detection.
4. **End-to-end 8 GB Windows laptop profile:** Measure peak RSS, 2-minute block latency, and `/dictate` preview latency on 4 physical CPU threads with all models loaded (`STT + Nemotron + VoxLingua107 + MECT-B2`).
