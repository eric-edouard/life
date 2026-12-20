// The weekly Windows speech proof (`windows-speech-weekly.yml`): the installed Life sets up local speech through setup's
// own commands, then its speech service, started as Life starts it (offline), transcribes a synthetic voice note.
// Synthetic data only, on a disposable runner.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { realTime } from "../../apps/server/src/core/clock";
import { exec, killTree } from "../../apps/server/src/core/proc";
import {
  readSpeechModel,
  speechEnvironment,
  speechPaths,
} from "../../apps/server/src/host/windows/speech-windows";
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
async function lifeRun(args: string[], timeout: number) {
  const began = realTime();
  const child = Bun.spawn([life, ...args], { stderr: "pipe", stdout: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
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
        console.log(`[${seconds(realTime() - began)}] ${line}`);
      }
    }
  })();
  const code = await child.exited;
  clearTimeout(timer);
  await lines;
  if (code !== 0) {
    throw new Error(
      `life ${args[0]} ${timedOut ? "timed out" : `exited ${code}`}: ${await errors}`
    );
  }
  return realTime() - began;
}

await lifeRun(
  ["init", "--name", "Sample", "--engine", "codex", "--language", "English"],
  MIN
);
await lifeRun(["setup-languages", JSON.stringify(["English"]), "local"], MIN);

// Setup verifies the runtime and files. Only packaging transcribes the two-speaker fixture.
const installMs = await lifeRun(["install-speech", MODEL], 90 * MIN);
timings.push([
  "install-speech (software, model and file verification)",
  installMs,
]);
const at = speechPaths(install);
if (readSpeechModel(at) !== MODEL) {
  throw new Error("Life did not record a checked model.");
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
if (process.env.GITHUB_OUTPUT) {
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

// The speech service as Life's voice job starts it on Windows (`installedSpeech`): offline, loopback only.
const secret = crypto.randomUUID();
const port = 47_123;
const logs = join(at.home, "service");
mkdirSync(logs, { recursive: true });
const began = realTime();
const service = Bun.spawn([at.python, at.app], {
  env: {
    ...speechEnvironment(at, MODEL, true),
    HOST: "127.0.0.1",
    IDENTITY_SECRET: secret,
    PORT: String(port),
  },
  stderr: Bun.file(join(logs, "stderr.log")),
  stdout: Bun.file(join(logs, "stdout.log")),
});
try {
  const base = `http://127.0.0.1:${port}`;
  while (
    !(await fetch(`${base}/health`).then(
      (r) => r.ok,
      () => false
    ))
  ) {
    if (service.exitCode !== null || realTime() - began > 10 * MIN) {
      throw new Error(
        `The speech service did not start: ${readFileSync(join(logs, "stderr.log"), "utf-8")}`
      );
    }
    await Bun.sleep(1000);
  }
  timings.push([
    "speech service start (load and self-check)",
    realTime() - began,
  ]);
  const sent = realTime();
  const response = await fetch(`${base}/transcribe`, {
    body: Bun.file(note),
    headers: { "X-Identity-Secret": secret },
    method: "POST",
    signal: AbortSignal.timeout(10 * MIN),
  });
  if (!response.ok) {
    throw new Error(
      `/transcribe answered ${response.status}: ${await response.text()}`
    );
  }
  const heard = (await response.json()) as {
    durationSeconds: number;
    words: { text: string }[];
  };
  timings.push([
    `transcribe one ${heard.durationSeconds.toFixed(1)} s voice note`,
    realTime() - sent,
  ]);
  const transcript = heard.words.map((w) => w.text).join(" ");
  const normalized = transcript.toLowerCase().replaceAll(/[^a-z ]/g, "");
  const missing = EXPECTED.filter(
    (word) => !normalized.split(/\s+/).includes(word)
  );
  const summary = [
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
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (missing.length > 0) {
    throw new Error(`The transcript misses ${missing.join(", ")}.`);
  }
} finally {
  killTree(service.pid);
}
