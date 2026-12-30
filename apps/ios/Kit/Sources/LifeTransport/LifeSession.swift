import Foundation
import Darwin
import LifeWire
import Synchronization
import os

/// Calls in this process share one refresh task. The app and notification extension lock the same file
/// and reload the Keychain inside that lock before spending a rotating refresh token.
public actor LifeSession {
    /// A token with less than this left is replaced before it is used.
    private static let margin: TimeInterval = 60
    private static let log = Logger(subsystem: "app.life", category: "session")

    private let lockURL: URL?
    private let store: any TokenStore
    private let oauth: LifeOAuth
    private let now: @Sendable () -> Date
    /// The refresh under way, with the pairing it is for: a caller for another pairing never waits on it.
    private var refreshing: (pairing: LifeEndpoint, task: Task<LifeTokens, any Error>)?

    /// The direct host rejects counters received out of order. Serialize only activity writes on this session.
    private var activityWrite: Task<Void, any Error>?

    func registerActivity(_ send: @escaping @Sendable () async throws -> Void) async throws {
        let task = Task { [activityWrite] in
            _ = await activityWrite?.result
            try Task.checkCancellation()
            try await send()
        }
        activityWrite = task
        try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    public init(
        store: any TokenStore, lockURL: URL? = nil, oauth: LifeOAuth = LifeOAuth(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.lockURL = lockURL
        self.store = store
        self.oauth = oauth
        self.now = now
    }

    /// The pairing held now with `target` (nil: unconstrained): a call binds its bearer and any refresh to it, so a
    /// same-origin re-pair never redirects a queued read to the new pairing.
    public func pairing(for target: PairingTarget? = nil) throws -> LifeEndpoint {
        let held = try credentials()
        guard target?.admits(held.endpoint) != false else { throw MCPError.notPaired }
        return held.endpoint
    }

    /// The bearer of `pairing` (nil: the one held now): never another pairing's, so a call decided under one is
    /// refused, not sent, once the phone is paired again, with another Life or the same one at the same address.
    public func bearer(of pairing: LifeEndpoint? = nil) async throws -> String {
        let held = try credentials(of: pairing)
        guard held.tokens.expiresAt.timeIntervalSince(now()) < Self.margin else { return held.tokens.access }
        return try await refreshed(from: held)
    }

    /// The bearer of `pairing` after Life refused `rejected` (a 401): the one a refresh already made, else a new one.
    public func refreshed(rejecting rejected: String, of pairing: LifeEndpoint? = nil) async throws -> String {
        _ = store.reload()
        let held = try credentials(of: pairing)
        return held.tokens.access == rejected ? try await refreshed(from: held) : held.tokens.access
    }

    private func credentials(of pairing: LifeEndpoint? = nil) throws -> LifeCredentials {
        guard let held = store.load(), pairing.map({ $0 == held.endpoint }) != false else { throw MCPError.notPaired }
        return held
    }

    private static func acquire(_ url: URL?) async throws -> Int32? {
        guard let url else { return nil }
        let fd = open(url.path, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw URLError(.cannotOpenFile) }
        do {
            for _ in 0..<300 {
                if flock(fd, LOCK_EX | LOCK_NB) == 0 { return fd }
                guard errno == EWOULDBLOCK else { throw URLError(.cannotOpenFile) }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw URLError(.timedOut)
        } catch { close(fd); throw error }
    }

    private func refreshed(from held: LifeCredentials) async throws -> String {
        let pairing = held.endpoint
        if let refreshing, refreshing.pairing == pairing {
            return try await Self.awaitCancellable(refreshing.task).access
        }
        let (store, oauth) = (store, oauth)
        // Kept inside the task, so every caller waiting on it gets the same end: whoever asks after it ends finds the new
        // tokens, never the replaced ones.
        let task = Task {
            // The extension shares the rotating refresh token. Never block a cooperative thread on another process.
            let descriptor = try await Self.acquire(lockURL)
            defer { if let descriptor { close(descriptor) } }
            guard let current = store.reload(), current.endpoint == pairing else { throw MCPError.notPaired }
            if current.tokens.refresh != held.tokens.refresh { return current.tokens }
            do {
                let tokens = try await oauth.refresh(held)
                // Kept only while this pairing still holds: a refresh never brings back the last one.
                if store.load()?.endpoint == pairing,
                    !store.save(LifeCredentials(endpoint: held.endpoint, tokens: tokens))
                {
                    Self.log.error("Failed to save refreshed tokens")
                }
                return tokens
            } catch MCPError.unknownPhone {
                // Refused because another process already used this refresh token: it saved newer tokens, which hold.
                guard let saved = store.reload(), saved.endpoint == pairing else { throw MCPError.notPaired }
                if saved.tokens.refresh != held.tokens.refresh { return saved.tokens }
                throw MCPError.unknownPhone
            }
        }
        refreshing = (pairing, task)
        Task {
            do { _ = try await task.value } catch {}
            self.clearRefreshing(task)
        }
        return try await Self.awaitCancellable(task).access
    }

    private func clearRefreshing(_ task: Task<LifeTokens, any Error>) {
        if refreshing?.task == task { refreshing = nil }
    }

    /// Waits for the shared refresh `task` while unblocking immediately on caller cancellation,
    /// without cancelling the shared token rotation itself.
    private static func awaitCancellable(_ task: Task<LifeTokens, any Error>) async throws -> LifeTokens {
        try Task.checkCancellation()
        let state = Mutex<(continuation: CheckedContinuation<LifeTokens, any Error>?, cancelled: Bool)>((nil, false))
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let shouldCancel = state.withLock { s -> Bool in
                    if s.cancelled { return true }
                    s.continuation = continuation
                    return false
                }
                if shouldCancel {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                Task {
                    let result: Result<LifeTokens, any Error>
                    do {
                        result = .success(try await task.value)
                    } catch {
                        result = .failure(error)
                    }
                    if let c = state.withLock({ $0.continuation.take() }) {
                        c.resume(with: result)
                    }
                }
            }
        } onCancel: {
            let c = state.withLock { s -> CheckedContinuation<LifeTokens, any Error>? in
                s.cancelled = true
                return s.continuation.take()
            }
            c?.resume(throwing: CancellationError())
        }
    }
}
