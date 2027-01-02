// The weekly Windows speech proof (`windows-speech-weekly.yml`): the installed Life first installs voice recognition alone,
// as cloud transcription does, and measures it, then sets up local speech through setup's own commands. Its speech
// service, started as Life starts it (offline), recognizes, then transcribes a synthetic voice note.
// Synthetic data only, on a disposable runner.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../apps/server/src/core/clock";
import { exec, killTree } from "../../apps/server/src/core/proc";
import { bytesUnder } from "../../apps/server/src/host/platform/speech-install";
import {
  installedSpeech,
  readSpeechModel,
  speechEnvironment,
  speechPaths,
} from "../../apps/server/src/host/platform/speech-windows";
import { execSyncResult } from "../shared/script-cli";

if (!(process.env.GITHUB_ACTIONS === "true" && process.platform === "win32")) {
  throw new Error("This proof requires a disposable Windows runner.");
}
const MODEL = "ultra";
const SAID = "Please water the garden before the weekly meeting on Friday.";
const EXPECTED = ["water", "garden", "weekly", "meeting", "friday"];
const MIN = 60_000;
const temp = process.env.RUNNER_TEMP ?? ".";
const install = join(process.env.LOCALAPPDATA ?? "", "LifeApp", "current");
const life = join(install, "life.exe");
const timings: [string, number][] = [];
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** `life.exe args`, each line it prints echoed with its elapsed time; throws past `timeout` or on a failed exit. */
async function lifeRun(args: string[], timeout: number, env = {}) {
  const began = realTime();
  const child = Bun.spawn([life, ...args], {
    env: { ...process.env, ...env },
    stderr: "pipe",
    stdout: "pipe",
  });
  const runState = { timedOut: false };
  const timer = setTimeout(() => {
    runState.timedOut = true;
    killTree(child.pid);
  }, timeout);
  const errors = new Response(child.stderr).text();
  const lines = (async () => {
    let rest = "";
    for await (const chunk of child.stdout) {
      rest += new TextDecoder().decode(chunk);
      const parts = rest.split(/\r?\n/);
      rest = parts.pop() ?? "";
      for (const line of parts) {
        process.stdout.write(`[${seconds(realTime() - began)}] ${line}\n`);
      }
    }
  })();
  const code = await child.exited;
  clearTimeout(timer);
  await lines;
  if (code !== 0) {
    throw new Error(
      `life ${args[0]} ${runState.timedOut ? "timed out" : `exited ${code}`}: ${await errors}`
    );
  }
  return realTime() - began;
}

const secret = crypto.randomUUID();
const port = 47_123;
const base = `http://127.0.0.1:${port}`;
const at = speechPaths(install);
const logs = join(at.home, "service");

/** The speech service as Life's voice job starts it on Windows (`installedSpeech`): offline, loopback only; `run` once it answers. */
async function withService<T>(
  name: string,
  env: Record<string, string>,
  run: (startMs: number) => Promise<T>
) {
  mkdirSync(logs, { recursive: true });
  const began = realTime();
  const errors = join(logs, `${name}-stderr.log`);
  const service = Bun.spawn([at.python, at.app], {
    env: {
      ...env,
      HOST: "127.0.0.1",
      IDENTITY_SECRET: secret,
      PORT: String(port),
    },
    stderr: Bun.file(errors),
    stdout: Bun.file(join(logs, `${name}-stdout.log`)),
  });
  try {
    while (
      !(await fetch(`${base}/health`).then(
        (r) => r.ok,
        () => false
      ))
    ) {
      if (service.exitCode !== null || realTime() - began > 10 * MIN) {
        throw new Error(
          `The speech service did not start: ${readFileSync(errors, "utf-8")}`
        );
      }
      await Bun.sleep(250);
    }
    return await run(realTime() - began);
  } finally {
    killTree(service.pid);
    await service.exited;
  }
}

const post = (path: string, body: Bun.BunFile, headers = {}) =>
  fetch(`${base}${path}`, {
    body,
    headers: { "X-Identity-Secret": secret, ...headers },
    method: "POST",
    signal: AbortSignal.timeout(10 * MIN),
  });
const mb = (bytes: number) => `${Math.round(bytes / 1024 ** 2)} MB`;
const summarize = (text: string) => {
  process.stdout.write(`${text}\n`);
  if (
    process.env.GITHUB_STEP_SUMMARY !== undefined &&
    process.env.GITHUB_STEP_SUMMARY !== ""
  ) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
};

const PythonUse = z.object({
  cpu: z.number(),
  memory: z.number(),
  own: z.number(),
  peak: z.number(),
});
const Embedded = z.object({ embeddings: z.array(z.unknown()).length(3) });

