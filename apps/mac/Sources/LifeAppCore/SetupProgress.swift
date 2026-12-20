import Foundation
import LifeAppWire
import Observation

/// Only fixed setup events reach the helper. It checks the stored switch and phone again before every capture.
@MainActor @Observable
public final class SetupProgress {
    enum Operation: String {
        case folders = "backup-folders"
        case google = "connect-google"
        case claude = "sign-in-claude"
        case codex = "sign-in-codex"
        case openRouter = "sign-in-openrouter"
        case sources = "sources-save"
        case voice = "voice-sign-in-chatgpt"
        case enable = "whatsapp-enable"
        case qr = "whatsapp-qr"
    }

    private let run: @MainActor ([String]) async -> SetupHost.Ran
    private let firstStall: Duration
    private(set) var pending: Task<Void, Never>?
    private var generation = 0
    public private(set) var isReady = false
    public private(set) var isOn = false
    public private(set) var isSaving = false
    public private(set) var failed = false
    public private(set) var paired = false

    public init(firstStall: Duration = .seconds(120), run: @escaping @MainActor ([String]) async -> SetupHost.Ran) {
        self.run = run
        self.firstStall = firstStall
    }

    public func read() async {
        let version = generation
        let result = await run(["settings", "setup-report", "status"])
        guard version == generation, !isSaving else { return }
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
        generation += 1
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

    // Keep Start ahead of the next page without making setup wait on PostHog.
    private func enqueue(_ fields: [String]) {
        guard isOn else { return }
        let version = generation
        pending = Task { [pending] in
            await pending?.value
            guard version == generation, isOn else { return }
            _ = await run(["settings", "setup-report"] + fields)
        }
    }

    public func reached(_ step: SetupStep) {
        // Start remains available if the optional status read hangs. A late read cannot turn sharing on.
        if step == .computer && !isReady { generation += 1 }
        enqueue([step.rawValue])
    }

    public func stopAtPairing() async {
        generation += 1
        isOn = false
        isReady = true
        paired = true
        _ = await run(["settings", "setup-report", "status"])
    }

    enum Outcome: String { case ok, failed, cancelled }

    /// The caller holds the completion until the operation ends, including any wait for its first answer.
    func start(_ operation: Operation, at step: SetupStep) -> @MainActor (Outcome) -> Void {
        guard isOn else { return { _ in } }
        let version = generation
        let start = ContinuousClock.now
        func report(_ outcome: String) {
            guard generation == version else { return }
            enqueue([
                step.rawValue, operation.rawValue, outcome, String((ContinuousClock.now - start).components.seconds),
            ])
        }
        let timer = Task {
            try await Task.sleep(for: firstStall)
            while !Task.isCancelled {
                guard version == generation else { return }
                report("stalled")
                try await Task.sleep(for: .seconds(600))
            }
        }
        return { outcome in
            timer.cancel()
            report(Task.isCancelled ? "cancelled" : outcome.rawValue)
        }
    }
}
