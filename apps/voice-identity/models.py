"""Model downloading, loading, idle unloading, memory signals, and Parakeet runtimes."""

from __future__ import annotations

import ctypes
import functools
import gc
import os
import subprocess
import sys
import time
from pathlib import Path

import state


def model_path(name: str) -> str:
    return os.path.join(state.MODEL_DIR, state.PARAKEET_FOLDER if name == "parakeet" else name)


def provenance(name: str) -> str:
    repo, revision, _ = state.MODELS[name]
    return f"{repo}@{revision}"


def speaker_pin() -> tuple[str, str]:
    """The speaker model as samples name it: its weights file, and their revision with the code's commit
    (the features are computed by that code, so a new commit is a new model)."""
    repo, revision, (file,) = state.MODELS["mect-b2"]
    return f"{repo}/{file}", f"{revision}+{state.ANTSPEAKER[1]}"


def antspeaker_path() -> str:
    return os.path.join(model_path("mect-b2"), f"AntSpeaker-{state.ANTSPEAKER[1]}")


def download(names=None):
    import tarfile
    import tempfile
    import urllib.request

    from huggingface_hub import snapshot_download

    target = tuple(state.MODELS) if names is None else names
    for name in target:
        repo, revision, files = state.MODELS[name]
        snapshot_download(repo, revision=revision, local_dir=model_path(name), allow_patterns=files)
    if "mect-b2" in target and not os.path.exists(antspeaker_path()):
        repo, commit = state.ANTSPEAKER
        with urllib.request.urlopen(f"https://github.com/{repo}/archive/{commit}.tar.gz", timeout=120) as archive:
            # The archive's one folder is AntSpeaker-<commit>; renamed into place, so a cut download is fetched again.
            with tempfile.TemporaryDirectory(dir=model_path("mect-b2")) as part:
                tarfile.open(fileobj=archive, mode="r|gz").extractall(part, filter="data")
                os.rename(os.path.join(part, os.path.basename(antspeaker_path())), antspeaker_path())


def speaker_model():
    """MECT-B2 (AntSpeaker): 16 kHz samples to an embedding tensor. The one loader: the voice bench and
    a one-off run elsewhere use it, so every vector comes from the same code."""
    import torch

    ant_path = antspeaker_path()
    if ant_path not in sys.path:
        sys.path.insert(0, ant_path)
    import antspeaker.models  # noqa: F401  (registers the models)
    import torchaudio.compliance.kaldi as kaldi
    from antspeaker.utils.registry import create_model

    path = os.path.join(model_path("mect-b2"), state.MODELS["mect-b2"][2][0])
    config = torch.load(path, map_location="cpu")["config"]
    feature = config["feature"]
    model, _ = create_model(config["model"]).load_model(path)
    model.eval()

    def embed(samples):
        fbank = kaldi.fbank(
            torch.from_numpy(samples)[None] * (1 << 15),
            num_mel_bins=feature["num_mel_bins"],
            frame_length=feature["frame_length"],
            frame_shift=feature["frame_shift"],
            dither=0.0,
            energy_floor=0.0,
            window_type="hamming",
            sample_frequency=feature["sampling_rate"],
        )
        return model(fbank[None].transpose(-1, -2))[0]

    return embed


def _ensure_torch_threads():
    if state._torch_threads_set:
        return
    with state._torch_threads_lock:
        if not state._torch_threads_set:
            import torch

            if state.TORCH_THREADS:
                torch.set_num_threads(state.TORCH_THREADS)
            state._torch_threads_set = True


def _clear_mlx_cache():
    try:
        import mlx.core as mx
    except ImportError:
        return
    mx.clear_cache()


def _touch(models, name: str):
    touch = getattr(models, "touch", None)
    if touch is not None:
        touch(name)


