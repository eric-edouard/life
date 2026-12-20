import Foundation
import LifeAppWire
import Observation

/// Drives one local messaging sign-in step by step against `LOCAL_PORT /network/sign-in`.
@MainActor @Observable
public final class NetworkSignIn {
    public enum Phase: Equatable, Sendable {
        case starting
        case step(SignInStep)
        case sending(SignInStep)
        case waiting(SignInStep)
        case done
        case cancelled
        case failed(String)
    }

    public struct StageProgress: Equatable, Sendable {
        public let label: String
        public let completed: Double
        public let total: Double
    }

    public let network: String
    public private(set) var phase = Phase.starting
    /// Live server-reported setup stage token while `.starting`, cleared once setup finishes or restarts.
    public private(set) var stage: String?
    /// Whether this start downloads the messaging server first (the integration's `isHomeserverMissing`): true until
    /// Life's first answer, so a later start (another way) never claims it again.
    public private(set) var isDownloadingServer: Bool
    private var activeFlow: String?
    private let progress: SetupProgress?
    public typealias StreamingCall =
        @Sendable (SignInRequest, @escaping Status.SignInStageHandler) async throws -> SignInReply

    private let call: StreamingCall
    private var task: Task<Void, Never>?
    private var isStopped = false
    private var runGeneration = 0

    public init(
        network: String, isDownloadingServer: Bool = false,
        progress: SetupProgress? = nil, call: @escaping @Sendable (SignInRequest) async throws -> SignInReply
    ) {
        self.progress = progress
        self.network = network
        self.isDownloadingServer = isDownloadingServer
        self.call = { req, _ in try await call(req) }
    }

    public init(
        network: String, isDownloadingServer: Bool = false,
        progress: SetupProgress? = nil,
        streamingCall: @escaping StreamingCall
    ) {
        self.progress = progress
        self.network = network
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
        phase = .starting
        task = Task { await run(.start(network, flow: flow), generation: generation) }
    }

    public func submit(_ answers: [String: String]) {
        guard case .step(let step) = phase else { return }
        task?.cancel()
        runGeneration += 1
        let generation = runGeneration
        stage = nil
        phase = .sending(step)
        let flow = step.type == .appKeys ? activeFlow : nil
        task = Task { await run(.answering(step, of: network, flow: flow, with: answers), generation: generation) }
    }

    /// Cancels active setup or sign-in immediately (aborting the local server request) and lets him retry in place.
    public func cancel() {
        runGeneration += 1
        isStopped = true
        task?.cancel()
        task = nil
        stage = nil
        phase = .cancelled
    }

    public func stop() {
        runGeneration += 1
        isStopped = true
        task?.cancel()
        task = nil
        stage = nil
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
        var request = first
        while !isStopped, !Task.isCancelled, ownGeneration == runGeneration {
            let reply: SignInReply
            do {
                reply = try await call(request) { [weak self] reported in
                    Task { @MainActor [weak self] in
                        guard let self, !self.isStopped, self.runGeneration == ownGeneration else { return }
                        self.stage = reported
                    }
                }
                guard !isStopped, !Task.isCancelled, ownGeneration == runGeneration else { return }
                isDownloadingServer = false
                stage = nil
            } catch {
                guard !isStopped, !Task.isCancelled, ownGeneration == runGeneration, !(error is CancellationError)
                else { return }
                isDownloadingServer = false
                stage = nil
                phase = Self.ending(error)
                return
            }
            guard !isStopped, !Task.isCancelled, ownGeneration == runGeneration else { return }
            switch reply {
            case .done:
                phase = .done
                return
            case .step(let step) where step.type == .displayAndWait:
                phase = .waiting(step)
                request = .answering(step, of: network, with: nil)
            case .step(let step) where step.type == .unknown:
                phase = .failed("This sign-in step needs a newer Life app. Update Life, then try again.")
                return
            case .step(let step):
                phase = .step(step)
                return
            case .waiting:
                guard case .waiting(let step) = phase else {
                    phase = .failed("Life's sign-in response couldn't be read.")
                    return
                }
                request = .answering(step, of: network, with: nil)
            }
        }
    }

