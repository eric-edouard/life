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
        case failed(String)
    }

    public let network: String
    public private(set) var phase = Phase.starting
    /// Whether this start downloads the messaging server first (the integration's `isHomeserverMissing`): true until
    /// Life's first answer, so a later start (another way) never claims it again.
    public private(set) var isDownloadingServer: Bool
    private var activeFlow: String?
    private let progress: SetupProgress?
    private let call: @Sendable (SignInRequest) async throws -> SignInReply
    private var task: Task<Void, Never>?
    private var isStopped = false

    public init(
        network: String, isDownloadingServer: Bool = false,
        progress: SetupProgress? = nil, call: @escaping @Sendable (SignInRequest) async throws -> SignInReply
    ) {
        self.progress = progress
        self.network = network
        self.isDownloadingServer = isDownloadingServer
        self.call = call
    }

    public func start(flow: String? = nil) {
        task?.cancel()
        isStopped = false
        activeFlow = flow
        phase = .starting
        task = Task { await run(.start(network, flow: flow)) }
    }

    public func submit(_ answers: [String: String]) {
        guard case .step(let step) = phase else { return }
        task?.cancel()
        phase = .sending(step)
        let flow = step.type == .appKeys ? activeFlow : nil
        task = Task { await run(.answering(step, of: network, flow: flow, with: answers)) }
    }

    public func stop() {
        isStopped = true
        task?.cancel()
        task = nil
    }

    /// Internal, not private, so the tests drive one exchange to its end with `await`.
    func run(_ first: SignInRequest) async {
        let end = network == "whatsapp" ? progress?.start(.qr, at: .messaging) : nil
        defer {
            if isStopped || Task.isCancelled {
                end?(.cancelled)
            } else if case .failed = phase {
                end?(.failed)
            } else {
                end?(.ok)
            }
        }
        var request = first
        while !isStopped, !Task.isCancelled {
            let reply: SignInReply
            do {
                reply = try await call(request)
                isDownloadingServer = false
            } catch {
                isDownloadingServer = false
                if isStopped || Task.isCancelled { return }
                phase = Self.ending(error)
                return
            }
            if isStopped || Task.isCancelled { return }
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