def _default_loaders(runtime: str):
    def load_speaker():
        _ensure_torch_threads()
        return speaker_model()

    def load_voxlingua():
        from speechbrain.inference.classifiers import EncoderClassifier as Classifier
        from speechbrain.utils.fetching import FetchConfig, LocalStrategy

        _ensure_torch_threads()
        # The pinned YAML otherwise points back to the Hub. Read label_encoder.txt in place,
        # without requiring a writable model folder or Windows symlink privileges.
        folder = Path(model_path("voxlingua")).absolute().as_posix()
        classifier = Classifier.from_hparams(
            folder,
            overrides={"pretrained_path": folder},
            local_strategy=LocalStrategy.NO_LINK,
            fetch_config=FetchConfig(allow_network=False),
            run_opts={"device": "cpu"},
        )
        # SpeechBrain silently accepts a missing or unreadable label file. Reject an
        # incomplete installation at startup, before a recording needs language scores.
        if len(classifier.hparams.label_encoder.ind2lab) != classifier.hparams.out_n_neurons:
            raise RuntimeError("Missing or incomplete VoxLingua label_encoder.txt")
        return classifier

    def load_nemotron():
        from transformers import AutoModelForAudioFrameClassification, AutoProcessor

        _ensure_torch_threads()
        return (
            AutoProcessor.from_pretrained(model_path("nemotron"), local_files_only=True),
            AutoModelForAudioFrameClassification.from_pretrained(
                model_path("nemotron"), local_files_only=True
            ).eval(),
        )

    def load_parakeet():
        return PARAKEETS[runtime](model_path("parakeet"))

    return {
        "speaker": load_speaker,
        "voxlingua": load_voxlingua,
        "nemotron": load_nemotron,
        "parakeet": load_parakeet,
    }


def note_dictation():
    """Composer dictation is in use: its models stay loaded."""
    try:
        Path(state.DICTATED_AT).touch()
    except OSError:
        pass  # only a slower first dictation after an idle stretch


def dictates_lately() -> bool:
    try:
        return time.time() - os.path.getmtime(state.DICTATED_AT) < state.DICTATION_WARM_SECONDS
    except OSError:
        return False


@functools.cache
def _memory_signal():
    """A call, with no child process, that returns the operating system's own word on whether memory is short."""
    if sys.platform == "darwin":
        sysctlbyname = ctypes.CDLL(None).sysctlbyname

        def pressure() -> bool:
            # 1 normal, 2 warning, 4 critical.
            level, size = ctypes.c_int(), ctypes.c_size_t(ctypes.sizeof(ctypes.c_int))
            name = b"kern.memorystatus_vm_pressure_level"
            read = sysctlbyname(name, ctypes.byref(level), ctypes.byref(size), None, ctypes.c_size_t(0))
            return read == 0 and level.value > 1

        return pressure
    if sys.platform == "win32":
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32")
        create = kernel32.CreateMemoryResourceNotification
        create.argtypes, create.restype = [ctypes.c_int], wintypes.HANDLE
        query = kernel32.QueryMemoryResourceNotification
        query.argtypes, query.restype = [wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL)], wintypes.BOOL
        notification = create(0)  # LowMemoryResourceNotification, kept for the life of the process

        def signaled() -> bool:
            low = wintypes.BOOL()
            return bool(notification and query(notification, ctypes.byref(low)) and low.value)

        return signaled
    return lambda: False


def short_of_memory() -> bool:
    """The computer says memory is short. A signal that can't be read says it isn't."""
    try:
        return _memory_signal()()
    except Exception:  # never stops the reaper or the ready loop
        return False