/** Every Python process's memory and processor time: a virtual environment's `python.exe` runs the real one as its child. */
function pythonUse() {
  const read = execSyncResult([
    "powershell.exe",
    "-NoProfile",
    "-Command",
    "$p = Get-Process python; ConvertTo-Json @{ cpu = ($p | Measure-Object CPU -Sum).Sum; memory = ($p | Measure-Object WorkingSet64 -Sum).Sum; peak = ($p | Measure-Object PeakWorkingSet64 -Sum).Sum; own = ($p | Measure-Object PrivateMemorySize64 -Sum).Sum }",
  ]);
  return PythonUse.parse(JSON.parse(read.stdout));
}

const freeAtHome = () => {
  const { bavail, bsize } = statfsSync(process.env.LOCALAPPDATA ?? ".");
  return bavail * bsize;
};

await lifeRun(
  ["init", "--name", "Sample", "--engine", "codex", "--language", "English"],
  MIN
);

/** Cloud transcription's voice recognition, from nothing: what it takes to install, hold and use. */
async function checkRecognition() {
  // The runner restored the local speech models: set aside, so this download is a new PC's.
  const model = join(at.home, "model");
  const aside = join(at.home, "model-aside");
  if (existsSync(model)) {
    renameSync(model, aside);
  }
  // A made-up key: the choice needs one, and nothing here transcribes with it.
  await lifeRun(["setup-languages", JSON.stringify(["English"]), "mai"], MIN, {
    OPENROUTER_API_KEY: "made-up-key-for-this-check",
  });
  const before = freeAtHome();
  const installMs = await lifeRun(["install-speech", "recognition"], 30 * MIN);
  const taken = before - freeAtHome();
  const installed = installedSpeech("recognition", at);
  if (!installed || readSpeechModel(at) !== undefined) {
    throw new Error("Life did not record recognition alone.");
  }
  const cache = join(at.home, "cache");
  const again = await lifeRun(["install-speech", "recognition"], MIN);
  // An update's recheck: the receipt no longer holds, the files do. uv would make its cache again if it ran.
  rmSync(at.recognition);
  const recheckMs = await lifeRun(["install-speech", "recognition"], 6 * MIN);
  if (existsSync(cache) || !installedSpeech("recognition", at)) {
    throw new Error("Recognition's recheck failed or left uv's cache.");
  }
  const proof = await exec([at.python, at.app, "check"], {
    env: installed.env,
    timeout: 10 * MIN,
  });
  if (proof.code !== 0 || !proof.stdout.includes("check passed:")) {
    throw new Error(`Recognition's check failed: ${proof.stderr}`);
  }
  const voices = Bun.file(join(at.project, "fixtures", "two-voices.ogg"));
  const ranges = JSON.stringify([
    [0, 2],
    [2, 4],
    [6, 10],
  ]);
  const rows = await withService(
    "recognition",
    // Unloaded after 20 s idle instead of 5 minutes, so the check sees it.
    { ...installed.env, IDLE_UNLOAD_SECONDS: "20" },
    async (startMs) => {
      const embed = async () => {
        const cpu = pythonUse().cpu;
        const from = realTime();
        const answer = await post("/embed-ranges", voices, {
          "X-Ranges": ranges,
        });
        const ms = realTime() - from;
        if (!answer.ok) {
          throw new Error(`/embed-ranges answered ${answer.status}`);
        }
        Embedded.parse(await answer.json());
        return { cpu: pythonUse().cpu - cpu, ms };
      };
      const first = await embed();
      const next = await embed();
      const used = pythonUse();
      for (const path of ["/transcribe", "/dictate", "/owner-voice"]) {
        const refused = await post(path, voices);
        if (refused.status !== 409) {
          throw new Error(`${path} answered ${refused.status}, not 409`);
        }
      }
      await Bun.sleep(30_000);
      const idle = pythonUse();
      await Bun.sleep(20_000);
      const idleCpu = pythonUse().cpu - idle.cpu;
      return [
        ["start until it answers", seconds(startMs)],
        [
          "three voices embedded, first request",
          `${seconds(first.ms)}, ${first.cpu.toFixed(1)} s of processor`,
        ],
        [
          "the same again",
          `${seconds(next.ms)}, ${next.cpu.toFixed(1)} s of processor`,
        ],
        [
          "memory with the model loaded (peak)",
          `${mb(used.memory)} (${mb(used.peak)}), ${mb(used.own)} private`,
        ],
        [
          "memory once idle and unloaded",
          `${mb(idle.memory)}, ${mb(idle.own)} private`,
        ],
        ["processor over 20 s idle", `${idleCpu.toFixed(2)} s`],
      ];
    }
  );
  summarize(
    [
      `### Voice recognition alone (${navigator.hardwareConcurrency} CPUs)`,
      "",
      "| What | Measured |",
      "| --- | --- |",
      `| install from nothing | ${seconds(installMs)} |`,
      `| install when already there | ${seconds(again)} |`,
      `| recheck, without uv's cache | ${seconds(recheckMs)} |`,
      `| disk taken by it all | ${mb(taken)} |`,
      ...[
        ["environment", at.venv],
        ["Python", join(at.home, "python")],
        ["uv's cache", cache],
        ["speaker model", model],
      ].map(([what, dir]) => `| ${what} | ${mb(bytesUnder(dir ?? ""))} |`),
      ...rows.map(([what, value]) => `| ${what} | ${value} |`),
      "",
    ].join("\n")
  );
  if (existsSync(aside)) {
    rmSync(model, { recursive: true });
    renameSync(aside, model);
  }
}
await checkRecognition();

