import CryptoKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery

/// The release Life would install, downloaded before he chooses to (`updateDownloads`). Nothing here installs: once he
/// accepts, Sparkle takes the file from this Mac instead of GitHub (`OneFileServer`) and checks its signature again.
@MainActor final class AheadDownload {
    /// What the signed feed says of the file Sparkle would download: the small change from this version, or all of it.
    struct Package: Equatable, Sendable {
        let version: String
        let url: URL
        let size: UInt64
        let signature: String
    }

    /// How long a failed download rests before it is tried again.
    static let restMs: Int64 = 3_600_000
    private let folder: URL
    private let key: String
    private let fetch: @Sendable (Package, URL) async throws -> Void
    private var wanted: Package?
    private var task: Task<Void, Never>?
    private var failedAt: Int64?
    private(set) var ready: Package?

    init(
        folder: URL, key: String,
        fetch: @escaping @Sendable (Package, URL) async throws -> Void = AheadDownload.download
    ) {
        self.folder = folder
        self.key = key
        self.fetch = fetch
    }

    /// Gets `package` ready, once: called at each tick while its offer stands.
    func want(_ package: Package, now: Int64 = Files.now) {
        if wanted != package {
            // The first one since Life started may be there already: `prepare` keeps the right file and deletes any other.
            if wanted != nil { clear() }
            wanted = package
        }
        guard ready == nil, task == nil, failedAt.map({ now - $0 >= Self.restMs }) ?? true else { return }
        let file = fileOf(package)
        task = Task { [weak self, folder, key, fetch] in
            let isReady = await Self.prepare(package, in: folder, file: file, key: key, fetch: fetch)
            guard !Task.isCancelled, let self else { return }
            task = nil
            failedAt = isReady ? nil : Files.now
            ready = isReady ? package : nil
        }
    }

    /// Stops and deletes everything: switched off, skipped, or another release takes its place.
    func clear() {
        pause()
        wanted = nil
        failedAt = nil
        ready = nil
        Files.remove(folder)
    }

    /// He accepted before it was ready: Sparkle downloads it itself.
    func pause() {
        task?.cancel()
        task = nil
    }

    /// The address on this Mac Sparkle takes the ready file from, once. The server keeps the only hold on it: whatever
    /// becomes of this attempt, the next one starts from GitHub and nothing is left behind.
    func handOver(_ url: URL) -> URL? {
        guard let package = ready, package.url == url else {
            pause()
            return nil
        }
        ready = nil
        defer { Files.remove(folder) }
        return OneFileServer.start(fileOf(package))
    }

    private func fileOf(_ package: Package) -> URL {
        folder.appending(path: package.version).appending(path: package.url.lastPathComponent)
    }

    /// Off the main thread: a file from before Life restarted is checked again, never trusted for being there.
    @concurrent nonisolated private static func prepare(
        _ package: Package, in folder: URL, file: URL, key: String,
        fetch: @Sendable (Package, URL) async throws -> Void
    ) async -> Bool {
        do {
            if isGenuine(file, package, key: key) { return true }
            try Task.checkCancellation()
            Files.remove(folder)
            try Files.prepare(folder)
            try Files.prepare(file.deletingLastPathComponent())
            guard hasRoom(for: package.size, in: folder) else { return false }
            try await fetch(package, file)
            try Task.checkCancellation()
            if isGenuine(file, package, key: key) { return true }
            Files.remove(file)
        } catch {
            if !Task.isCancelled { HelperRead.log(error) }
        }
        return false
    }

    /// The size and the release's own signature, as Sparkle checks them.
    nonisolated static func isGenuine(_ file: URL, _ package: Package, key: String) -> Bool {
        guard FileManager.default.fileExists(atPath: file.path), let raw = Data(base64Encoded: key),
            let signature = Data(base64Encoded: package.signature)
        else { return false }
        do {
            let bytes = try Data(contentsOf: file, options: .alwaysMapped)
            return try UInt64(bytes.count) == package.size
                && Curve25519.Signing.PublicKey(rawRepresentation: raw).isValidSignature(signature, for: bytes)
        } catch {
            HelperRead.log(error)
            return false
        }
    }

    /// Room for the file, and for the update that follows: the app unpacked, and the copy of this version.
    nonisolated private static func hasRoom(for size: UInt64, in folder: URL) -> Bool {
        do {
            let values = try folder.resourceValues(forKeys: [.volumeAvailableCapacityKey])
            return UInt64(max(0, values.volumeAvailableCapacity ?? 0)) > size + 5_000_000_000
        } catch {
            HelperRead.log(error)
            return false
        }
    }

    /// Privacy: GitHub sees this Mac's IP address and the release's own address, as when Sparkle downloads it. Off with
    /// `updateDownloads` or `updateChecks`. Never over a phone's hotspot or in Low Data Mode: it waits for another network.
    @concurrent nonisolated static func download(_ package: Package, to file: URL) async throws {
        let settings = URLSessionConfiguration.ephemeral
        settings.allowsExpensiveNetworkAccess = false
        settings.allowsConstrainedNetworkAccess = false
        settings.waitsForConnectivity = true
        settings.timeoutIntervalForResource = 6 * 3600
        let session = URLSession(configuration: settings)
        defer { session.finishTasksAndInvalidate() }
        let (temporary, response) = try await session.download(from: package.url)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            Files.remove(temporary)
            throw URLError(.badServerResponse)
        }
        try FileManager.default.moveItem(at: temporary, to: file)
    }
}
