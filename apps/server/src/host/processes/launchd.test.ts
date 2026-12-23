import { expect, test } from "bun:test";

import { plistOf } from "../platform/launchd-mac";

test("launchd-plist-preserves-schedule-and-identities", (): void => {
  const persistent = plistOf(
    { label: "com.example.ota", output: "/tmp/ota.log" },
    "/tmp/a&b",
    ["bun", "run", "/tmp/<serve>.ts"]
  );
  expect(persistent.path).toEndWith("/com.example.ota.plist");
  expect(persistent.text).toContain("<string>com.example.ota</string>");
  expect(persistent.text).toContain("<string>/tmp/ota.log</string>");
  expect(persistent.text).toContain("/tmp/a&amp;b");
  expect(persistent.text).toContain("/tmp/&lt;serve&gt;.ts");
  expect(persistent.text).toContain("<key>KeepAlive</key><true/>");
  expect(persistent.text).toContain("<key>RunAtLoad</key><true/>");
  expect(persistent.text).not.toContain("StartCalendarInterval");
  const scheduled = plistOf(
    { label: "com.example.nightly", output: "/tmp/agent.log" },
    "/tmp/repo",
    ["bun", "nightly.ts"],
    {
      calendar: { hour: 3, minute: 30 },
    }
  );
  expect(scheduled.text).toContain("<key>Hour</key><integer>3</integer>");
  expect(scheduled.text).toContain("<key>Minute</key><integer>30</integer>");
  expect(scheduled.text).toContain("/tmp/agent.log");
  for (const key of ["RunAtLoad", "KeepAlive", "ThrottleInterval"]) {
    expect(scheduled.text).not.toContain(key);
  }
  expect(plistOf("test", "/tmp", ["bun"]).path).toEndWith(
    "/com.ericedouard.life.test.plist"
  );
});

test("the voice jobs he waits on are interactive, the rest are not", (): void => {
  const interactive = "<key>ProcessType</key><string>Interactive</string>";
  for (const job of ["voice-server", "voice-identity"]) {
    expect(plistOf(job, "/tmp", ["life"]).text).toContain(interactive);
  }
  for (const job of ["voice-embedder", "bridges"]) {
    expect(plistOf(job, "/tmp", ["life"]).text).not.toContain("ProcessType");
  }
});
