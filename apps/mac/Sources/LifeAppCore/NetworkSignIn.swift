import Foundation
import LifeAppWire
import LifeWire
import Observation

/// Drives one local messaging sign-in step by step against `LOCAL_PORT /network/sign-in`.
@MainActor @Observable
public final class NetworkSignIn {
    public enum Phase: Equatable, Sendable {
        case starting
        case step(BridgeSignInStep)
        case sending(BridgeSignInStep)
        case waiting(BridgeSignInStep)
        case done
        case cancelled
        case failed(String)

        init(_ phase: BridgeSignInPhase) {
            switch phase {
            case .starting: self = .starting
            case .step(let step): self = .step(step)
            case .sending(let step): self = .sending(step)
            case .waiting(let step): self = .waiting(step)
            case .done: self = .done
            case .failed(let reason), .needsUpdate(let reason): self = .failed(reason)
            }
        }

        var bridgePhase: BridgeSignInPhase? {
            switch self {
            case .starting: .starting
            case .step(let step): .step(step)
            case .sending(let step): .sending(step)
            case .waiting(let step): .waiting(step)
            case .done: .done
            case .failed(let reason): .failed(reason)
            case .cancelled: nil
            }
        }
    }

    public struct StageProgress: Equatable, Sendable {
        public let label: String
        public let completed: Double
        public let total: Double
    }

    /// Post-login first sync state so a failed initial sync offers repair without demanding another login.
    public enum FirstSyncState: Equatable, Sendable {
        case idle
        case syncing
        case done
        case failed(String)
    }

    /// Browser-based networks that default to Life's isolated external Chrome window on Mac (owner ruling #35).
    public static let externalBrowserNetworks: Set<String> = ["instagram", "messenger", "linkedin"]

    public let network: String
    /// The setup catalog's words for a sign-in, which Windows' page shows too.
    public let words: MessagingWords.SignIn
    public private(set) var phase = Phase.starting
    /// Live server-reported setup stage token while `.starting`, cleared once setup finishes or restarts.
    public private(set) var stage: String?
    /// Post-login first sync state after `.done`.
    public var firstSync = FirstSyncState.idle
    /// Whether this start downloads the messaging server first (the integration's `isHomeserverMissing`): true until
    /// Life's first answer, so a later start (another way) never claims it again.
    public private(set) var isDownloadingServer: Bool
    /// Optional observer notified whenever live sign-in stage changes (used by `NetworkSignInWindow` to refocus Life and update Overview).
    public var onStageChange: (@MainActor (String?) -> Void)?
    private var activeFlow: String?
    private let progress: SetupProgress?
    public typealias StreamingCall =
        @Sendable (SignInRequest, @escaping Status.SignInStageHandler) async throws -> SignInReply

    private let call: StreamingCall
    private var task: Task<Void, Never>?
    private var isStopped = false
    private var runGeneration = 0

    /// True while a sign-in request or wait is actively in progress (used to suppress duplicate sign-in clicks).
    public var isInFlight: Bool {
        switch phase {
        case .starting, .step, .sending, .waiting: return true
        case .done: return firstSync == .syncing
        case .cancelled, .failed: return false
        }
    }

    /// True when this network defaults to Life's isolated external Chrome window on Mac.
    public var usesExternalBrowser: Bool {
        Self.externalBrowserNetworks.contains(network)
    }