    /// Live human-readable stage label and deterministic progress for the current server-reported setup stage.
    public var stageProgress: StageProgress? {
        switch stage {
        case "installing_python":
            return StageProgress(label: "Installing private Python runtime…", completed: 1, total: 6)
        case "installing_server":
            return StageProgress(label: "Downloading private messaging server…", completed: 2, total: 6)
        case "configuring":
            return StageProgress(label: "Configuring messaging bridge…", completed: 3, total: 6)
        case "starting_server":
            return StageProgress(label: "Starting local messaging server…", completed: 4, total: 6)
        case "waiting_bridge":
            return StageProgress(label: "Waiting for the bridge to answer…", completed: 5, total: 6)
        case "starting_login":
            return StageProgress(label: "Requesting sign-in instructions…", completed: 6, total: 6)
        default:
            return nil
        }
    }

    /// The line under "Setting up …" while the first sign-in downloads the messaging server, else none.
    public var startingNote: String? {
        isDownloadingServer
            ? "First, Life installs Python and a private messaging server on this Mac. Then it requests sign-in. This can take several minutes."
            : nil
    }

    /// What a waiting step tells him: how to scan a WhatsApp or Telegram code from the phone, else the step's own words.
    public func waitingInstructions(for step: SignInStep) -> String? {
        if step.display?.type == .qr {
            switch network {
            case "whatsapp":
                return "Open WhatsApp on your phone → Settings → Linked Devices → Link a Device, then scan this code."
            case "telegram":
                return "Open Telegram on your phone → Settings → Devices → Link Desktop Device, then scan this code."
            default:
                break
            }
        }
        return step.instructions
    }

    public static func ending(_ error: any Error) -> Phase {
        switch error {
        case NetworkSignInError.refused(let why):
            return .failed(why.hasPrefix("Not done: ") ? String(why.dropFirst("Not done: ".count)) : why)
        case NetworkSignInError.unreachable:
            return .failed("Life isn't answering on this Mac right now.")
        default:
            return .failed(error.localizedDescription)
        }
    }
}

/// Checks that a web sign-in navigation stays on public `https:` (or `about:blank`), never local/file/custom schemes.
public enum WebNavigationPolicy {
    private static let blockedHosts: Set<String> = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]

    /// Passkeys can't work in an app's web view (no WebAuthn entitlement): a site offering one spins forever. Delete
    /// `PublicKeyCredential` so `'PublicKeyCredential' in window` is false, and reject `publicKey` calls on
    /// `navigator.credentials` with `NotSupportedError` so server-forced passkey screens fall back to password or code.
    public static let noPasskeys = """
        (() => {
          try {
            if (!delete window.PublicKeyCredential) {
              Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true });
            }
          } catch (e) {}
          try {
            const creds = navigator.credentials;
            const target = creds && (Object.getPrototypeOf(creds) || creds);
            if (target) {
              for (const m of ['get', 'create']) {
                const orig = target[m];
                if (typeof orig === 'function') {
                  Object.defineProperty(target, m, {
                    configurable: true,
                    writable: true,
                    value: function (opts) {
                      if (opts && opts.publicKey) {
                        return Promise.reject(
                          new DOMException('Passkeys are not supported in this window.', 'NotSupportedError'));
                      }
                      return orig.apply(this, arguments);
                    },
                  });
                }
              }
            }
          } catch (e) {}
        })();
        """

    public static func isAllowed(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" { return true }
        guard let scheme = url.scheme?.lowercased(), scheme == "https",
            let host = url.host?.lowercased(), !host.isEmpty
        else { return false }
        let trimmed = host.hasSuffix(".") ? String(host.dropLast()) : host
        if blockedHosts.contains(trimmed) || trimmed.hasSuffix(".localhost") { return false }
        if trimmed.hasPrefix("127.") { return false }
        return true
    }
}