class Models:
    """Every model, loaded at startup for self-check, unloaded after idle stretches, and reloaded on demand."""

    def __init__(self, *, loaders=None, runtime: str | None = None, eager: bool = True, locks=None):
        self._runtime = state.RUNTIME if runtime is None else runtime
        self._loaders = _default_loaders(self._runtime) if loaders is None else loaders
        self._locks = state.SLOT_LOCKS if locks is None else locks
        self._slots: dict[str, object] = {}
        self._last_used: dict[str, float] = {}
        if eager:
            for name in self._locks:
                self._get(name)

    def _get(self, name: str):
        with self._locks[name]:
            value = self._slots.get(name)
            if value is None:
                value = self._loaders[name]()
                self._slots[name] = value
            self._last_used[name] = time.monotonic()
            return value

    def touch(self, name: str):
        with self._locks[name]:
            if name in self._slots:
                self._last_used[name] = time.monotonic()

    @property
    def speaker(self):
        return self._get("speaker")

    @property
    def voxlingua(self):
        return self._get("voxlingua")

    @property
    def processor(self):
        return self._get("nemotron")[0]

    @property
    def nemotron(self):
        return self._get("nemotron")[1]

    @property
    def parakeet(self):
        return self._get("parakeet")

    def warm(self):
        """Loads what an idle stretch unloaded, one model at a time under its own lock alone: a dictation meanwhile waits
        at most for a model it needs itself. Parakeet first: the live words need it soonest."""
        for name in ("parakeet", "nemotron", "speaker", "voxlingua"):
            self._get(name)

    def loaded_names(self) -> set[str]:
        return set(self._slots)

    def unload_idle(self, *, now: float | None = None, idle_seconds: float | None = None) -> list[str]:
        """Drops models unused for `idle_seconds`, skipping any slot currently held by an active call."""
        timeout = state.IDLE_UNLOAD_SECONDS if idle_seconds is None else idle_seconds
        if timeout <= 0:
            return []
        at = time.monotonic() if now is None else now
        unloaded: list[str] = []
        warm = state.DICTATION_MODELS if dictates_lately() and not short_of_memory() else ()
        for name, lock in self._locks.items():
            if name in warm:
                continue
            if not lock.acquire(blocking=False):
                continue
            try:
                if name in self._slots and at - self._last_used.get(name, at) >= timeout:
                    del self._slots[name]
                    self._last_used.pop(name, None)
                    unloaded.append(name)
            finally:
                lock.release()
        if unloaded:
            gc.collect()
            if "parakeet" in unloaded and self._runtime == "mlx":
                _clear_mlx_cache()
            _trim_process_memory()
        return unloaded

    def last_used(self) -> float:
        """When a loaded model last worked, on the monotonic clock; 0 when none is loaded."""
        return max(list(self._last_used.values()), default=0.0)

    def stay_ready(self):
        """Keeps a loaded Parakeet's GPU memory resident while composer dictation is in use and memory isn't short. A
        busy one needs nothing."""
        lock = self._locks.get("parakeet")
        if lock is None or not dictates_lately() or short_of_memory() or not lock.acquire(blocking=False):
            return
        try:
            stay = getattr(self._slots.get("parakeet"), "stay_ready", None)
            if stay is not None:
                stay()
        finally:
            lock.release()


def load_onnxruntime():
    """ONNX Runtime with its usage reports to Microsoft off. Before anything else imports it: the Linux build sends them
    itself, over HTTPS, and reads the variable as it loads; the Windows build hands them to Windows, which can turn
    them back on after the call (SECURITY.md)."""
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    import onnxruntime

    onnxruntime.disable_telemetry_events()
    return onnxruntime


class OnnxParakeet:
    def __init__(self, path: str, quantization: str | None = None):
        onnxruntime = load_onnxruntime()
        import onnx_asr

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = state.THREADS
        options.inter_op_num_threads = 1
        # Disable the CPU arena so peak inference buffers are released immediately instead of growing across slices.
        options.enable_cpu_mem_arena = False
        quant = state.PARAKEET_QUANTIZATION if quantization is None else quantization
        self.model = onnx_asr.load_model(
            "nemo-parakeet-tdt-0.6b-v3",
            path,
            providers=["CPUExecutionProvider"],
            sess_options=options,
            **({} if quant is None else {"quantization": quant}),
        ).with_timestamps()

    def tokens(self, samples) -> list[tuple[str, float, float]]:
        heard = self.model.recognize(samples, sample_rate=state.SAMPLE_RATE)
        starts = list(heard.timestamps or [])
        ends = starts[1:] + [len(samples) / state.SAMPLE_RATE]
        return [
            (piece.replace("▁", " "), start, min(end, start + state.TOKEN_MAX_SECONDS))
            for piece, start, end in zip(heard.tokens or [], starts, ends)
        ]