    /// True ONLY when WhatsApp's bridge acknowledged the QR scan and moved to a connecting wait without a QR payload.
    public func isScanConnecting(for step: BridgeSignInStep) -> Bool {
        guard network == "whatsapp", step.type == .displayAndWait else { return false }
        guard let display = step.display else { return true }
        if display.type == .nothing { return true }
        return (display.data ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Honest, distinct stage headline for the active browser or setup stage.
    public var liveStageLabel: String? {
        switch stage {
        case "opening_browser": return "Opening…"
        case "waiting_in_chrome": return "Waiting in Chrome…"
        case "verifying": return "Verifying…"
        default: return stageProgress?.label
        }
    }

    public init(
        network: String, words: MessagingWords.SignIn, isDownloadingServer: Bool = false,
        progress: SetupProgress? = nil, call: @escaping @Sendable (SignInRequest) async throws -> SignInReply
    ) {
        self.progress = progress
        self.network = network
        self.words = words
        self.isDownloadingServer = isDownloadingServer
        self.call = { req, _ in try await call(req) }
    }

    public init(
        network: String, words: MessagingWords.SignIn, isDownloadingServer: Bool = false,
        progress: SetupProgress? = nil,
        streamingCall: @escaping StreamingCall
    ) {
        self.progress = progress
        self.network = network
        self.words = words
        self.isDownloadingServer = isDownloadingServer
        self.call = streamingCall
    }

    public func start(flow: String? = nil) {
        task?.cancel()
        runGeneration += 1
        let generation = runGeneration
        isStopped = false
        activeFlow = flow
        stage = nil
        firstSync = .idle
        phase = .starting
        onStageChange?("opening_browser")
        task = Task {
            await run(
                .start(network, flow: flow, useExternalBrowser: usesExternalBrowser ? true : nil),
                generation: generation)
        }
    }

    public func submit(_ answers: [String: String]) {
        guard case .step(let step) = phase else { return }
        task?.cancel()
        runGeneration += 1
        let generation = runGeneration
        stage = nil
        phase = .sending(step)
        let flow = step.type == .appKeys ? activeFlow : nil
        task = Task {
            await run(
                .answering(
                    step, of: network, flow: flow, with: answers,
                    useExternalBrowser: usesExternalBrowser ? true : nil),
                generation: generation)
        }
    }

    /// Cancels active setup or sign-in immediately (aborting the local server request) and lets him retry in place.
    public func cancel() {
        runGeneration += 1
        isStopped = true
        task?.cancel()
        task = nil
        stage = nil
        firstSync = .idle
        phase = .cancelled
        onStageChange?(nil)
    }

    public func stop() {
        runGeneration += 1
        isStopped = true
        task?.cancel()
        task = nil
        stage = nil
        firstSync = .idle
        onStageChange?(nil)
    }

    /// Internal, not private, so the tests drive one exchange to its end with `await`.
    func run(_ first: SignInRequest, generation: Int? = nil) async {
        let ownGeneration = generation ?? runGeneration
        let end = network == "whatsapp" ? progress?.start(.qr, at: .messaging) : nil
        defer {
            if isStopped || Task.isCancelled || ownGeneration != runGeneration {
                end?(.cancelled)
            } else if case .failed = phase {
                end?(.failed)
            } else {
                end?(.ok)
            }
        }
        let perform: StreamingCall = self.call
        let onStage: Status.SignInStageHandler = { [weak self] reported in
            Task { @MainActor [weak self] in
                guard let self, !self.isStopped, self.runGeneration == ownGeneration else { return }
                self.stage = reported
                self.onStageChange?(reported)
            }
        }
        await BridgeSignInMachine.run(
            initial: first,
            config: .init(
                network: network,
                unsupportedSteps: [.unknown],
                needsUpdate: words.needsUpdate,
                unreadable: words.unreadable
            ),
            hooks: .init(
                isActive: { !self.isStopped && !Task.isCancelled && ownGeneration == self.runGeneration },
                currentPhase: { self.phase.bridgePhase },
                onReply: {
                    self.isDownloadingServer = false
                    self.stage = nil
                },
                onPhase: { next in
                    self.phase = Phase(next)
                    if next == .done {
                        self.onStageChange?("done")
                    }
                },
                onError: { error in
                    guard !(error is CancellationError) else { return }
                    self.isDownloadingServer = false
                    self.stage = nil
                    self.phase = self.ending(error)
                    self.onStageChange?(nil)
                }
            ),
            send: { request in
                try await perform(request, onStage)
            }
        )
    }

    /// Live human-readable stage label and deterministic progress for the current server-reported setup stage.
    public var stageProgress: StageProgress? {
        guard let at = words.stages.firstIndex(where: { $0.id == stage }) else { return nil }
        return StageProgress(
            label: words.stages[at].words, completed: Double(at + 1), total: Double(words.stages.count))
    }

    /// The line under "Setting up …" while the first sign-in downloads the messaging server, else none.
    public var startingNote: String? {
        isDownloadingServer ? MessagingWords.on(words.firstTime) : nil
    }

    /// What a waiting step tells him: how to scan a WhatsApp or Telegram code from the phone, else the step's own words.
    public func waitingInstructions(for step: BridgeSignInStep) -> String? {
        step.display?.type == .qrCode ? words.scan[network] ?? step.instructions : step.instructions
    }

    func ending(_ error: any Error) -> Phase {
        switch error {
        case NetworkSignInError.refused(let why):
            return .failed(BridgeSignInMachine.cleanRefusal(why))
        case NetworkSignInError.unreachable:
            return .failed(MessagingWords.on(words.notAnswering))
        default:
            return .failed(error.localizedDescription)
        }
    }
}
