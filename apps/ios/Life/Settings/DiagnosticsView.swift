import AudioPipeline
import LifeNavigation
import CaptureTypes
import LifeWire
import Capture
import LifeUI
import SwiftUI
import Upload

/// What works, in one place (the "diagnostics" turn): both connections as their pages say it, the Pendant, the audio waiting on the phone. "Run
/// all checks" is every connection's "Check now"; "Copy report" puts the same lines on the clipboard, with no token and
/// no address.
struct DiagnosticsView: View {
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @State private var isChecking = false
    @State private var copied = false

    private var rows: [(title: String, mark: StateMark)] {
        var rows: [(String, StateMark)] = [
            ("Life answers", isChecking ? LinkState.checking.mark : life.link.mark),
            ("Pendant server answers", isChecking ? LinkState.checking.mark : sync.link.mark),
        ]
        let isConnected = if case .ready = capture.shown.connection { true } else { false }
        let liveOmi = isConnected && capture.shown.deviceKind == .omi && capture.shown.isOmiLive
        let resting = capture.guidanceKind == .omi && capture.shown.completedBatchAt != nil
        rows.append(
            (
                "Pendant connection",
                StateMark(
                    glyph: isConnected || resting ? .ok : .off,
                    word: liveOmi
                        ? "Live audio" : resting ? "Between syncs" : isConnected ? "Connected" : "Not connected")
            ))
        let transfer = capture.status.omiTransfer
        if capture.guidanceKind == .omi, transfer.reads > 0 {
            func count(_ title: String, _ value: String) {
                rows.append((title, StateMark(glyph: .off, word: value)))
            }
            count("Omi batches completed since launch", "\(transfer.completed) of \(transfer.reads)")
            count("Omi interruptions", "\(transfer.interrupted)")
            if let reason = transfer.lastInterruption {
                let detail =
                    switch reason {
                    case .idle: "Timed out"
                    case .linkLost: "Bluetooth disconnected"
                    case .unexpectedReply: "Incomplete reply"
                    case .storage: "Storage error"
                    case .notSettled: "Unverified audio"
                    case .device(let code): "Omi error \(code)"
                    }
                count("Last interruption", detail)
            }
            if let code = transfer.lastRejection { count("Last Omi command error", "\(code)") }
            count("Unreadable messages", "\(capture.status.droppedMessages)")
        }
        if let uploads = sync.uploads {
            // Match Pendant even before the phone has measured speech in the newest saved audio.
            let held = whatIsNotOnTheMac(backlog: capture.shown.backlog, uploads: uploads, now: .now)
            let pending = held.phoneDuration > .zero
            let unknown = !pending && held.isPhoneUnknown
            let waiting = DerivedAudioWorker.allowsSpeech() ? "Waiting to send" : "Waiting for iPhone to cool"
            rows.append(
                (
                    "Uploads",
                    StateMark(
                        glyph: uploads.lastError != nil ? .flag : pending || unknown ? .off : .ok,
                        word: uploads.lastError != nil ? "Failing" : pending ? waiting : unknown ? "Unknown" : "Fine")
                ))
            rows.append(
                (
                    "Audio waiting on the phone",
                    StateMark(
                        glyph: .off,
                        word: pending
                            ? DurationText.string(held.phoneDuration, width: .wide) : unknown ? "Unknown" : "None")
                ))
        } else if sync.isPaired, capture.hasKnownPendant {
            rows.append(("Uploads", StateMark(glyph: .off, word: "Not started")))
            rows.append(("Audio waiting on the phone", StateMark(glyph: .off, word: "Unknown")))
        }
        return rows
    }

    private var version: String { "Build \(Bundle.main.buildWords) · iOS \(UIDevice.current.systemVersion)" }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            let readings = rows
            let flagged = readings.filter { $0.mark.glyph == .flag }
            Text(flagged.isEmpty ? "Current readings" : "Some readings need checking").font(.header)
            Button("Run all checks") { checkAll() }
                .buttonStyle(.pill(.filled, isBusy: isChecking))
            readingsGroup(flagged, title: "Needs checking")
            readingsGroup(readings.filter { $0.mark.glyph != .flag }, title: "Other readings")
            Button(copied ? GlanceCopy.copied : "Copy report") {
                UIPasteboard.general.string =
                    ([version] + rows.map { "\($0.title): \($0.mark.word)" })
                    .joined(separator: "\n")
                copied = true
            }
            .task(id: copied) { await clearCopied() }
            .buttonStyle(.pill(.quiet))
            Text(version).font(.line).foregroundStyle(Palette.muted)
        }
    }

    private func readingsGroup(_ readings: [(title: String, mark: StateMark)], title: String) -> some View {
        RowGroup(label: title, surface: .page) {
            ForEach(readings, id: \.title) { row in Row(title: row.title) { row.mark } }
        }
    }

    private func runAll() async {
        isChecking = true
        copied = false
        async let a: Void = life.refreshItems()
        async let b: Void = sync.checkNow()
        _ = await (a, b)
        isChecking = false
    }
    private func checkAll() { Task { await runAll() } }

    private func clearCopied() async {
        guard copied else { return }
        try? await Task.sleep(for: .seconds(1.5))
        copied = false

    }

}

