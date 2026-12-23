"""One-off: how VoxLingua107 labels short public clips, cut as the composer cuts phrases and at set lengths."""
import io, json, os, random, sys, tarfile, types, urllib.request
import librosa, numpy as np, soundfile as sf
import app

N = 70
LOCAL = ("en", "fr", "de", "es", "it", "pt")
HUB = "https://huggingface.co/datasets/"


def fleurs(name):
    url = f"{HUB}google/fleurs/resolve/main/data/{name}/audio/dev.tar.gz"
    with urllib.request.urlopen(url, timeout=120) as r, tarfile.open(fileobj=r, mode="r|gz") as tar:
        n = 0
        for m in tar:
            if m.name.endswith(".wav"):
                yield name, tar.extractfile(m).read()
                n += 1
                if n == N:
                    return


def parquet(path, label, most):
    import fsspec, pyarrow.parquet as pq

    with fsspec.open(f"{HUB}facebook/voxpopuli/resolve/main/{path}", block_size=8 << 20) as f:
        file, n = pq.ParquetFile(f), {}
        columns = ["audio"] + [c for c in ("accent",) if c in file.schema_arrow.names]
        print(file.num_row_groups, file.schema_arrow.names, flush=True)
        groups = random.Random(1).sample(range(file.num_row_groups), min(12, file.num_row_groups))
        for g in groups:
            for row in file.read_row_group(g, columns=columns).to_pylist():
                who = f"{label}{row.get('accent') or ''}"
                if n.get(who, 0) < most:
                    n[who] = n.get(who, 0) + 1
                    yield who, row["audio"]["bytes"]


def clips(source):
    if source.startswith("accented"):
        return parquet(f"en_accented/test-0000{source[-1]}-of-00002.parquet", "accented:", 10)
    return parquet("fr/test-00000-of-00001.parquet", "voxfr", N) if source == "voxfr" else fleurs(source)


def judged(models, samples):
    import torch

    vox = models.voxlingua
    with torch.inference_mode():
        p = vox.classify_batch(torch.from_numpy(samples)[None])[0][0].exp().numpy()
    codes = [vox.hparams.label_encoder.ind2lab[i].split(":")[0] for i in range(len(p))]
    top = np.argsort(-p)[:3]
    return {
        "top": [[codes[i], round(float(p[i]), 4)] for i in top],
        "local": round(float(sum(p[codes.index(c)] for c in LOCAL)), 4),
    }


app.download(("voxlingua", "parakeet"))
loaders = app._default_loaders(app.RUNTIME)
models, rng = types.SimpleNamespace(voxlingua=loaders["voxlingua"](), parakeet=loaders["parakeet"]()), random.Random(7)
with open("rows.jsonl", "w") as out:
    for source in sys.argv[1:]:
        try:
            for i, (who, data) in enumerate(clips(source)):
                x, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
                x = librosa.resample(x.mean(axis=1), orig_sr=rate, target_sr=app.SAMPLE_RATE).astype(np.float32)
                x, _ = librosa.effects.trim(x, top_db=35)
                x = np.ascontiguousarray(x[: 25 * app.SAMPLE_RATE])
                seconds = len(x) / app.SAMPLE_RATE
                words = app.words_of(models.parakeet.tokens(x))
                room = np.random.default_rng(i).normal(size=len(x)).astype(np.float32)
                noisy = x + room * float(np.sqrt((x**2).mean())) * 10 ** (-12 / 20)

                def write(kind, a, b, audio):
                    part = audio[int(a * app.SAMPLE_RATE) : int(b * app.SAMPLE_RATE)]
                    if len(part) < app.SAMPLE_RATE:
                        return
                    said = [w for w in words if a <= w["start"] < b]
                    row = {"who": who, "clip": i, "kind": kind, "seconds": round(b - a, 2), "words": len(said)}
                    out.write(json.dumps({**row, **judged(models, np.ascontiguousarray(part))}) + "\n")

                for a, b in app.phrases_of(x, words, 0.0, seconds):
                    write("phrase", a, b, x)
                for length in (1.5, 2, 3, 4, 6, 8):
                    if seconds >= length:
                        a = rng.uniform(0, seconds - length)
                        write("cut", a, a + length, x)
                        write("noisy", a, a + length, noisy)
                out.flush()
            print(source, "done", flush=True)
        except Exception as e:
            print(source, "failed", repr(e), flush=True)
