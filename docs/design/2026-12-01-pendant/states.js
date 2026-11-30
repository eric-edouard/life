// Fictional inputs, based on PendantReading, CaptureCondition+Copy, PairPendantSheet,
// ReplaceSheet, IncidentCards and OmiCustodyCard. Nothing calls Life or a device.
const status = (id, label, title, props = {}) => ({ id, label, title, surface: "Pendant", ...props });
const fault = (id, label, title, detail, fix, recovery, props = {}) =>
  status(id, label, title, { detail, fix, recovery, tone: "flag", ...props });
const pair = (id, label, title, props) => ({ id, label, title, surface: "Pair", ...props });
const replace = (id, label, title, props) => ({ id, label, title, surface: "Replace", ...props });
const incident = (id, label, title, detail, choices = [], props = {}) =>
  status(id, label, "Recording since 9:12", {
    recording: true, incident: { title, detail, choices, ...props }, tone: choices.length ? "flag" : "normal"
  });

const entry = (id, label, props) => ({ id, label, surface: "Thread", ...props });

export const groups = [
  { name: "Fixed entry to Pendant", scenes: [
    entry("entry-recording", "Entry · recording", { recording: true, next: "recording" }),
    entry("entry-paused", "Entry · paused", { recording: false, next: "paused" }),
    entry("entry-needs", "Entry · needs you", { tone: "flag", next: "bluetooth-off" }),
    entry("entry-checking", "Entry · unconfirmed", { next: "checking" }),
    entry("entry-duo", "Duo · both controls right", { recording: true, duo: true, next: "recording" }),
  ] },
  { name: "Recording and entry", scenes: [
    status("recording", "Recording", "Recording since 9:12", { recording: true }),
    status("recording-unknown-time", "Recording · no start time", "Recording", { recording: true }),
    status("paused", "Paused", "Paused at 12:40", { recording: false }),
    status("paused-no-time", "Not recording · no time", "Not recording", { recording: false }),
    status("pausing", "Pause pending", "Checking recording", { detail: "Waiting for the Pendant to confirm the change.", busy: "Pausing…", returnTo: "paused" }),
    status("resuming", "Resume pending", "Checking recording", { detail: "Waiting for the Pendant to confirm the change.", busy: "Resuming…", returnTo: "recording" }),
    status("low-battery", "Battery low", "Recording since 9:12", { recording: true, tone: "flag", detail: "12% battery left.", fix: "Charge it soon." }),
    status("mac-dictating", "Mac dictating", "Recording since 9:12", { recording: true, extra: "Mac dictating" }),
    status("sending", "Sending audio", "Recording since 9:12", { recording: true }),
    status("checking", "Checking / first report", "Checking", { detail: "Waiting for its first report." }),
    status("none", "No pendant", "No pendant", { detail: "Pair your pendant to start saving your recordings.", primary: "Pair a pendant", next: "pair-looking", noReplace: true }),
    status("not-found", "Known pendant not found", "No pendant found", { detail: "Keep it close and charged. A pendant paired to another phone won't show up.", primary: "Pair a pendant", next: "pair-looking", noReplace: true }),
  ] },
  { name: "Connection and recovery", scenes: [
    fault("range", "Out of range", "Out of range", "Your phone can't reach it. The Pendant keeps recording by itself.", "Bring it within a few metres."),
    fault("bluetooth-off", "Bluetooth off", "Not connected", "Bluetooth is off. The Pendant keeps recording and will sync when it is back.", "Turn on Bluetooth.", "Open Settings"),
    fault("bluetooth-denied", "Permission denied", "Not connected", "Bluetooth is off for Life. The Pendant keeps recording.", "Turn on Bluetooth for Life.", "Open Settings"),
    fault("bluetooth-restricted", "Permission restricted", "Not connected", "Screen Time or a device profile blocks Bluetooth for apps.", "Allow Bluetooth for apps.", "Open Settings"),
    fault("bluetooth-unsupported", "Unsupported device", "Not connected", "This device can't talk to a Pendant.", "Use another iPhone."),
    fault("bluetooth-ask", "Permission not asked", "Not connected", "Life needs Bluetooth to reach your Pendant.", "Allow Bluetooth when iOS asks."),
    fault("unlock", "Phone locked after restart", "Not connected", "Life can't open its recordings until this iPhone is unlocked. The Pendant keeps recording.", "Unlock your iPhone."),
    fault("archive", "Archive unavailable", "Not connected", "Capture is off so nothing goes into a new, empty archive. Your recordings are untouched.", "Restart Life."),
    fault("pair-pending", "Pairing pending", "Not connected", "The Pendant is waiting for this iPhone to accept pairing.", "Accept the pairing request.", "Try again"),
    fault("busy-elsewhere", "Held by another app", "Not connected", "Another app holds the Pendant. Life let go so it doesn't fight it.", "Close the other app's connection.", "Try again"),
    fault("not-ready", "Connected, not ready", "Checking", "Connected since 12:40, but setup hasn't finished.", "Wait, or try again.", "Try again", { tone: "normal" }),
    fault("stale", "Last known only", "Checking", "Last contact at 12:40. The previous recording state is not current.", "Get a fresh status.", "Sync now"),
    fault("transfer", "Transfer incomplete", "Sync interrupted", "Page 1204 didn't arrive. Nothing past it is cleared from the Pendant; the next sync asks for it again.", "", "Sync now", { tone: "normal" }),
    fault("no-reply", "No reply", "Checking", "The Pendant didn't answer a status request.", "", "Sync now", { tone: "normal" }),
    fault("storage-write", "Could not save", "Couldn't save audio", "Nothing is deleted from the Pendant until it is saved here.", "Free some space on this iPhone.", "Sync now"),
    fault("phone-low", "Phone storage low", "iPhone storage low", "140 MB free. Life needs space to save new recordings.", "Free some space on this iPhone.", "Open Settings"),
    fault("pendant-low", "Pendant storage low", "Pendant storage low", "4% free. It stops recording when full.", "Keep it near this iPhone.", "Sync now"),
    fault("full", "Pendant full", "Not recording", "The Pendant is full. Audio is leaving it now.", "Keep this app open near it."),
    fault("stopped", "Unexpected stop", "Not recording", "The Pendant reported it stopped, and nobody paused it.", "Check it is charged and press its button."),
    fault("control-rejected", "Pause/resume rejected", "Checking recording", "The Pendant refused the change: device busy.", "Check what it is doing.", "Sync now"),
    fault("control-uncertain", "Pause/resume unconfirmed", "Recording unconfirmed", "The Pendant never confirmed the change. It may or may not have happened.", "", "Sync now"),
    fault("multiple", "Two problems", "Not connected", "Bluetooth is off. The Pendant keeps recording.", "Turn on Bluetooth.", "Open Settings", { second: { title: "iPhone storage low", detail: "140 MB free. Free some space to save new recordings.", recovery: "Open Settings" } }),
    fault("recovering", "Sync in progress", "Checking", "Waiting for the Pendant to answer.", "", null, { busy: "Syncing…", tone: "normal", returnTo: "recovered" }),
    fault("reconnecting", "Reconnect in progress", "Checking", "Waiting for the Pendant to connect.", "", null, { busy: "Reconnecting…", tone: "normal", returnTo: "reconnected" }),
    fault("retry-failed", "Recovery still failed", "Not connected", "Another app holds the Pendant.", "Close that connection.", "Try again", { result: "Still not fixed. Try again in a moment." }),
    status("recovered", "Recovery succeeded", "Recording since 9:12", { recording: true, success: "Synced" }),
    status("reconnected", "Reconnected", "Recording since 9:12", { recording: true, success: "Reconnected" }),
  ] },
  { name: "Pairing", scenes: [
    pair("pair-looking", "Looking nearby", "Looking nearby", { detail: "Hold its button until the light blinks blue.", checks: 0, busy: "Looking…", cancel: true, returnTo: "pair-found" }),
    pair("pair-found", "Found / pairing", "Pairing", { detail: "Accept the pairing request on this iPhone if it appears.", checks: 1, busy: "Pairing…", cancel: true, returnTo: "pair-sync" }),
    pair("pair-sync", "First sync", "First sync", { detail: "Keep the Pendant near this iPhone.", checks: 2, busy: "Syncing…", cancel: true, returnTo: "paired" }),
    pair("paired", "Paired", "Paired", { checks: 3, tone: "ok", primary: "Done", next: "recording" }),
    pair("pair-timeout", "Nothing found", "Not paired", { detail: "It did not answer. Keep it close and hold its button again.", checks: 0, failed: 0, tone: "flag", primary: "Try again", next: "pair-looking", cancel: true }),
    pair("pair-busy", "Other app holds it", "Not paired", { detail: "Another app may hold it. Close that connection and try again.", checks: 1, failed: 1, tone: "flag", primary: "Try again", next: "pair-looking", cancel: true }),
  ] },
  { name: "Replacement", scenes: [
    replace("replace-clear", "Ready to replace", "Replace this pendant?", { detail: "This phone forgets this pendant and looks for another. Nothing is wiped from it.", primary: "Replace", next: "replacing", cancel: true }),
    replace("replace-held", "Audio left to upload", "Replace this pendant?", { detail: "42 minutes on the Pendant and 4 minutes on this iPhone are not on your Mac yet. Life uploads them first. Nothing is wiped from the Pendant.", primary: "Replace", next: "replacing", cancel: true }),
    replace("replacing", "Uploading before replacement", "Replacing", { detail: "Uploading what is left before forgetting this pendant.", replaceChecks: 0, busy: "Replacing…", returnTo: "replace-forget", locked: true }),
    replace("replace-forget", "Forgetting old pendant", "Replacing", { detail: "The audio is on your Mac. This phone is forgetting the old pendant.", replaceChecks: 1, busy: "Replacing…", returnTo: "pair-looking", locked: true }),
    replace("replace-forced", "Replacing without upload", "Replacing", { detail: "The old Pendant could not be reached. Audio on it has not been uploaded. This phone is forgetting it; nothing is wiped.", busy: "Replacing…", returnTo: "pair-looking", locked: true }),
    replace("replace-refused", "Upload not finished", "Not replaced", { detail: "4 minutes are not on your Mac yet. Keep this app open near the Pendant, then try again.", tone: "flag", primary: "Try again", next: "replacing", cancel: true }),
    replace("replace-unreachable", "Old pendant unreachable", "Out of reach", { detail: "42 minutes still on the Pendant cannot be uploaded. Nothing is wiped.", tone: "flag", primary: "Replace anyway", next: "replace-forced", cancel: true }),
    replace("replace-unreachable-phone", "Unreachable + phone audio", "Out of reach", { detail: "42 minutes still on the Pendant cannot be uploaded. If the new pendant is another model, the 4 minutes on this phone stop uploading until this one is paired again. Nothing is wiped.", tone: "flag", primary: "Replace anyway", next: "replace-forced", cancel: true }),
  ] },
  { name: "Audio integrity and decisions", scenes: [
    incident("conflict", "Two copies", "Two versions of audio around 12:40", "Both copies are kept on this iPhone. Until you decide, sync clears nothing past this audio.", ["Keep saved copy", "Use new copy"], { evidence: "Found 12:51 · page 1204" }),
    incident("encrypted", "Encrypted audio", "A few seconds are encrypted", "Another app enabled encryption. Restarting the Pendant stops it for new recordings. Until you decide, sync clears nothing past this audio.", ["Accept as a gap"], { evidence: "Found 12:51 · page 88" }),
    incident("undecodable", "Unreadable format", "About 16 seconds can't be played", "A later version may read this audio. The raw bytes stay on this iPhone. Until you decide, sync clears nothing past this audio.", ["Accept as gaps"], { evidence: "Found 12:51 · pages 1204–1211" }),
    incident("checksum", "Damaged saved copy", "A few seconds of saved audio are damaged", "The next sync repairs it from the Pendant's copy. Nothing to do.", [], { evidence: "Found 12:51 · page 7" }),
    incident("unreadable", "Unrecoverable audio", "A few seconds couldn't be read", "The audio can't be recovered. It is a marked gap; its raw bytes stay on this iPhone and sync moved on.", ["Accept as a gap"], { evidence: "Found 12:51 · page 1204" }),
    incident("unreadable-run", "Run of unrecoverable pages", "About 12 seconds couldn't be read", "The audio can't be recovered. It is a marked gap; its raw bytes stay on this iPhone and sync moved on.", ["Accept as gaps"], { evidence: "Found 12:51 · pages 1204–1209" }),
    incident("incident-busy", "Saving copy decision", "Two versions of audio around 12:40", "Both copies stay on this iPhone.", [], { busy: "Saving choice…", evidence: "Found 12:51 · page 1204" }),
    incident("incident-gap-busy", "Saving gap decision", "Marking a gap in your recordings", "The raw bytes stay on this iPhone as evidence.", [], { busy: "Saving choice…" }),
    status("incident-resolved", "Decision saved · card gone", "Recording since 9:12", { recording: true }),
    incident("incident-failed", "Decision failed", "Two versions of audio around 12:40", "Both copies are kept on this iPhone. Sync clears nothing past this audio until you decide.", ["Keep saved copy", "Use new copy"], { error: "That didn't work. Try again.", evidence: "Found 12:51 · page 1204" }),
    status("omi", "Omi custody warning", "Checking", { incident: { title: "This Omi deletes audio once it's sent", detail: "Its firmware deletes audio as soon as the phone receives it, before Life has saved it. If the phone dies or quits mid-transfer, that audio is lost. An Omi firmware update will fix this.", evidence: "Omi firmware 3.0.21", choices: [] } }),
    status("omi-conflict", "Omi and incident together", "Checking", { tone: "flag", incident: { title: "Two versions of audio around 12:40", detail: "Both copies stay on this iPhone. Sync clears nothing past this audio until you decide.", choices: ["Keep saved copy", "Use new copy"], evidence: "Found 12:51 · page 1204" }, extraIncident: { title: "This Omi deletes audio once it's sent", detail: "Audio is deleted before Life saves it. If this phone dies or quits mid-transfer, that audio is lost. An Omi firmware update will fix this.", choices: [], evidence: "Omi firmware 3.0.21" } }),
    { id: "confirm-saved", label: "Confirm saved copy", surface: "Confirmation", title: "Keep the saved copy?", detail: "Recordings keep the copy saved first. The Pendant's new copy stays on this iPhone as evidence.", primary: "Keep saved copy", next: "incident-busy", cancel: true, back: "conflict" },
    { id: "confirm-new", label: "Confirm new copy", surface: "Confirmation", title: "Use the new copy?", detail: "Recordings use the Pendant's new copy. The first copy stays on this iPhone as evidence.", primary: "Use new copy", next: "incident-busy", cancel: true, back: "conflict" },
    { id: "confirm-gap", label: "Confirm one gap", surface: "Confirmation", title: "Accept as a gap?", detail: "This page stays a marked gap in your recordings. Its bytes stay on this iPhone as evidence, and sync can move past it on the Pendant.", primary: "Accept gap", next: "incident-gap-busy", cancel: true, back: "encrypted" },
    { id: "confirm-gaps", label: "Confirm several gaps", surface: "Confirmation", title: "Accept as gaps?", detail: "These pages stay marked gaps in your recordings. Their bytes stay on this iPhone as evidence, and sync can move past them on the Pendant.", primary: "Accept gaps", next: "incident-gap-busy", cancel: true, back: "undecodable" },
  ] },
];
export const scenes = groups.flatMap(g => g.scenes).map(s => s.id === "incident-busy" || s.id === "incident-gap-busy" ? { ...s, returnTo: "incident-resolved" } : s);
