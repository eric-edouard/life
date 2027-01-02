import { createWriteStream, existsSync, lstatSync, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { MIN, SECOND } from "./clock";
import { sha256Of } from "./hash";
import { execOk } from "./proc";

// What Life downloads from the internet at a fixed version, checked against its sha256 before it is used: the build
// scripts' tools, the describer's model files and iMessage automation's tool.

export interface Pin {
  sha256: string;
  url: string;
}

/** llama.cpp's server, from its release, which Life.app bundles (the embedder and the describer). */
export const llamaRelease = (arch: "amd64" | "arm64"): Pin => ({
  sha256:
    arch === "arm64"
      ? "4f5b8de12e0b9516658ca6a5764c6ffb3d7c659c3dd538556b1413c7b4050662"
      : "c8094268b6bf62f4998f0e45656fd9f5e2d4afb6b1cd0044d761db64be1dd47d",
  url: `https://github.com/ggml-org/llama.cpp/releases/download/b12110/llama-b12110-bin-macos-${arch === "arm64" ? "arm64" : "x64"}.tar.gz`,
});

/** restic, voice's backups (Life.app's `Helpers/restic`), from its release. */
export const resticRelease = (arch: "amd64" | "arm64"): Pin => ({
  sha256:
    arch === "arm64"
      ? "7be0a144ccc377880f294204aa271d76e4b79554b42a751151d425ce6ebac143"
      : "c38d579622cf602f665234c5a8c315030b6cf70656028fe6dc29a786b60e5f35",
  url: `https://github.com/restic/restic/releases/download/v0.19.1/restic_0.19.1_darwin_${arch}.bz2`,
});

/** uv, speaker recognition's install (Life.app's `Helpers/uv`), from its release; the archive holds `uv-<triple>/uv`. */
export const uvRelease = (arch: "amd64" | "arm64"): Pin => ({
  sha256:
    arch === "arm64"
      ? "0c4346de7abdb49495b393b9ec809fe387aa43e586be20fecb972216c1e71732"
      : "4fa82e37cb94767661f532b001e470b67a186c7260e305bd84ddb78fd545c0b6",
  url: `https://github.com/astral-sh/uv/releases/download/0.12.24/uv-${arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin.tar.gz`,
});

/**
 * Every uv call's Python: only uv's own downloaded build, never one of the system's. Without it uv probes
 * `/usr/bin/python3`, and on a Mac without the command line tools that stub opens macOS's "install developer tools"
 * prompt. Speaker recognition's install (`identityEnvOf`) and the bridges' homeserver (`homeserverInstallStepsOf`).
 */
export const UV_MANAGED_PYTHON_ENV = {
  UV_PYTHON_PREFERENCE: "only-managed",
} as const;

/** gog (his Google accounts, Calendar, Contacts, Gmail send, Tasks; `core/gog.ts`), MIT: the Mac app builds it from its source at this release's commit (`scripts/packaging/bundled-tools.ts`). */
export const GOG_VERSION = "0.48.0";
export const GOG_SOURCE = {
  commit: "f939ed37151af5b789ac08b98339fe8ddf880b09",
  url: "https://github.com/steipete/gogcli",
};

/** imessage-cli (MIT, beeper/platform-imessage), iMessage automation's tool (`sources/imessage/imessage-app.ts`), from its release: downloaded once when he turns the automation on; the archive holds `imessage-cli`. */
export const IMESSAGE_CLI_VERSION = "0.26.6";
export const IMESSAGE_CLI: Pin = {
  sha256: "a15771d3af07ebb37f80620e96212d36ade472dc32582bdba50cbc75b8c61a90",
  url: `https://github.com/beeper/platform-imessage/releases/download/v${IMESSAGE_CLI_VERSION}/imessage-cli-${IMESSAGE_CLI_VERSION}-macos-universal.tar.gz`,
};

/** git's source (GPL v2), which `scripts/packaging/bundled-tools.ts` builds: macOS has no real git until the developer tools are installed (#1515). */
export const GIT_VERSION = "2.56.1";
export const GIT_SOURCE: Pin = {
  sha256: "f0b0bf89264b9bd2e1c640363e7529643989da76281600473c50745cd34a607f",
  url: `https://cdn.kernel.org/pub/software/scm/git/git-${GIT_VERSION}.tar.xz`,
};

/**
 * ffmpeg's source (LGPL v2.1, with Opus, BSD), which `scripts/packaging/bundled-tools.ts` builds: no Mac or PC has it, and
 * without it a voice note that isn't Ogg goes unheard and a chat's videos have no picture.
 */
export const FFMPEG_VERSION = "9.1";
export const FFMPEG_SOURCE: Pin = {
  sha256: "1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433",
  url: `https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz`,
};
export const OPUS_VERSION = "1.6.1";
export const OPUS_SOURCE: Pin = {
  sha256: "6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1",
  url: `https://downloads.xiph.org/releases/opus/opus-${OPUS_VERSION}.tar.gz`,
};

/**
 * Poppler, which reads PDFs (GPL v2 or v3), and ImageMagick, which changes pictures, with the libraries they are made of:
 * sources `scripts/packaging/picture-pdf-tools.ts` builds. They open files from strangers, so `check-bridge-pins.ts` says
 * every Monday which fell behind (`monitored`, its number on release-monitoring.org).
 */
export const PICTURE_PDF_SOURCES = {
  fontconfig: {
    license: "MIT",
    monitored: 827,
    sha256: "726aa8ef573c08ae3a721ed537dea45070bd23f531b369a5b65034f4e3553227",
    url: "https://gitlab.freedesktop.org/api/v4/projects/890/packages/generic/fontconfig/2.19.0/fontconfig-2.19.0.tar.xz",
    version: "2.19.0",
  },
  freetype: {
    license: "FreeType Project License",
    monitored: 854,
    sha256: "87c7f1f8699b91e89f773f7dcfa505b044e1dae67f62a55d4e29c3afdcac4fb8",
    url: "https://github.com/freetype/freetype/archive/refs/tags/VER-2-15-0.tar.gz",
    version: "2.15.0",
  },
  imagemagick: {
    license: "ImageMagick License",
    monitored: 328_484,
    sha256: "d768bbb8f7ff49a9c02fdeae4e04e5497073c4b81ade2c1101044701b32f9c77",
    url: "https://github.com/ImageMagick/ImageMagick/releases/download/7.1.2-39/ImageMagick-7.1.2-39.tar.xz",
    version: "7.1.2-39",
  },
  jpeg: {
    license: "IJG and BSD",
    monitored: 1648,
    sha256: "6d47c2b56790451c118a7a5d6a905c7a0f0ca51ba7adeaf5321f576d95ed385a",
    url: "https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.2.2/libjpeg-turbo-3.2.2.tar.gz",
    version: "3.2.2",
  },
  openjpeg: {
    license: "BSD",
    monitored: 2550,
    sha256: "a695fbe19c0165f295a8531b1e4e855cd94d0875d2f88ec4b61080677e27188a",
    url: "https://github.com/uclouvain/openjpeg/archive/refs/tags/v2.5.4.tar.gz",
    version: "2.5.4",
  },
  png: {
    license: "libpng License",
    monitored: 1705,
    sha256: "2540302a1844ad2b2b501977abecfa850f265f97b78f065a712ab4074a89f5b5",
    url: "https://github.com/pnggroup/libpng/archive/refs/tags/v1.6.59.tar.gz",
    version: "1.6.59",
  },
  poppler: {
    license: "GPL v2 or v3",
    monitored: 3686,
    sha256: "1c15f3b4ce790e30bc3c4d32d98efb068a4d48701820ea377d257ced083be024",
    url: "https://poppler.freedesktop.org/poppler-26.12.0.tar.xz",
    version: "26.12.0",
  },
  popplerData: {
    license: "GPL v2, and Adobe's own",
    monitored: 3687,
    sha256: "c835b640a40ce357e1b83666aabd95edffa24ddddd49b8daff63adb851cdab74",
    url: "https://poppler.freedesktop.org/poppler-data-0.4.12.tar.gz",
    version: "0.4.12",
  },
  webp: {
    license: "BSD",
    monitored: 1761,
    sha256: "93a852c2b3efafee3723efd4636de855b46f9fe1efddd607e1f42f60fc8f2136",
    url: "https://github.com/webmproject/libwebp/archive/refs/tags/v1.6.0.tar.gz",
    version: "1.6.0",
  },
  zlib: {
    license: "zlib License",
    monitored: 5303,
    sha256: "4f11c512053d7bab8d9e9b89bde3575add3e4c50a383b42ef6cb837035fc5a7c",
    url: "https://github.com/madler/zlib/releases/download/v1.4/zlib-1.4.tar.xz",
    version: "1.4",
  },
} as const satisfies Record<
  string,
  Pin & { license: string; monitored: number; version: string }
>;
/** ImageMagick for Windows (x64), its makers' own build of the same version: one `magick.exe` with its libraries inside. */
export const IMAGEMAGICK_WINDOWS: Pin = {
  sha256: "5b7190371cac57d7670bab39b2b7b346149e918e86462519fcc0f1e1f917a895",
  url: `https://github.com/ImageMagick/ImageMagick/releases/download/${PICTURE_PDF_SOURCES.imagemagick.version}/ImageMagick-${PICTURE_PDF_SOURCES.imagemagick.version}-portable-Q16-HDRI-x64.7z`,
};

/** Synapse, the bridges' homeserver (AGPL v3): PyPI has no macOS build of it, so `scripts/packaging/bundled-tools.ts` builds this source's wheel into Life.app, which `homeserverInstallStepsOf` installs. */
export const SYNAPSE_VERSION = "1.164.1";
export const SYNAPSE_SOURCE: Pin = {
  sha256: "79f8591768221ab649bedd0ec700e27f76409efe226a1889619ce4fe2831c5fa",
  url: `https://files.pythonhosted.org/packages/4d/1b/019ea6394bcbb1f3faea2c71b1b06d9f0a129b971c8f6b87fb1a642c72d8/matrix_synapse-${SYNAPSE_VERSION}.tar.gz`,
};

const RUST = "https://static.rust-lang.org/dist/2026-11-27";
const RUST_FOR = "1.100.1-aarch64-apple-darwin.tar.xz";
/** What builds Synapse's wheel, on Apple silicon: Rust's compiler, its standard library and cargo, one folder once unpacked over each other. A build Mac needs no Rust of its own. */
export const RUST_PARTS: Pin[] = [
  {
    sha256: "48a4996564c1abca4cc127fb6c4a074fa3f30a5a4e28541352410507dd994201",
    url: `${RUST}/rustc-${RUST_FOR}`,
  },
  {
    sha256: "8095a1b29a4ea8cc9233515a47aacc7708c2ff79a5b9b914242ce4dff1627b84",
    url: `${RUST}/rust-std-${RUST_FOR}`,
  },
  {
    sha256: "cac3f5071773bce283547d7077c6503762d416f30eaf6cfdb0fca7664bd1887f",
    url: `${RUST}/cargo-${RUST_FOR}`,
  },
];

/** maturin, the build tool Synapse's source names, from its release; the archive holds `maturin`. */
export const MATURIN: Pin = {
  sha256: "ea063dc09343cac432e343693459190342cd2e4bd8c4ddb404fa8cf3225295d9",
  url: "https://github.com/PyO3/maturin/releases/download/v1.17.0/maturin-aarch64-apple-darwin.tar.gz",
};

/** Synapse on Windows: the same source with Life's patch (`scripts/packaging/windows-synapse.ts`), so its version says so. */
export const SYNAPSE_WINDOWS_VERSION = `${SYNAPSE_VERSION}+life.1`;

const RUST_FOR_WINDOWS = "1.100.1-x86_64-pc-windows-msvc.tar.xz";
/** `RUST_PARTS` for Windows (x64). */
export const RUST_WINDOWS_PARTS: Pin[] = [
  {
    sha256: "89d7f3846c892f5c025dfbb8b9a0291895cf51c80441b9e9e4a1139b7218ea6c",
    url: `${RUST}/rustc-${RUST_FOR_WINDOWS}`,
  },
  {
    sha256: "d0c5ef973943cc926f5d57716ffbaec82f94f30557da4607a668ba9b09b922a6",
    url: `${RUST}/rust-std-${RUST_FOR_WINDOWS}`,
  },
  {
    sha256: "2b11b1e1838b7a4725d3a1c9a8ada9224725a288a7aefaa2f63a172f2428fc1c",
    url: `${RUST}/cargo-${RUST_FOR_WINDOWS}`,
  },
];

/** `MATURIN` for Windows (x64); the archive holds `maturin.exe`. */
export const MATURIN_WINDOWS: Pin = {
  sha256: "a64caafd9e0426b406ac341cc00fc0d65b90dca2953eec7e613d912ee0bcdce9",
  url: "https://github.com/PyO3/maturin/releases/download/v1.17.0/maturin-x86_64-pc-windows-msvc.zip",
};

/** restic on Windows (x64), from its release: a zip holding `restic.exe`. */
export const RESTIC_WINDOWS: Pin = {
  sha256: "da948ad707ed690426473aaba2046cd61f8f90f6f0e7dab6be0d5796531de67d",
  url: "https://github.com/restic/restic/releases/download/v0.19.1/restic_0.19.1_windows_amd64.zip",
};

/** gog on Windows (x64), from its release, the same version as the Mac's: a zip holding `gog.exe`. */
export const GOG_WINDOWS: Pin = {
  sha256: "8c506b4350543545b47f528c1c35fa288b49e37292cf7d694660cf93c79703ba",
  url: `https://github.com/steipete/gogcli/releases/download/v${GOG_VERSION}/gogcli_${GOG_VERSION}_windows_amd64.zip`,
};

/** Git for Windows (x64), which `scripts/packaging/windows.ts` unpacks and prunes: Windows has neither git nor Git Bash (`bash.exe` and `cygpath.exe`, required by Claude Code) until installed. */
export const GIT_WINDOWS: Pin = {
  sha256: "d7d89e69855f00e73d957b513c49538a420c465c84b9d212cf1add400eecdf54",
  url: `https://github.com/git-for-windows/git/releases/download/v${GIT_VERSION}.windows.1/Git-${GIT_VERSION}-64-bit.tar.bz2`,
};

/** ffmpeg for Windows (x64, LGPL), the same release line as the Mac's: a zip holding `bin/ffmpeg.exe` and its DLLs. A month's last build, which its publisher keeps. */
export const FFMPEG_WINDOWS: Pin = {
  sha256: "6a8af335105d39a89a4314b03d913e5e2d37a54301ba3c88e9d4a02b04fdced7",
  url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-win64-lgpl-shared-9.1.zip",
};

/** llama.cpp's server for Windows (x64 CPU), from the same release as the Mac's: a zip holding `llama-server.exe` and its DLLs. */
export const LLAMA_WINDOWS: Pin = {
  sha256: "98901e327c252875accaf2d1bf364e10e868843b0b63468baad1aa945cdc5da2",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b12110/llama-b12110-bin-win-cpu-x64.zip",
};

const LLAMA_WINDOWS_EXACT: Record<string, true> = {
  "ggml-base.dll": true,
  "ggml.dll": true,
  "libomp.dll": true,
  "llama-common.dll": true,
  "llama-server-impl.dll": true,
  "llama-server.exe": true,
  "llama.dll": true,
  "mtmd.dll": true,
};

/** Whether an unpacked file from `LLAMA_WINDOWS` is `llama-server.exe` or a runtime DLL it loads from beside it. */
export const isWindowsLlamaRuntimeFile = (name: string): boolean =>
  Object.hasOwn(LLAMA_WINDOWS_EXACT, name) ||
  (name.startsWith("ggml-cpu-") && name.endsWith(".dll"));

/** What the bundles keep of the release: the server and the libraries it loads from beside it (@loader_path). */
const LLAMA_LOADED = [
  "llama-server",
  "LICENSE",
  "libllama-server-impl.dylib",
  "libllama-common*",
  "libmtmd*",
  "libllama.*",
  "libggml*",
];

/**
 * llama.cpp's server for this Mac's architecture in `dest`, with the libraries it loads from beside it, each signed
 * by `sign` (the release links its versioned libraries by name: the files are signed, not the links), and its licence
 * at `license`, outside the code folder a signed app refuses non-code files in. The release is downloaded into `cache`.
 */
export async function bundleLlama(
  dest: string,
  license: string,
  cache: string,
  sign: (file: string) => Promise<unknown>
) {
  const pin = llamaRelease(process.arch === "arm64" ? "arm64" : "amd64");
  await mkdir(dest, { recursive: true });
  await execOk([
    ...["tar", "-xzf", await cachedDownload(pin, cache)],
    ...["-C", dest, "--strip-components", "1"],
    ...LLAMA_LOADED.flatMap((f) => ["--include", `*/${f}`]),
  ]);
  await mkdir(dirname(license), { recursive: true });
  await rename(join(dest, "LICENSE"), license);
  const libraries = [...new Bun.Glob("*.dylib").scanSync(dest)].filter(
    (f) => !lstatSync(join(dest, f)).isSymbolicLink()
  );
  await Promise.all(libraries.map((file) => sign(join(dest, file))));
  await sign(join(dest, "llama-server"));
}

/** A download that gives no bytes for this long is cut and tried again from where it stopped. */
const STALL = 2 * MIN;
const ATTEMPTS = 4;
/**
 * The wait before each new try when the server says it is busy (429 or 5xx). 28 Dec 2026: GitHub's 429 on one source
 * archive failed at once and cost 1.6.0's checks a rerun.
 */
const BUSY_WAITS = [5 * SECOND, 20 * SECOND, MIN];

class BusyError extends Error {}

/** One try: the bytes from where `part` stops, appended to it. */
async function fetchPart(pin: Pin, part: string) {
  const have = existsSync(part) ? statSync(part).size : 0;
  const cut = new AbortController();
  let timer: Timer | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => cut.abort(), STALL);
  };
  alive();
  try {
    const res = await fetch(pin.url, {
      headers: have ? { range: `bytes=${have}-` } : {},
      signal: cut.signal,
    });
    // 416: the part already holds the whole file.
    if (res.status === 416) {
      return;
    }
    if (!(res.ok && res.body)) {
      const why = `${pin.url}: ${res.status}`;
      throw res.status === 429 || res.status >= 500
        ? new BusyError(why)
        : new Error(why);
    }
    await pipeline(
      Readable.from(res.body),
      async function* hashChunks(chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          alive();
          yield chunk;
        }
      },
      createWriteStream(part, { flags: res.status === 206 ? "a" : "w" })
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `pin` as `file`, downloaded once. The bytes go to `file.part` (a cut or stalled download resumes from there, up to
 * four tries, after a wait when the server is busy), and `file` exists only once they match the pin's sha256. An existing file is hashed again and fetched
 * anew when it differs: a build cache restored from GitHub is trusted for its bytes, never its path. Streamed: a
 * multi-gigabyte model is never in memory.
 */
export async function download(
  pin: Pin,
  file: string,
  busyWaits: number[] = BUSY_WAITS
) {
  if (existsSync(file)) {
    if ((await sha256Of(file)) === pin.sha256) {
      return file;
    }
    await rm(file);
  }
  await mkdir(dirname(file), { recursive: true });
  const part = `${file}.part`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fetchPart(pin, part);
      break;
    } catch (e) {
      if (attempt === ATTEMPTS) {
        throw e;
      }
      if (e instanceof BusyError) {
        await Bun.sleep(busyWaits[attempt - 1] ?? 0);
      }
    }
  }
  const sum = await sha256Of(part);
  if (sum !== pin.sha256) {
    await rm(part);
    throw new Error(`${pin.url} does not match its pinned sha256 (${sum})`);
  }
  await rename(part, file);
  return file;
}

/** `pin` in `cache`, downloaded once, in a folder named by its sha256: a changed pin never finds an older file. */
export const cachedDownload = (pin: Pin, cache: string) =>
  download(pin, join(cache, pin.sha256, basename(pin.url)));
