import { existsSync } from "node:fs";
import {
  appendFile,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { digest } from "@life/server/src/core/hash";
import {
  cachedDownload,
  IMAGEMAGICK_WINDOWS,
  PICTURE_PDF_SOURCES,
} from "@life/server/src/core/pinned";
import type { Pin } from "@life/server/src/core/pinned";
import { WINDOWS } from "@life/server/src/core/platform";
import { allowlistEnv, exec, execOk } from "@life/server/src/core/proc";

import {
  checkMacOSMinimum,
  MAC_TARGET_ENV,
  macCompiler,
  MACOS_MINIMUM,
} from "./bundled-tools";

// The PDF reader (Poppler's `pdftotext`, `pdftoppm` and `pdfinfo`) and the picture tool (ImageMagick's `magick`) that every
// user's agents have, and that Life reads a scanned PDF with. Poppler is built here from its pinned source on both systems, with
// few parts: no network, no signatures, no TIFF. The Mac's `magick` is built beside it from the same picture libraries;
// Windows takes its makers' own build. They open files from strangers, so `imagemagick-policy.xml` limits `magick` to everyday
// formats, and `check-bridge-pins.ts` tells when a source here fell behind. To raise one: its version, address and sha256 in
// `PICTURE_PDF_SOURCES`; the build then proves itself (`checkPicturesAndPdfs`).

const POPPLER_PATCH = join(import.meta.dir, "poppler.patch");
const POLICY = join(import.meta.dir, "imagemagick-policy.xml");
const BUILD_TOOLS = join(import.meta.dir, "picture-pdf-build-tools.txt");
const PDF_PROGRAMS = ["pdftotext", "pdftoppm", "pdfinfo"] as const;
const EXE = WINDOWS ? ".exe" : "";
/** Where nobody can put a file: the programs look for no settings or data in a folder of the build machine. */
const NOWHERE = "/var/empty";
type Source = keyof typeof PICTURE_PDF_SOURCES;

/** A static library each, without its tools and tests. */
const LIBRARIES: [Source, string[]][] = [
  ["jpeg", ["-DENABLE_SHARED=OFF", "-DWITH_TURBOJPEG=OFF"]],
  ["openjpeg", ["-DBUILD_CODEC=OFF"]],
  ["png", ["-DPNG_SHARED=OFF", "-DPNG_TESTS=OFF", "-DPNG_FRAMEWORK=OFF"]],
  [
    "freetype",
    ["HARFBUZZ", "BROTLI", "BZIP2", "PNG", "HVF"].map(
      (part) => `-DFT_DISABLE_${part}=ON`
    ),
  ],
];
/** The Mac's `magick` alone uses it. */
const WEBP_OPTIONS = [
  ...["ANIM_UTILS", "CWEBP", "DWEBP", "GIF2WEBP", "IMG2WEBP"],
  ...["VWEBP", "WEBPINFO", "WEBPMUX", "EXTRAS"],
].map((part) => `-DWEBP_BUILD_${part}=OFF`);
const ZLIB_OPTIONS = ["-DZLIB_BUILD_SHARED=OFF", "-DZLIB_BUILD_TESTING=OFF"];

const CMAKE_OPTIONS = [
  ...["-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=OFF"],
  "-DCMAKE_POLICY_VERSION_MINIMUM=3.5",
  ...(WINDOWS
    ? ["-DZLIB_USE_STATIC_LIBS=ON"]
    : [
        `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MACOS_MINIMUM}`,
        "-DCMAKE_IGNORE_PREFIX_PATH=/opt/homebrew;/usr/local",
      ]),
];
const POPPLER_OPTIONS = [
  ...["CPP", "GLIB", "QT5", "QT6", "BOOST", "BROTLI", "LCMS", "LIBCURL"].map(
    (part) => `-DENABLE_${part}=OFF`
  ),
  ...["LIBTIFF", "NSS3", "GPGME", "HARFBUZZ"].map(
    (part) => `-DENABLE_${part}=OFF`
  ),
  ...["-DBUILD_MANUAL_TESTS=OFF", "-DBUILD_CPP_TESTS=OFF"],
  "-DCMAKE_DISABLE_FIND_PACKAGE_Cairo=ON",
  // Nothing of the build machine's: every library it uses is found without pkg-config.
  "-DPKG_CONFIG_EXECUTABLE=none",
  // Never used: both systems look beside the program.
  `-DPOPPLER_DATADIR=${NOWHERE}`,
  ...(WINDOWS
    ? ["-DFONT_CONFIGURATION=win32"]
    : [
        "-DFONT_CONFIGURATION=fontconfig",
        "-DCMAKE_EXE_LINKER_FLAGS=-lexpat -Wl,-dead_strip",
      ]),
];
/**
 * The folders a Mac's fonts are in. Its own default adds macOS's downloads, thousands of folders that took seconds to look
 * through and 23 MB to remember in the user's `~/.cache/fontconfig`.
 */
const FONTCONFIG_OPTIONS = [
  "-Ddefault-fonts-dirs=/System/Library/Fonts,/Library/Fonts,~/Library/Fonts",
  ...["--libdir=lib", "--default-library=static", "--buildtype=release"],
  ...[`--sysconfdir=${NOWHERE}`, `-Dtemplate-dir=${NOWHERE}`],
  ...["--wrap-mode=nodownload", `-Dcache-dir=${NOWHERE}`],
  ...["tests", "tools", "doc", "nls", "cache-build"].map(
    (part) => `-D${part}=disabled`
  ),
];
const IMAGEMAGICK_OPTIONS = [
  ...["--disable-shared", "--enable-static", "--without-modules"],
  ...["--enable-zero-configuration", "--disable-openmp", "--disable-docs"],
  ...["--disable-dpc", "--with-quantum-depth=16"],
  ...["x", "perl", "magick-plus-plus", "bzlib", "zstd", "zip", "lzma"],
  ...["xml", "lcms", "heic", "jxl", "openexr", "openjp2", "pango", "raqm"],
  ...["raw", "rsvg", "tiff", "djvu", "dps", "fftw", "fpx", "gslib", "gvc"],
  ...["jbig", "lqr", "wmf", "uhdr", "thorvg", "dmr", "flif"],
  `--prefix=${NOWHERE}`,
].map((option) => (option.startsWith("--") ? option : `--without-${option}`));

/** The sources this system's programs are made of. Windows' `magick` comes built. */
const SOURCES: Source[] = [
  ...([
    "poppler",
    "popplerData",
    "freetype",
    "jpeg",
    "openjpeg",
    "png",
  ] as const),
  ...(WINDOWS
    ? (["zlib"] as const)
    : (["fontconfig", "imagemagick", "webp"] as const)),
];

const LICENSE_FILE = /^(?:copying|licen[cs]e|notice|readme\.ijg|ftl)/iu;

/** What each program is made of, where its source is and what Life changed, then every licence in full. */
async function writeLicenses(src: string, file: string) {
  const lines = SOURCES.map((name) => {
    const { license, url, version } = PICTURE_PDF_SOURCES[name];
    const changed =
      name === "poppler"
        ? "changed by Life to build with Windows' newest compiler and, on a Mac, to find its data in the app: https://github.com/eric-edouard/life/blob/main/scripts/packaging/poppler.patch"
        : name === "imagemagick"
          ? "with Life's own limits built in: https://github.com/eric-edouard/life/blob/main/scripts/packaging/imagemagick-policy.xml"
          : name === "fontconfig"
            ? "changed by Life to use its built-in settings, as a Mac has no file of them"
            : "unchanged";
    return `${name} ${version}, ${license}: ${url} (${changed})`;
  });
  await writeFile(file, `${lines.join("\n")}\n`);
  for (const name of SOURCES) {
    const dir = join(src, name, ...(name === "freetype" ? ["docs"] : []));
    const texts = (await readdir(dir, { withFileTypes: true }))
      .filter((f) => f.isFile() && LICENSE_FILE.test(f.name))
      .map((f) => f.name);
    if (texts.length === 0) {
      throw new Error(`${name}'s source has no licence file`);
    }
    for (const text of texts.toSorted()) {
      await appendFile(
        file,
        `\n=== ${name}: ${text}\n\n${await readFile(join(dir, text), "utf8")}`
      );
    }
  }
}

/** Only what the system's C++ tools need, so no key, flag or library of the build machine reaches the build. */
const buildEnv = (bin: string, work: string) =>
  WINDOWS
    ? allowlistEnv(
        [
          ...["ProgramData", "ProgramFiles", "ProgramFiles(x86)"],
          ...["SystemDrive", "SystemRoot", "ComSpec", "PATHEXT"],
          ...["CommonProgramFiles", "CommonProgramFiles(x86)"],
          ...["PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"],
        ],
        {
          LOCALAPPDATA: work,
          PATH: [
            bin,
            join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
          ].join(delimiter),
          TEMP: work,
          TMP: work,
          USERPROFILE: work,
        }
      )
    : allowlistEnv(["DEVELOPER_DIR"], {
        ...MAC_TARGET_ENV,
        HOME: work,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        TMPDIR: work,
      });

/** Changes the one place in the source `file` that says `from`. */
async function changeSource(file: string, from: string, to: string) {
  const code = await readFile(file, "utf8");
  if (code.split(from).length !== 2) {
    throw new Error(`${file} no longer says ${from} once`);
  }
  await writeFile(
    file,
    code.replace(from, () => to)
  );
}

/** The Mac's fontconfig and `magick`, which build with their own tools; `zlib` and `expat` are macOS's. */
async function buildMacPictures(
  src: string,
  installed: string,
  run: (cmd: string[], cwd: string, more?: Record<string, string>) => unknown
) {
  const pkg = join(installed, "lib", "pkgconfig");
  for (const [name, flag] of [
    ["zlib", "-lz"],
    ["expat", "-lexpat"],
  ] as const) {
    await writeFile(
      join(pkg, `${name}.pc`),
      `Name: ${name}\nDescription: macOS's own\nVersion: 2.6.0\nLibs: ${flag}\n`
    );
  }
  const env = { PKG_CONFIG_LIBDIR: pkg };
  const fontconfig = join(src, "fontconfig");
  // Its built-in settings always: it falls back to them on a Mac anyway, after an error line at each run.
  await changeSource(
    join(fontconfig, "src", "fcinit.c"),
    "if (!FcConfigParseAndLoad (config, 0, FcTrue)) {",
    "if (config) {"
  );
  await run(
    ["meson", "setup", "built", ...FONTCONFIG_OPTIONS, `--prefix=${installed}`],
    fontconfig,
    { ...env, PKG_CONFIG: "pkgconf" }
  );
  // The library alone: its settings files would go to `NOWHERE`.
  await run(["meson", "install", "-C", "built", "--tags", "devel"], fontconfig);

  const imagemagick = join(src, "imagemagick");
  const policy = (await readFile(POLICY, "utf8"))
    .replaceAll(/<!--.*?-->/gsu, "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.stringify(line.trim()));
  await changeSource(
    join(imagemagick, "MagickCore", "policy-private.h"),
    '"<policymap> \\\n</policymap>"',
    policy.join("\n")
  );
  await run(
    [
      ...["./configure", ...IMAGEMAGICK_OPTIONS],
      ...["PKG_CONFIG=pkgconf --static", "LIBS=-lexpat"],
    ],
    imagemagick,
    env
  );
  await run(["make", "-j", "6", "utilities/magick"], imagemagick, env);
  return join(imagemagick, "utilities", "magick");
}

/**
 * This system's programs in `bin`, Poppler's data in `data` and every licence in `LICENSES`, in a folder of `cache` made once per source, option and compiler
 * (unsigned), from sources kept in `downloads`. `uv` brings the build's own tools.
 */
async function builtPicturePdfTools(
  cache: string,
  { downloads, tar, uv }: { downloads: string; tar: string; uv: string }
) {
  const key = digest(
    "sha256",
    JSON.stringify([
      SOURCES.map((name) => PICTURE_PDF_SOURCES[name]),
      [LIBRARIES, WEBP_OPTIONS, ZLIB_OPTIONS, CMAKE_OPTIONS, POPPLER_OPTIONS],
      [FONTCONFIG_OPTIONS, IMAGEMAGICK_OPTIONS],
      await Promise.all(
        [POPPLER_PATCH, BUILD_TOOLS, ...(WINDOWS ? [] : [POLICY])].map((f) =>
          readFile(f, "utf8")
        )
      ),
      WINDOWS ? [] : await macCompiler(),
      [process.platform, process.arch],
    ]),
    16
  );
  const built = join(cache, `picture-pdf-tools-${key}`);
  if (existsSync(built)) {
    return built;
  }
  const partial = `${built}.partial`;
  const work = await mkdtemp(join(tmpdir(), "life-picture-pdf-"));
  try {
    const src = join(work, "src");
    const installed = join(work, "installed");
    const venv = join(work, "tools");
    const bin = join(venv, WINDOWS ? "Scripts" : "bin");
    await rm(partial, { force: true, recursive: true });
    await Promise.all(
      [join(partial, "bin"), installed].map((d) =>
        mkdir(d, { recursive: true })
      )
    );
    await execOk([uv, "venv", "-q", "--managed-python", venv], {
      timeout: 300_000,
    });
    await execOk(
      [
        ...[uv, "pip", "install", "-q", "--require-hashes", "--no-deps"],
        ...["--python", join(bin, `python${EXE}`), "-r", BUILD_TOOLS],
      ],
      { timeout: 300_000 }
    );
    await Promise.all(
      SOURCES.map(async (name) => {
        const dir = join(src, name);
        await mkdir(dir, { recursive: true });
        const archive = await cachedDownload(
          PICTURE_PDF_SOURCES[name],
          downloads
        );
        await execOk(
          [tar, "-xf", archive, "-C", dir, "--strip-components", "1"],
          { timeout: 300_000 }
        );
      })
    );
    const env = buildEnv(bin, work);
    const run = (
      [program = "", ...args]: string[],
      cwd: string,
      more: Record<string, string> = {}
    ) =>
      execOk(
        [
          existsSync(join(bin, program + EXE))
            ? join(bin, program + EXE)
            : program,
          ...args,
        ],
        { cwd, env: { ...env, ...more }, timeout: 1_800_000 }
      );
    const cmake = async (
      name: Source,
      options: readonly string[],
      targets: readonly string[]
    ) => {
      const cwd = join(src, name);
      await run(
        [
          ...["cmake", "-S", ".", "-B", "life-built", ...CMAKE_OPTIONS],
          ...[`-DCMAKE_INSTALL_PREFIX=${installed}`, ...options],
          `-DCMAKE_PREFIX_PATH=${installed}`,
        ],
        cwd
      );
      await run(
        [
          ...["cmake", "--build", "life-built", "--config", "Release"],
          ...["--parallel", "6", "--target", ...targets],
        ],
        cwd
      );
      return join(cwd, "life-built");
    };
    if (WINDOWS) {
      await cmake("zlib", ZLIB_OPTIONS, ["install"]);
    }
    // The ceiling keeps git from finding a repository above, whose own settings would decide what it applies.
    await execOk(["git", "-c", "core.autocrlf=false", "apply", POPPLER_PATCH], {
      cwd: join(src, "poppler"),
      env: { ...process.env, GIT_CEILING_DIRECTORIES: src },
    });
    for (const [name, options] of LIBRARIES) {
      await cmake(name, options, ["install"]);
    }
    const programs: string[] = [];
    if (!WINDOWS) {
      await cmake("webp", WEBP_OPTIONS, ["install"]);
      programs.push(await buildMacPictures(src, installed, run));
    }
    const poppler = await cmake("poppler", POPPLER_OPTIONS, PDF_PROGRAMS);
    const utils = join(poppler, "utils", ...(WINDOWS ? ["Release"] : []));
    programs.push(...PDF_PROGRAMS.map((name) => join(utils, name + EXE)));
    for (const program of programs) {
      if (!WINDOWS) {
        await run(["strip", "-x", program], work);
        await checkMacOSMinimum(program);
        await checkOnlyMacOSLibraries(program);
      }
      await copyFile(
        program,
        join(partial, "bin", program.slice(program.search(/[^\\/]+$/u)))
      );
    }
    for (const part of [
      "cidToUnicode",
      "cMap",
      "nameToUnicode",
      "unicodeMap",
    ]) {
      await cp(join(src, "popplerData", part), join(partial, "data", part), {
        recursive: true,
      });
    }
    await writeLicenses(src, join(partial, "LICENSES"));
    await rename(partial, built);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
  return built;
}

/** Throws when `program` loads a library a new Mac does not have, such as one Homebrew put on the build machine. */
async function checkOnlyMacOSLibraries(program: string) {
  const loaded = (await execOk(["otool", "-L", program]))
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" ", 1)[0] ?? "")
    .filter((path) => path !== "");
  const foreign = loaded.filter(
    (path) => !/^\/(?:usr\/lib|System\/Library)\//u.test(path)
  );
  if (foreign.length > 0) {
    throw new Error(`${program} loads ${foreign.join(", ")}`);
  }
}

/** The Mac's four programs in `tools/bin`, signed, and in `resources` Poppler's data, where the patch has it look, and the licences. */
export async function bundlePicturePdfTools(
  tools: string,
  resources: string,
  cache: string,
  { sign, uv }: { sign: (file: string) => Promise<unknown>; uv: string }
) {
  const built = await builtPicturePdfTools(cache, {
    downloads: cache,
    tar: "tar",
    uv,
  });
  const bin = join(tools, "bin");
  await mkdir(bin, { recursive: true });
  for (const name of ["magick", ...PDF_PROGRAMS]) {
    await copyFile(join(built, "bin", name), join(bin, name));
    await sign(join(bin, name));
  }
  await cp(join(built, "data"), join(resources, "poppler"), {
    recursive: true,
  });
  await copyFile(
    join(built, "LICENSES"),
    join(resources, "picture-pdf-tools-LICENSES")
  );
  await checkPicturesAndPdfs(bin, join(bin, "magick"));
}

/** `magick.exe` with the files it reads in `tools\ImageMagick` (`magickEnv`), Life's policy in place of its own, and its licence. Any system stages it. */
export async function stageWindowsImageMagick(
  app: string,
  unpack: (pin: Pin, dest: string) => Promise<void>
) {
  const staging = join(app, ".imagemagick-staging");
  const dest = join(app, "tools", "ImageMagick");
  const licenses = join(app, "licenses");
  await rm(staging, { force: true, recursive: true });
  try {
    await unpack(IMAGEMAGICK_WINDOWS, staging);
    await Promise.all(
      [dest, licenses].map((d) => mkdir(d, { recursive: true }))
    );
    for (const name of await readdir(staging)) {
      if (name === "magick.exe" || /\.(?:xml|icc)$/u.test(name)) {
        await copyFile(join(staging, name), join(dest, name));
      }
    }
    await copyFile(POLICY, join(dest, "policy.xml"));
    for (const name of ["LICENSE.txt", "NOTICE.txt"]) {
      await copyFile(
        join(staging, name),
        join(licenses, `imagemagick-${name}`)
      );
    }
    if (!existsSync(join(dest, "magick.exe"))) {
      throw new Error("windows: the ImageMagick archive has no magick.exe");
    }
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

/** Poppler's programs in `tools\bin`, its data in `tools\share\poppler`, where it looks on Windows, and the licences. Built on Windows alone. */
export async function stageWindowsPoppler(
  app: string,
  cache: string,
  from: { downloads: string; tar: string; uv: string }
) {
  const built = await builtPicturePdfTools(cache, from);
  const bin = join(app, "tools", "bin");
  const licenses = join(app, "licenses");
  await Promise.all([bin, licenses].map((d) => mkdir(d, { recursive: true })));
  for (const name of PDF_PROGRAMS) {
    await copyFile(join(built, "bin", name + EXE), join(bin, name + EXE));
  }
  await cp(join(built, "data"), join(app, "tools", "share", "poppler"), {
    recursive: true,
  });
  await copyFile(
    join(built, "LICENSES"),
    join(licenses, "poppler-LICENSES.txt")
  );
}

/** A one-page PDF with "Invoice 42" and the Japanese word for it, naming fonts it does not carry, as many do. */
export function samplePdf() {
  const text =
    "BT /F1 32 Tf 20 120 Td (Invoice 42) Tj ET BT /F2 32 Tf 20 50 Td <90bf8b818f91> Tj ET";
  const font =
    "/BaseFont/HeiseiMin-W3/CIDSystemInfo<</Registry(Adobe)/Ordering(Japan1)/Supplement 2>>";
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>>>",
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/Font/Subtype/Type0/BaseFont/HeiseiMin-W3/Encoding/90ms-RKSJ-H/DescendantFonts[7 0 R]>>",
    `<</Type/Font/Subtype/CIDFontType0${font}/FontDescriptor 8 0 R>>`,
    "<</Type/FontDescriptor/FontName/HeiseiMin-W3/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80>>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const count = objects.length + 1;
  return `${pdf}xref\n0 ${count}\n0000000000 65535 f \n${offsets.join("")}trailer<</Size ${count}/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

/**
 * What Windows' `magick` needs to keep to Life's policy. Its makers' build also obeys a `policy.xml` in the folder it is run in, which may
 * have come from a stranger, and the last one read wins. A person's own, in `$XDG_CONFIG_HOME/ImageMagick`, can only take
 * rights away, whatever the others say, so Life's is that one too. The agents' launchers set the same (`writeFallbackLaunchers`).
 */
const magickEnv = (magick: string): Record<string, string> =>
  WINDOWS ? { XDG_CONFIG_HOME: dirname(dirname(magick)) } : {};

/** A policy that allows everything, as a stranger's folder may hold. */
export const STRANGERS_POLICY =
  '<policymap><policy domain="coder" rights="all" pattern="*"/><policy domain="delegate" rights="all" pattern="*"/><policy domain="path" rights="all" pattern="*"/></policymap>';

/** What `magick` must refuse: another file's words, the web, other programs and the formats that run or fetch something. */
export const REFUSED_PICTURES = [
  ...["label:@words.txt", "caption:@words.txt", "text:words.txt"],
  ...["http://127.0.0.1:9/a.png", "https://127.0.0.1:9/a.png"],
  ...["sample.pdf", "pdf:sample.pdf", "svg:drawing.svg", "msvg:drawing.svg"],
  ...["mvg:words.txt", "msl:words.txt", "drawing.svg", "|echo"],
];

/**
 * Throws unless the programs do what Life and its agents ask, with nothing of this computer's on their PATH: a PDF's words (Japanese ones need
 * Poppler's data), its page as a picture, that picture smaller and in each everyday format; and unless `magick` refuses
 * what its policy forbids, in a folder whose own `policy.xml` allows it.
 */
export async function checkPicturesAndPdfs(bin: string, magick: string) {
  const dir = await mkdtemp(join(tmpdir(), "life-pictures-"));
  const o = {
    cwd: dir,
    env: allowlistEnv(["SystemRoot"], {
      ...magickEnv(magick),
      HOME: join(dir, "home"),
      TEMP: dir,
      TMPDIR: dir,
    }),
    timeout: 60_000,
  };
  const pdf = (name: (typeof PDF_PROGRAMS)[number], ...args: string[]) =>
    execOk([join(bin, name + EXE), ...args], o);
  try {
    await writeFile(join(dir, "sample.pdf"), samplePdf());
    await writeFile(join(dir, "words.txt"), "private words");
    await writeFile(join(dir, "policy.xml"), STRANGERS_POLICY);
    await writeFile(
      join(dir, "drawing.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>'
    );
    const words = await pdf("pdftotext", "-enc", "UTF-8", "sample.pdf", "-");
    if (!(words.includes("Invoice 42") && words.includes("請求書"))) {
      throw new Error(`pdftotext read ${JSON.stringify(words)}`);
    }
    if (!/^Pages:\s+1$/mu.test(await pdf("pdfinfo", "sample.pdf"))) {
      throw new Error("pdfinfo did not count the page");
    }
    await pdf("pdftoppm", "-png", "-r", "72", "sample.pdf", "page");
    await execOk([magick, "page-1.png", "-resize", "50%", "small.png"], o);
    for (const format of ["jpg", "webp", "gif", "bmp", "ico"]) {
      await execOk([magick, "small.png", `small.${format}`], o);
      // Width, height and how much the picture varies: a blank page is 0.
      const [size, varies] = (
        await execOk(
          [
            ...[magick, `small.${format}`, "-format"],
            ...["%wx%h %[fx:standard_deviation]", "info:"],
          ],
          o
        )
      ).split(" ");
      if (size !== "200x100" || !(Number(varies) > 0.01)) {
        throw new Error(
          `magick made a ${format} of ${size}, varying ${varies}`
        );
      }
    }
    for (const from of REFUSED_PICTURES) {
      const { code } = await exec([magick, from, "refused.png"], o);
      if (code === 0 || existsSync(join(dir, "refused.png"))) {
        throw new Error(`magick opened ${from}, which its policy refuses`);
      }
    }
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
