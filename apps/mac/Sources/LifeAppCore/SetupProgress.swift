import Foundation
import LifeAppWire
import Observation

/// Only fixed setup events reach the helper. It checks the stored switch and phone again before every capture.
@preconcurrency @MainActor @Observable
public final class SetupProgress {
    enum Operation: String {
        case folders = "backup-folders"
        case google = "connect-google"
        case claude = "sign-in-claude"
        case codex = "sign-in-codex"
        case openRouter = "sign-in-openrouter"
        case sources = "sources-save"
        case webAddressPick = "web-address-pick"
        case webAddressRead = "web-address-read"
        case qr = "whatsapp-qr"
    }

    private static let maxRecentEvents = 100
    private let run: @MainActor ([String]) async -> SetupHost.Ran
    private let firstStall: Duration
    private(set) var pending: Task<Void, Never>?
    private var finishingTask: Task<Void, Never>?
    private var enableAtStart = false
    private var generation = 0
    private var isFinishing = false
    public private(set) var isReady = false
    public private(set) var isOn = false
    public private(set) var isSaving = false
    public private(set) var failed = false
    public private(set) var paired = false
    /// Which way his last tap went: a failed save offers that same way again.
    public private(set) var lastRequestedOn = false
    /// In-memory enum-only timeline for local `"Save diagnostics"`, recorded even when remote setup reporting is off.
    public private(set) var recentEvents: [DiagnosticsExport.EventRecord] = []

    @preconcurrency
    public init(firstStall: Duration = .seconds(120), run: @escaping @MainActor ([String]) async -> SetupHost.Ran) {
        self.run = run
        self.firstStall = firstStall
    }

    private func recordLocal(
        step: String,
        operation: String? = nil,
        outcome: String? = nil,
        seconds: Int? = nil
    ) {
        recentEvents.append(
            DiagnosticsExport.EventRecord(
                at: Date().ISO8601Format(),
                step: step,
                operation: operation,
                outcome: outcome,
                seconds: seconds
            )
        )
        if recentEvents.count > Self.maxRecentEvents {
            recentEvents.removeFirst(recentEvents.count - Self.maxRecentEvents)
        }
    }

    public func read() async {
        let version = generation
        let result = await run(["settings", "setup-report", "status"])
        guard version == generation, !isSaving, !enableAtStart else { return }
        switch HelperRead.parse(SetupReportStatus.self, code: result.code, out: result.out) {
        case .success(let status):
            isOn = status == .on
            paired = status == .paired
        case .failure(let failure):
            if failure != .decode { HelperRead.log(failure) }
            isOn = false
            paired = false
        }
        isReady = true
    }

    public func set(_ on: Bool) {
        guard !isSaving else { return }
        lastRequestedOn = on
        if on {
            enableAtStart = true
            isOn = true
            failed = false
            return
        }
        enableAtStart = false
        generation += 1
        isFinishing = false
        finishingTask = nil
        isOn = false
        isSaving = true
        failed = false
        Task {
            let result = await run(["settings", "set", "reporting.setup", String(on), "--setup"])
            failed = result.code != 0
            isOn = on && !failed && !paired
            isSaving = false
        }
    }

    public func retry() { set(lastRequestedOn) }

    // Keep Start ahead of the next page without making setup wait on PostHog.
    private func enqueue(_ fields: [String]) {
        guard isOn, !enableAtStart else { return }
        let version = generation
        pending = Task { [pending] in
            await pending?.value
            guard version == generation, isOn || isFinishing else { return }
            _ = await run(["settings", "setup-report"] + fields)
        }
    }

    public func reached(_ step: SetupStep) {
        recordLocal(step: step.rawValue)
        // Start remains available if the optional status read hangs. A late read cannot turn sharing on.
        if step == .computer && !isReady { generation += 1 }
        if step == .computer, enableAtStart {
            enableAtStart = false
            let version = generation
            pending = Task {
                let result = await run(["settings", "set", "reporting.setup", "true", "--setup"])
                guard generation == version else { return }
                if result.code != 0 {
                    failed = true
                    isOn = false
                    generation += 1
                }
            }
        }
        enqueue([step.rawValue])
    }

    /// Marks setup finished at phone pairing confirmation, drains accepted queued events,
    /// emits `setup_finished`, and turns off reporting. Idempotent while already draining so a second call (for example
    /// tapping Done) awaits the in-flight completion instead of cancelling it. Immediate opt-out (`set(false)`) still
    /// cancels draining.
    public func finish() async {
        if let active = finishingTask {
            await active.value
            return
        }
        recordLocal(step: "finish", outcome: "ok")
        let wasOn = isOn
        let finishVersion = generation
        let queued = pending
        isOn = false
        isReady = true
        paired = true
        guard wasOn else {
            generation += 1
            return
        }
        isFinishing = true
        let task = Task { [run] in
            await queued?.value
            guard generation == finishVersion, isFinishing else { return }
            isFinishing = false
            generation += 1
            _ = await run(["settings", "setup-report", "finish"])
            if finishingTask != nil { finishingTask = nil }
        }
        finishingTask = task
        await task.value
    }

    enum Outcome: String { case ok, failed, cancelled }

    /// The caller holds the completion until the operation ends, including any wait for its first answer.
    func start(_ operation: Operation, at step: SetupStep) -> @MainActor (Outcome) -> Void {
        let version = generation
        let start = ContinuousClock.now
        func report(_ outcome: String) {
            let elapsed = Int((ContinuousClock.now - start).components.seconds)
            recordLocal(step: step.rawValue, operation: operation.rawValue, outcome: outcome, seconds: elapsed)
            guard isOn, generation == version else { return }
            enqueue([
                step.rawValue, operation.rawValue, outcome, String(elapsed),
            ])
        }
        let timer: Task<Void, Never>? =
            isOn
            ? Task {
                do {
                    try await Task.sleep(for: firstStall)
                    while !Task.isCancelled {
                        guard version == generation else { return }
                        report("stalled")
                        try await Task.sleep(for: .seconds(600))
                    }
                } catch {
                    return
                }
            } : nil
        return { outcome in
            timer?.cancel()
            report(Task.isCancelled ? "cancelled" : outcome.rawValue)
        }
    }
}