await lifeRun(["setup-languages", JSON.stringify(["English"]), "local"], MIN);

// Setup verifies the runtime and files. Only packaging transcribes the two-speaker fixture.
const installMs = await lifeRun(["install-speech", MODEL], 90 * MIN);
timings.push([
  "install-speech (software, model and file verification)",
  installMs,
]);
if (readSpeechModel(at) !== MODEL || existsSync(join(at.home, "cache"))) {
  throw new Error("Life did not record a checked model, or left uv's cache.");
}
const checkBegan = realTime();
const proof = await exec([at.python, at.app, "check"], {
  env: speechEnvironment(at, MODEL, true),
  timeout: 10 * MIN,
});
timings.push([
  "offline test (`app.py check`, bound 10 min)",
  realTime() - checkBegan,
]);
appendFileSync(join(at.home, "check.log"), proof.stdout + proof.stderr);
if (
  proof.timedOut ||
  proof.code !== 0 ||
  !proof.stdout.includes("check passed:")
) {
  throw new Error("The offline two-speaker test failed or timed out.");
}
// The workflow caches the model only once it passed this check.
if (
  process.env.GITHUB_OUTPUT !== undefined &&
  process.env.GITHUB_OUTPUT !== ""
) {
  appendFileSync(process.env.GITHUB_OUTPUT, "checked=true\n");
}

// A synthetic voice note, spoken by Windows' own SAPI voice into a 16 kHz mono WAV.
const note = join(temp, "synthetic-voice-note.wav");
const sapi = execSyncResult([
  "powershell.exe",
  "-NoProfile",
  "-Command",
  `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); $s.SetOutputToWaveFile('${note}', $f); $s.Speak('${SAID}'); $s.Dispose()`,
]);
if (sapi.code !== 0) {
  throw new Error(`SAPI failed: ${sapi.stderr}`);
}

await withService(
  "local",
  speechEnvironment(at, MODEL, true),
  async (startMs) => {
    timings.push(["speech service start (load and self-check)", startMs]);
    const sent = realTime();
    const response = await post("/transcribe", Bun.file(note));
    if (!response.ok) {
      throw new Error(
        `/transcribe answered ${response.status}: ${await response.text()}`
      );
    }
    const heard = z
      .object({
        durationSeconds: z.number(),
        words: z.array(z.object({ text: z.string() })),
      })
      .parse(await response.json());
    timings.push([
      `transcribe one ${heard.durationSeconds.toFixed(1)} s voice note`,
      realTime() - sent,
    ]);
    const transcript = heard.words.map((w) => w.text).join(" ");
    const normalized = transcript.toLowerCase().replaceAll(/[^a-z ]/g, "");
    const missing = EXPECTED.filter(
      (word) => !normalized.split(/\s+/).includes(word)
    );
    summarize(
      [
        `### Windows local speech (Parakeet ${MODEL}, ${navigator.hardwareConcurrency} CPUs)`,
        "",
        "| Step | Time |",
        "| --- | --- |",
        ...timings.map(([step, ms]) => `| ${step} | ${seconds(ms)} |`),
        "",
        `Said: ${SAID}`,
        "",
        `Heard: ${transcript}`,
        "",
      ].join("\n")
    );
    if (missing.length > 0) {
      throw new Error(`The transcript misses ${missing.join(", ")}.`);
    }
  }
);

// Back on the cloud with local speech installed: recognition runs on what is there, with nothing to download.
if (installedSpeech("recognition", at) === undefined) {
  throw new Error("Local speech does not serve recognition.");
}
