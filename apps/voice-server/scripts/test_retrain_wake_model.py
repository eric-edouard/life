#!/usr/bin/env python3
"""Synthetic unit and installed-library loader tests for apps/voice-server/scripts/retrain-wake-model.py."""

from __future__ import annotations

import importlib.util
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

SCRIPT_PATH = Path(__file__).resolve().with_name("retrain-wake-model.py")


def load_trainer_module():
    spec = importlib.util.spec_from_file_location("retrain_wake_model", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


MOD = load_trainer_module()

try:
    import numpy as np

    HAS_NUMPY = True
except Exception:
    np = None  # type: ignore[assignment]
    HAS_NUMPY = False

try:
    import torch
    from livekit.wakeword_train import data as lk_data
    from livekit.wakeword_train import encoders as lk_encoders
    from livekit.wakeword_train import loop as lk_loop

    HAS_LIVEKIT_TRAIN = True
except Exception:
    torch = None  # type: ignore[assignment]
    lk_data = None  # type: ignore[assignment]
    lk_encoders = None  # type: ignore[assignment]
    lk_loop = None  # type: ignore[assignment]
    HAS_LIVEKIT_TRAIN = False


def write_minimal_safetensors(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    header = json.dumps({"w": {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}}).encode(
        "utf-8"
    )
    path.write_bytes(struct.pack("<Q", len(header)) + header + b"\x00\x00\x00\x00")


def write_standard_encoder(root: Path) -> Path:
    std = root / "standard"
    std.mkdir(parents=True, exist_ok=True)
    (std / "config.json").write_text(
        json.dumps({"format": 1, "text_mode": "bytes", "tier": "standard", "top": 2}) + "\n",
        encoding="utf-8",
    )
    write_minimal_safetensors(std / "model.safetensors")
    return root


def write_wav_16k(path: Path, samples: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(MOD.SR)
        wf.writeframes(samples.astype(np.int16).tobytes())


def write_packed_phrase_set(
    cache_dir: Path,
    basename: str = MOD.PACKED_PHRASE_SET_NAME,
    *,
    positive_values: tuple[int, ...] = (500, 700),
    adversarial_values: tuple[int, ...] = (-300,),
    speech_values: tuple[int, ...] = (),
    clip_len: int = 8000,
) -> Path:
    cdir = cache_dir / "clipsets" / basename
    specs = {
        "adversarial": adversarial_values,
        "positive": positive_values,
        "speech": speech_values,
    }
    for cat, vals in specs.items():
        cat_dir = cdir / cat
        cat_dir.mkdir(parents=True, exist_ok=True)
        if vals:
            audio = np.concatenate([np.full(clip_len, v, dtype=np.int16) for v in vals])
            offsets = np.array([i * clip_len for i in range(len(vals))], dtype=np.int64)
            lengths = np.full(len(vals), clip_len, dtype=np.int64)
            starts = np.zeros(len(vals), dtype=np.int64)
            ends = np.full(len(vals), clip_len, dtype=np.int64)
        else:
            audio = np.zeros(0, dtype=np.int16)
            offsets = np.zeros(0, dtype=np.int64)
            lengths = np.zeros(0, dtype=np.int64)
            starts = np.zeros(0, dtype=np.int64)
            ends = np.zeros(0, dtype=np.int64)
        np.save(cat_dir / "audio.npy", audio)
        np.save(cat_dir / "offsets.npy", offsets)
        np.save(cat_dir / "lengths.npy", lengths)
        np.save(cat_dir / "starts.npy", starts)
        np.save(cat_dir / "ends.npy", ends)
    return cdir


def write_speech_npy(
    path: Path,
    total_samples: int,
    *,
    train_marker: int | None = 111,
    cal_marker: int | None = -222,
    dtype: Any = None,
    shape: tuple[int, ...] | None = None,
) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    dt = np.int16 if dtype is None else dtype
    arr_shape = (total_samples,) if shape is None else shape
    mm = np.lib.format.open_memmap(path, mode="w+", dtype=dt, shape=arr_shape)
    try:
        if len(arr_shape) == 1 and total_samples > MOD.CALIBRATION_SPEECH_SAMPLES:
            cal_start = total_samples - MOD.CALIBRATION_SPEECH_SAMPLES
            if train_marker is not None:
                mm[0] = train_marker
                mm[cal_start - 1] = train_marker
            if cal_marker is not None:
                mm[cal_start] = cal_marker
                mm[-1] = cal_marker
        elif len(arr_shape) == 1 and total_samples > 0 and train_marker is not None:
            mm[0] = train_marker
        mm.flush()
    finally:
        MOD._close_mmap(mm)
    return path


def populate_valid_cache(cache_dir: Path) -> Path:
    write_standard_encoder(cache_dir / "encoders" / MOD.encoders_release_tag())
    pools = cache_dir / "pools"
    pools.mkdir(parents=True, exist_ok=True)
    noise = np.full(MOD.CALIBRATION_SEGMENT_SAMPLES + 16, 0.05, dtype=np.float16)
    np.save(pools / "noise.npy", noise)
    rirs = np.zeros((2, 64), dtype=np.float32)
    rirs[:, 0] = 1.0
    np.save(pools / "rirs.npy", rirs)
    write_packed_phrase_set(cache_dir)
    write_speech_npy(pools / "speech.npy", MOD.MIN_BACKGROUND_SPEECH_SAMPLES)
    return cache_dir


class OfflineTrainerPrerequisitesTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="wake-offline-test-")
        self.root = Path(self._tmp.name)
        self.prev_enc_env = os.environ.pop("LIVEKIT_WAKEWORD_ENCODERS", None)

    def tearDown(self) -> None:
        if self.prev_enc_env is None:
            os.environ.pop("LIVEKIT_WAKEWORD_ENCODERS", None)
        else:
            os.environ["LIVEKIT_WAKEWORD_ENCODERS"] = self.prev_enc_env
        self._tmp.cleanup()

    @unittest.skipUnless(HAS_NUMPY, "numpy required")
    def test_evaluation_tail_outlives_the_mapped_input(self) -> None:
        path = self.root / "pendant_neg.npy"
        np.save(path, np.arange(20, dtype=np.int16))
        held = MOD.read_negative_holdout(path)
        self.assertTrue(held.flags.owndata)
        path.unlink()
        np.testing.assert_array_equal(held, np.arange(15, 20, dtype=np.int16))

    def test_absent_inputs_report_fixed_unavailable_labels(self) -> None:
        cache = self.root / "empty-cache"
        loaded, missing = MOD.load_offline_inputs(cache)
        MOD.close_offline_inputs(loaded)
        self.assertEqual(
            missing,
            [
                "encoder:standard",
                "pool:noise",
                "pool:rirs",
                "dataset:hey_life",
                "speech:background",
            ],
        )

    def test_standard_encoder_validates_without_micro_and_rejects_corrupt(self) -> None:
        cache = self.root / "enc-cache"
        enc_root = write_standard_encoder(cache / "encoders" / MOD.encoders_release_tag())
        self.assertFalse((enc_root / "micro").exists())
        self.assertEqual(MOD.validate_standard_encoder(cache), enc_root)

        # Wrong tier is rejected.
        (enc_root / "standard" / "config.json").write_text(
            json.dumps({"text_mode": "bytes", "tier": "micro", "top": 2}), encoding="utf-8"
        )
        self.assertIsNone(MOD.validate_standard_encoder(cache))

        # Restore config, corrupt safetensors header -> rejected.
        write_standard_encoder(enc_root)
        (enc_root / "standard" / "model.safetensors").write_bytes(b"not-safetensors")
        self.assertIsNone(MOD.validate_standard_encoder(cache))

    @unittest.skipUnless(HAS_NUMPY, "numpy required")
    def test_configured_inputs_pass_and_personal_audio_never_fills_gaps(self) -> None:
        cache = populate_valid_cache(self.root / "valid-cache")
        loaded, missing = MOD.load_offline_inputs(cache)
        try:
            self.assertEqual(missing, [])
            self.assertEqual(
                len(loaded["train_speech"]),
                MOD.MIN_BACKGROUND_SPEECH_SAMPLES - MOD.CALIBRATION_SPEECH_SAMPLES,
            )
            self.assertEqual(len(loaded["cal_speech"]), MOD.CALIBRATION_SPEECH_SAMPLES)
            # Exact boundary non-overlap: last training sample is 111, first calibration sample is -222.
            self.assertEqual(int(loaded["train_speech"][0]), 111)
            self.assertEqual(int(loaded["train_speech"][-1]), 111)
            self.assertEqual(int(loaded["cal_speech"][0]), -222)
            self.assertEqual(int(loaded["cal_speech"][-1]), -222)
        finally:
            MOD.close_offline_inputs(loaded)

        # Removing public speech is still rejected even when personal pendant_neg.npy exists.
        (cache / "pools" / "speech.npy").unlink()
        state_dir = self.root / "state"
        eval_dir = state_dir / "wake-eval"
        eval_dir.mkdir(parents=True, exist_ok=True)
        write_speech_npy(eval_dir / "pendant_neg.npy", MOD.MIN_BACKGROUND_SPEECH_SAMPLES)
        model = eval_dir / "models" / "active.onnx"
        model.parent.mkdir(parents=True, exist_ok=True)
        model.write_bytes(b"stub")
        prereq_missing = MOD.check_prerequisites(state_dir, model, cache_dir=cache)
        self.assertIn("speech:background", prereq_missing)

        # Empty public positive phrase set is rejected even when local train/pos WAVs exist.
        write_speech_npy(cache / "pools" / "speech.npy", MOD.MIN_BACKGROUND_SPEECH_SAMPLES)
        write_packed_phrase_set(cache, positive_values=())
        write_wav_16k(
            eval_dir / "flywheel-clips" / "train" / "pos" / "seed_1.wav",
            np.full(MOD.SR, 400, dtype=np.int16),
        )
        prereq_missing = MOD.check_prerequisites(state_dir, model, cache_dir=cache)
        self.assertIn("dataset:hey_life", prereq_missing)

    @unittest.skipUnless(HAS_NUMPY, "numpy required")
    def test_short_silent_and_invalid_inputs_are_rejected(self) -> None:
        cache = populate_valid_cache(self.root / "bad-cache")

        # 124 minutes of background speech (< 125 min) -> rejected.
        write_speech_npy(cache / "pools" / "speech.npy", 124 * MOD.CALIBRATION_SEGMENT_SAMPLES)
        self.assertIsNone(MOD.load_background_speech_splits(cache))

        # 125 minutes but silent calibration tail -> rejected.
        write_speech_npy(
            cache / "pools" / "speech.npy",
            MOD.MIN_BACKGROUND_SPEECH_SAMPLES,
            train_marker=100,
            cal_marker=None,
        )
        self.assertIsNone(MOD.load_background_speech_splits(cache))

        # 125 minutes but silent training prefix -> rejected.
        write_speech_npy(
            cache / "pools" / "speech.npy",
            MOD.MIN_BACKGROUND_SPEECH_SAMPLES,
            train_marker=None,
            cal_marker=-100,
        )
        self.assertIsNone(MOD.load_background_speech_splits(cache))

        # Wrong dtype (float32) and 2D stereo -> rejected.
        write_speech_npy(
            cache / "pools" / "speech.npy",
            MOD.MIN_BACKGROUND_SPEECH_SAMPLES,
            dtype=np.float32,
        )
        self.assertIsNone(MOD.load_background_speech_splits(cache))
        write_speech_npy(
            cache / "pools" / "speech.npy",
            MOD.MIN_BACKGROUND_SPEECH_SAMPLES,
            shape=(MOD.MIN_BACKGROUND_SPEECH_SAMPLES, 1),
        )
        self.assertIsNone(MOD.load_background_speech_splits(cache))

        # Short noise pool (exactly 60 s, must be > 60 s) and silent noise -> rejected.
        np.save(
            cache / "pools" / "noise.npy",
            np.full(MOD.CALIBRATION_SEGMENT_SAMPLES, 0.1, dtype=np.float16),
        )
        self.assertIsNone(MOD.load_noise_pool_offline(cache))
        np.save(
            cache / "pools" / "noise.npy",
            np.zeros(MOD.CALIBRATION_SEGMENT_SAMPLES + 16, dtype=np.float16),
        )
        self.assertIsNone(MOD.load_noise_pool_offline(cache))
        bad_noise = np.full(MOD.CALIBRATION_SEGMENT_SAMPLES + 16, 0.1, dtype=np.float16)
        bad_noise[10] = np.nan
        np.save(cache / "pools" / "noise.npy", bad_noise)
        self.assertIsNone(MOD.load_noise_pool_offline(cache))

        # Silent RIR row -> rejected.
        bad_rirs = np.zeros((2, 32), dtype=np.float32)
        bad_rirs[0, 0] = 1.0
        np.save(cache / "pools" / "rirs.npy", bad_rirs)
        self.assertIsNone(MOD.load_rir_pool_offline(cache))

        # Unfinished packed phrase set (missing ends.npy) and silent positives -> rejected.
        (cache / "clipsets" / MOD.PACKED_PHRASE_SET_NAME / "positive" / "ends.npy").unlink()
        self.assertIsNone(MOD.load_packed_phrase_set_offline(cache))
        write_packed_phrase_set(cache, positive_values=(0,))
        self.assertIsNone(MOD.load_packed_phrase_set_offline(cache))

    @unittest.skipUnless(HAS_NUMPY, "numpy required")
    def test_speech_split_non_overlap_and_windows_path_rejection(self) -> None:
        cache = self.root / "split-cache"
        train_slice = np.full(10_000, 123, dtype=np.int16)
        cal_slice = np.concatenate(
            [np.full(5_000, -100, dtype=np.int16), np.full(5_000, -200, dtype=np.int16)]
        )
        rng = np.random.default_rng(7)
        train_pool = MOD.LocalStreamPool(
            train_slice, cal_slice, list(MOD.LOCAL_TRAIN_SPEECH_LISTING)
        )
        cal_pool = MOD.LocalStreamPool(
            train_slice, cal_slice, list(MOD.LOCAL_CALIBRATION_SPEECH_LISTING)
        )
        for _ in range(10):
            crop = train_pool.crop(rng, 2000)
            self.assertTrue(np.all(crop == 123))
        cal0 = cal_pool.crop(rng, 5000)
        cal1 = cal_pool.crop(rng, 5000)
        self.assertTrue(np.all(cal0 == -100))
        self.assertTrue(np.all(cal1 == -200))
        with self.assertRaises(ValueError):
            train_pool.crop(rng, 20_000)  # Never zero-pads short inputs.
        with self.assertRaises(RuntimeError):
            MOD.LocalStreamPool(train_slice, cal_slice, [("openslr/librispeech_asr", "shard.parquet")])

        # Windows drive path or traversal basename is rejected without touching disk.
        self.assertIsNone(
            MOD.load_packed_phrase_set_offline(cache, r"C:\Users\owner\wake-eval\hey_life")
        )
        self.assertIsNone(MOD.load_packed_phrase_set_offline(cache, "../hey_life"))
        self.assertFalse(cache.exists())

    @unittest.skipUnless(HAS_NUMPY, "numpy required")
    def test_join_flywheel_clipsets_merges_in_memory_without_cache_writes(self) -> None:
        cache = self.root / "merge-cache"
        cdir = write_packed_phrase_set(
            cache, positive_values=(100,), adversarial_values=(-50,), clip_len=400
        )
        before = sorted(p.relative_to(cache) for p in cache.rglob("*"))
        archive_dir = self.root / "flywheel-clips"
        write_wav_16k(
            archive_dir / "train" / "pos" / "seed_1.wav",
            np.full(300, 200, dtype=np.int16),
        )
        write_wav_16k(
            archive_dir / "train" / "neg" / "fp_1.wav",
            np.full(250, -75, dtype=np.int16),
        )

        class DummyClipSet:
            def __init__(self, audio, offsets, lengths, starts, ends) -> None:
                self.audio = audio
                self.offsets = offsets
                self.lengths = lengths
                self.starts = starts
                self.ends = ends

            def __len__(self) -> int:
                return len(self.offsets)

            def clip(self, i: int):
                return self.audio[self.offsets[i] : self.offsets[i] + self.lengths[i]]

        packed = MOD.load_packed_phrase_set_offline(cache)
        assert packed is not None
        try:
            merged = MOD.join_flywheel_clipsets(packed, archive_dir, DummyClipSet)
            self.assertEqual(len(merged["positive"]), 2)
            self.assertTrue(np.all(merged["positive"].clip(0) == 100))
            self.assertTrue(np.all(merged["positive"].clip(1) == 200))
            self.assertEqual(len(merged["adversarial"]), 2)
            self.assertTrue(np.all(merged["adversarial"].clip(0) == -50))
            self.assertTrue(np.all(merged["adversarial"].clip(1) == -75))
            self.assertEqual(len(merged["speech"]), 0)
            after = sorted(p.relative_to(cache) for p in cache.rglob("*"))
            self.assertEqual(before, after)
            self.assertTrue(cdir.is_dir())
        finally:
            MOD.close_offline_inputs({"packed_phrase_set": packed})

    @unittest.skipUnless(HAS_LIVEKIT_TRAIN, "livekit.wakeword_train venv required")
    def test_live_library_dataloader_without_workers_and_blocked_resolvers(self) -> None:
        cache = self.root / "live-cache"
        enc_root = write_standard_encoder(cache / "encoders" / MOD.encoders_release_tag())
        cdir = write_packed_phrase_set(
            cache, positive_values=(321,), adversarial_values=(-111,), clip_len=8000
        )
        archive_dir = self.root / "archive"
        write_wav_16k(
            archive_dir / "train" / "pos" / "seed_1.wav",
            np.full(8000, 654, dtype=np.int16),
        )
        packed = MOD.load_packed_phrase_set_offline(cache)
        assert packed is not None
        merged = MOD.join_flywheel_clipsets(packed, archive_dir, lk_data.ClipSet)

        noise = np.full(lk_loop.W + 64, 0.05, dtype=np.float16)
        rirs = np.zeros((2, 32), dtype=np.float32)
        rirs[:, 0] = 1.0
        train_speech = np.full(lk_loop.W * 2, 777, dtype=np.int16)
        cal_speech = np.full(lk_loop.W * 2, -888, dtype=np.int16)

        tiny_cfg = lk_loop.TrainConfig(
            steps=1, n_pos=2, n_adv=1, n_speech=2, n_noise=1, workers=0, p_speed=0.0
        )

        # Confirm stock PyTorch DataLoader rejects LiveKit's worker-only prefetch_factor with num_workers=0.
        with self.assertRaises(ValueError):
            torch.utils.data.DataLoader(
                lk_loop._Stream(MOD.PACKED_PHRASE_SET_NAME, tiny_cfg),
                batch_size=None,
                num_workers=0,
                prefetch_factor=4,
            )

        before_cache = sorted(p.relative_to(cache) for p in cache.rglob("*"))
        try:
            with MOD.offline_livekit_runtime(
                enc_root, noise, rirs, merged, train_speech, cal_speech
            ):
                # 1. Encoder resolves pinned local standard dir even without micro; downloaders blocked.
                self.assertEqual(os.environ.get("LIVEKIT_WAKEWORD_ENCODERS"), str(enc_root))
                self.assertEqual(lk_encoders.encoder_dir("standard"), enc_root / "standard")
                with self.assertRaises(RuntimeError):
                    lk_encoders.download_encoders(enc_root)
                with self.assertRaises(RuntimeError):
                    lk_encoders._github_token()
                with self.assertRaises(RuntimeError):
                    lk_data._bench_sources(["mit_rir"])

                # 2. Local noise/RIR pools, joined clipsets, and speech listings stay offline.
                self.assertIs(lk_data.noise_pool(), noise)
                self.assertEqual(lk_data.rir_pool().dtype, np.float32)
                loaded_sets = lk_data.load_clipsets(MOD.PACKED_PHRASE_SET_NAME)
                self.assertEqual(len(loaded_sets["positive"]), 2)
                self.assertTrue(np.all(loaded_sets["positive"].clip(0) == 321))
                self.assertTrue(np.all(loaded_sets["positive"].clip(1) == 654))
                self.assertEqual(lk_data.negative_speech_files(), MOD.LOCAL_TRAIN_SPEECH_LISTING)
                self.assertEqual(
                    lk_loop.calibration_speech_files(), MOD.LOCAL_CALIBRATION_SPEECH_LISTING
                )

                # 3. Windows drive path passed to load_clipsets is rejected without writing/deleting.
                win_path = r"C:\Users\owner\wake-eval\hey_life"
                with self.assertRaises(ValueError):
                    lk_data.load_clipsets(win_path)

                # 4. Calibration pool draws exclusively from cal_speech (-888), never train_speech.
                cal_pool = lk_data.StreamPool(lk_loop.calibration_speech_files(), refresh_s=0)
                cal_crop = cal_pool.crop(np.random.default_rng(0), lk_loop.W)
                cal_pool.stop(join=True)
                self.assertTrue(np.all(cal_crop == -888))

                # 5. Drive installed LiveKit _Stream through patched lk_loop.DataLoader with workers=0
                #    and LiveKit's exact loop.py arguments (including prefetch_factor=4).
                dl = lk_loop.DataLoader(
                    lk_loop._Stream(MOD.PACKED_PHRASE_SET_NAME, tiny_cfg),
                    batch_size=None,
                    num_workers=tiny_cfg.workers,
                    prefetch_factor=4,
                    persistent_workers=tiny_cfg.workers > 0,
                    timeout=900 if tiny_cfg.workers > 0 else 0,
                    pin_memory=False,
                )
                x, pend, babble = next(iter(dl))
                batch = tiny_cfg.n_pos + tiny_cfg.n_adv + tiny_cfg.n_speech + tiny_cfg.n_noise
                self.assertEqual(tuple(x.shape), (batch, lk_loop.W))
                self.assertEqual(tuple(pend.shape), (batch,))
                self.assertEqual(tuple(babble.shape), (batch, lk_loop.W))
                self.assertTrue(bool((pend[: tiny_cfg.n_pos] >= 0).all()))
                self.assertTrue(bool((pend[tiny_cfg.n_pos :] == -1).all()))
                # Positive rows carry real packed/local audio, not silence.
                self.assertTrue(bool((x[: tiny_cfg.n_pos] != 0).any()))
                # Background speech rows and babble come strictly from train_speech (+777).
                speech_rows = x[
                    tiny_cfg.n_pos + tiny_cfg.n_adv : tiny_cfg.n_pos
                    + tiny_cfg.n_adv
                    + tiny_cfg.n_speech
                ]
                self.assertTrue(bool((speech_rows == 777).all()))
                self.assertTrue(bool((babble == 777).all()))

                # 6. Multi-worker DataLoader is forbidden in offline mode.
                with self.assertRaises(ValueError):
                    lk_loop.DataLoader(
                        lk_loop._Stream(MOD.PACKED_PHRASE_SET_NAME, tiny_cfg),
                        batch_size=None,
                        num_workers=2,
                        prefetch_factor=4,
                    )

            self.assertIsNone(os.environ.get("LIVEKIT_WAKEWORD_ENCODERS"))
            self.assertEqual(sorted(p.relative_to(cache) for p in cache.rglob("*")), before_cache)
            self.assertTrue(cdir.is_dir())
        finally:
            MOD.close_offline_inputs({"packed_phrase_set": packed})

    def test_onnxruntime_is_first_loaded_with_its_usage_reports_off(self) -> None:
        quieted = []
        runtime = SimpleNamespace(
            disable_telemetry_events=lambda: quieted.append(os.environ["ORT_DISABLE_TELEMETRY"])
        )
        # None: an import of it fails, so only ONNX Runtime loads here.
        others = dict.fromkeys(("numpy", "torch", "livekit", "livekit.wakeword", "livekit.wakeword_train"))
        with (
            patch.dict(sys.modules, {**others, "onnxruntime": runtime}),
            patch.object(MOD, "load_offline_inputs", return_value=({}, [])),
        ):
            missing = MOD.check_prerequisites(self.root, self.root / "none.onnx", cache_dir=self.root)
        self.assertEqual(quieted, ["1"])
        self.assertNotIn("python:onnxruntime", missing)

    def test_cli_synthetic_handoff_reports_unavailable_on_unprovisioned_home(self) -> None:
        state_dir = self.root / "handoff-state"
        home_dir = self.root / "handoff-home"
        home_dir.mkdir(parents=True, exist_ok=True)
        model = state_dir / "wake-eval" / "models" / "lk_priv_all51.onnx"
        model.parent.mkdir(parents=True, exist_ok=True)
        model.write_bytes(b"stub")

        # Seed 15 distinct independent holdout WAVs directly into archive/holdout/pos so
        # the trainer crosses holdout_collecting and reaches check_prerequisites.
        holdout_pos = state_dir / "wake-eval" / "flywheel-clips" / "holdout" / "pos"
        holdout_pos.mkdir(parents=True, exist_ok=True)
        for i in range(15):
            (holdout_pos / f"job-{i}_{2_000_000_000_000 + i * 3000}.wav").write_bytes(b"RIFF")
        manifest = self.root / "clips.json"
        manifest.write_text("[]", encoding="utf-8")

        env = {
            **os.environ,
            "HOME": str(home_dir),
            "USERPROFILE": str(home_dir),
        }
        env.pop("LIVEKIT_WAKEWORD_ENCODERS", None)
        res = subprocess.run(
            [
                sys.executable,
                str(SCRIPT_PATH),
                "--state-dir",
                str(state_dir),
                "--active-model",
                str(model),
                "--clips-manifest",
                str(manifest),
                "--threshold",
                "0.94",
                "--min-holdout",
                "15",
            ],
            capture_output=True,
            check=False,
            env=env,
            text=True,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        payload = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual(payload["status"], "unavailable")
        self.assertFalse(payload["ok"])
        for label in (
            "encoder:standard",
            "pool:noise",
            "pool:rirs",
            "dataset:hey_life",
            "speech:background",
        ):
            self.assertIn(label, payload["missing"])


if __name__ == "__main__":
    unittest.main()