#if DEBUG
    /// Debug-only wiring check: raw capture status, the intents, and the simulated Pendant; no styling on purpose.
    struct CaptureDump: View {
        var body: some View {
            List {
                StatusSection()
                IntentsSection()
                WakesSection()
                FakeSection()
            }
            .navigationTitle("Capture dump")
        }
    }

    private struct StatusSection: View {
        @Environment(CaptureStore.self) private var capture

        var body: some View {
            let status = capture.status
            Section(GlanceCopy.status) {
                LabeledContent("Availability", value: String(describing: capture.availability))
                LabeledContent(GlanceCopy.connection, value: String(describing: status.connection))
                LabeledContent(GlanceCopy.recording, value: String(describing: status.recording))
                LabeledContent("Last known recording", value: describe(status.lastKnownRecording))
                LabeledContent("Sync", value: String(describing: status.sync))
                LabeledContent("Backlog", value: describe(status.backlog))
                LabeledContent(GlanceCopy.battery, value: describe(status.batteryPercent))
                LabeledContent("Charging", value: describe(status.charging))
                LabeledContent("Pendant storage", value: describe(status.storage))
                LabeledContent("Last contact", value: describe(status.lastContact))
                LabeledContent("Last button", value: describe(status.lastButton))
                LabeledContent("Last ACK", value: status.lastAcknowledgedIndex.map(String.init) ?? "none")
                LabeledContent(
                    GlanceCopy.incidents, value: status.incidents.map { "\($0)" }.sorted().joined(separator: ", "))
                LabeledContent(
                    "Phone free",
                    value: capture.phoneFreeBytes.map { $0.formatted(.byteCount(style: .file)) } ?? "unknown")
            }
        }

        private func describe<Value>(_ observed: Observed<Value>?) -> String {
            guard let observed else { return "unknown" }
            return "\(observed.value) (\(capture.freshness(of: observed.at)))"
        }

        private func describe(_ date: Date?) -> String {
            guard let date else { return "never" }
            return "\(date.formatted(date: .omitted, time: .standard)) (\(capture.freshness(of: date)))"
        }
    }

    /// The background-wake log for the hardware test. Also in the app container: `capture.wakeLogURL`.
    private struct WakesSection: View {
        @Environment(CaptureStore.self) private var capture

        var body: some View {
            let wakes = capture.wakeLog.wakes
            Section("Background wakes") {
                LabeledContent("Wakes logged", value: "\(wakes.count)")
                LabeledContent(GlanceCopy.file, value: capture.wakeLogURL.path(percentEncoded: false))
                ForEach(wakes.indices.reversed().prefix(30), id: \.self) { index in
                    let wake = wakes[index]
                    let seconds = wake.end.timeIntervalSince(wake.start)
                    LabeledContent(
                        wake.start.formatted(date: .abbreviated, time: .standard),
                        value: "\(seconds.formatted(.number.precision(.fractionLength(1)))) s · "
                            + "\(wake.saved.pushed) pushed, \(wake.saved.pulled) pulled, \(wake.saved.duplicates) dup · "
                            + wake.saved.bytes.formatted(.byteCount(style: .file)))
                }
            }
        }
    }

    private struct IntentsSection: View {
        @Environment(CaptureStore.self) private var capture

        var body: some View {
            Section("Intents") {
                Button(GlanceCopy.pauseRecording) { pause() }
                Button(GlanceCopy.resumeRecording) { resume() }
                Button(GlanceCopy.syncNow) { syncNow() }
                Button("Reconnect") { reconnect() }
                // In 3 s, time to go to the screen to see it on.
                if let fake = capture.fake {
                    Button("Press once in 3 s") {
                        pressLater(fake)
                    }
                }
            }
        }

        private func pause() { Task { await capture.pause() } }

        private func resume() { Task { await capture.resume() } }

        private func syncNow() { Task { await capture.syncNow() } }

        private func reconnect() { Task { await capture.reconnect() } }

        private func pressLater(_ fake: FakePendantTransport) {
            Task {
                try? await Task.sleep(for: .seconds(3)); await fake.pressButton()
            }
        }

    }

    private struct FakeSection: View {
        @Environment(CaptureStore.self) private var capture
        @State private var scenario: FakeScenario?

        var body: some View {
            Section("Simulated Pendant") {
                Picker("Scenario", selection: $scenario) {
                    Text("Real Pendant").tag(FakeScenario?.none)
                    ForEach(FakeScenario.allCases) { Text($0.rawValue).tag(Optional($0)) }
                }
                .onAppear { scenario = capture.scenario }
                // There is no going back to the real Pendant without a relaunch.
                .onChange(of: scenario) { _, new in
                    if let new, new != capture.scenario { capture.use(new) }
                }
                if let fake = capture.fake {
                    Button("Hold button (toggle recording)") { holdButton(fake) }
                    Button("Record 100 pages") { recordPages(fake) }
                }
            }
        }

        private func holdButton(_ fake: FakePendantTransport) { Task { await fake.longPress() } }

        private func recordPages(_ fake: FakePendantTransport) { Task { await fake.record(pages: 100) } }

    }
#endif

extension Bundle {
    /// "1.0 (20261120.0412) · 0e1a221": the version, the build's date and its commit (`build-stamp.txt`, the build phase in `project.yml`).
    var buildWords: String {
        let commit = url(forResource: "build-stamp", withExtension: "txt").flatMap {
            try? String(contentsOf: $0, encoding: .utf8)
        }?.trimmingCharacters(in: .whitespacesAndNewlines)
        return [appVersion, commit].compactMap { $0 }.joined(separator: " · ")
    }
}