# Room beside the model for a short request's own buffers.
MLX_WIRED_SPARE_BYTES = 256 * 1024 * 1024


class MlxParakeet:
    def __init__(self, path: str):
        import mlx.core as mx
        from mlx_audio.stt.utils import load_model

        self.model = load_model(path)
        # Its memory may stay resident, and does while `stay_ready` runs. Neither is enough alone.
        limit = mx.get_active_memory() + MLX_WIRED_SPARE_BYTES
        mx.set_wired_limit(min(limit, mx.device_info()["max_recommended_working_set_size"]))

    def stay_ready(self):
        import mlx.core as mx

        mx.eval(mx.array(1.0) + 1.0)

    def tokens(self, samples) -> list[tuple[str, float, float]]:
        import mlx.core as mx

        heard = self.model.generate(mx.array(samples), chunk_duration=state.PARAKEET_CHUNK_SECONDS)
        # MLX keeps the GPU buffers a block used for the next one: 17 GB after a backlog on a 32 GB Mac.
        mx.clear_cache()
        return [(t.text, t.start, t.end) for s in heard.sentences for t in s.tokens]


PARAKEETS = {"onnx": OnnxParakeet, "mlx": MlxParakeet}


def _trim_process_memory() -> None:
    """Hands freed heap pages back to the OS, after models unload or work ends."""
    if sys.platform == "darwin":
        try:
            libsystem = ctypes.CDLL(None)
            libsystem.malloc_zone_pressure_relief.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
            libsystem.malloc_zone_pressure_relief.restype = ctypes.c_size_t
            libsystem.malloc_zone_pressure_relief(None, 0)
            # macOS 27 answers that with nothing and keeps the last big buffers it freed, up to 1 GB here. That cache
            # holds a bounded number: untouched blocks (no memory of their own) push the used ones out.
            libsystem.malloc.argtypes, libsystem.malloc.restype = [ctypes.c_size_t], ctypes.c_void_p
            libsystem.free.argtypes, libsystem.free.restype = [ctypes.c_void_p], None
            for block in [libsystem.malloc(4 << 20) for _ in range(64)]:
                libsystem.free(block)
        except Exception:
            pass
        return
    if sys.platform != "win32":
        return
    try:
        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.SetProcessWorkingSetSize(
            kernel32.GetCurrentProcess(), ctypes.c_size_t(-1), ctypes.c_size_t(-1)
        )
    except Exception:
        pass


def _run_subprocess_self_check() -> None:
    kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
    subprocess.run([sys.executable, str(Path(__file__).with_name("app.py")), "self-check"], check=True, **kwargs)


def startup_models(
    *,
    idle_seconds: float | None = None,
    run_self_check=None,
    make_models=None,
    check_in_process=None,
):
    """Runs the startup self-check and returns the server's Models. When idle unloading is enabled,
    runs self-check in a short-lived child process so the OS reclaims weights and C++/ONNX arenas
    immediately instead of pinning GBs for IDLE_UNLOAD_SECONDS and retaining fragmented heap."""
    timeout = state.IDLE_UNLOAD_SECONDS if idle_seconds is None else idle_seconds
    factory = Models if make_models is None else make_models
    if timeout > 0:
        (run_self_check or _run_subprocess_self_check)()
        return factory(eager=False)
    models = factory(eager=True)
    if check_in_process is None:
        import check

        checker = check.self_check
    else:
        checker = check_in_process
    checker(models)
    return models
