import AudioPipeline
import Capture
import CaptureTypes
import CryptoKit
import Darwin
import Foundation
import Glance
import HeyLife
import LiveKitWakeWord
import PendantProtocol
import ServerAPI
import Synchronization
import Timeline

/// One live page as heard (`HeyLifeVoice`): its level, when it ended, where it starts on the Pendant's clock, its frames'
/// levels and its 16 kHz audio.
typealias LiveLevel =
    @Sendable (_ level: Double, _ at: Date, _ start: Date?, _ frames: [Double], _ pcm: [Int16]) -> Void

nonisolated private struct GateState: Sendable {
    var isEnabled = false
    var isConnected = false
    var isLoaded = false
    var isBusy = false
    var droppedPages = 0
    var pairingGeneration: UInt64 = 0
    var syncedThreshold: Float?
    var loadedModelSha: String?
    var onWakeCandidate: (@Sendable (_ start: Date, _ end: Date) -> Void)?
    /// Called with each page's loudness (0 to 1), when it ended, and, with the Pendant's clock, where it starts on it
    /// and each 100 ms frame's level (`HeyLifeSpeechEnd`), only while set: while a "Hey Life" ask listens.
    var onLevel: LiveLevel?
    /// Non-blocking phone quiet/dictation guard for per-page live levels and wake candidate fast-path.
    var isQuietNow: (@Sendable (_ range: Range<CaptureInstant>, _ now: Date) -> Bool)?
    /// Full SQLite phone quiet/dictation guard checked only when a wake candidate passes `isQuietNow`.
    var isQuiet: (@Sendable (_ range: Range<CaptureInstant>, _ now: Date) async -> Bool)?
    var active: Bool { isEnabled && isConnected }
}

nonisolated private struct CachedMeta: Codable, Sendable {
    var sha256: String
    var threshold: Float
    var name: String
    var file: String?
}

/// Hears "Hey Life" on the pendant's live pages and says so (`setOnWakeCandidate`).
///
/// Runs only when `voice.heyLife` is enabled AND a pendant is connected and sending audio live. Downloads the owner's
/// private ONNX model from their Mac (`GET /wake-model`) into excluded local storage, runs on CPU only (safe in iOS
/// background), drops incoming pages immediately when busy so storage and ACK are never delayed, and releases all
/// model memory on disconnect or disable. What a candidate starts is its caller's (`LifeApp`). Its events keep their
/// first name, `hey_life.shadow.*`, so the logs of every build read as one.
final class HeyLifeDetector {
    nonisolated private let worker: DetectorWorker
    /// Which of the pendant's frames are speech, for the live pages here and the kept audio a wake opens with.
    nonisolated let voice = HeyLifeVoice { appEvent("hey_life.voice_failed", ["error": String(describing: $0)]) }
    private var syncTask: Task<Void, Never>?

    init(cacheDirectory: URL = HeyLifeDetector.defaultCacheDirectory()) {
        worker = DetectorWorker(voice: voice, cacheDirectory: cacheDirectory)
    }

    /// Sets the best-effort callback invoked when a wake candidate crosses the threshold.
    nonisolated func setOnWakeCandidate(_ handler: (@Sendable (_ start: Date, _ end: Date) -> Void)?) {
        worker.gate.withLock { $0.onWakeCandidate = handler }
    }

    /// Hears each live page's loudness while `handler` is set (`HeyLifeAsks.heard(level:at:joinGap:)`,
    /// `HeyLifeSpeechEnd`); nil stops it.
    nonisolated func setOnLevel(_ handler: LiveLevel?) {
        worker.gate.withLock { $0.onLevel = handler }
    }

    /// Sets the phone quiet/dictation guards: `now` runs synchronously on every live page (`onLevel`) and as the
    /// wake-candidate fast path; `full` runs only when a wake candidate fires and `now` returned false.
    nonisolated func setIsQuiet(
        now: (@Sendable (_ range: Range<CaptureInstant>, _ now: Date) -> Bool)?,
        full: (@Sendable (_ range: Range<CaptureInstant>, _ now: Date) async -> Bool)?
    ) {
        worker.gate.withLock {
            $0.isQuietNow = now
            $0.isQuiet = full
        }
    }

    /// Updates the `voice.heyLife` switch state, optional synced threshold, optional active model SHA, and server client.
    /// Must be called on MainActor.
    func setEnabled(
        _ enabled: Bool, threshold: Float? = nil, modelSha: String? = nil, client: ServerClient?
    ) {
        let validThreshold = threshold.flatMap { $0.isFinite && (0.5...0.99).contains($0) ? $0 : nil }
        let normalizedSha = modelSha?.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetSha = (normalizedSha?.isEmpty == false) ? normalizedSha : nil
        let transition = worker.gate.withLock {
            state -> (wasActive: Bool, nowActive: Bool, isLoaded: Bool, loadedSha: String?) in
            let was = state.active
            state.isEnabled = enabled
            if let validThreshold {
                state.syncedThreshold = validThreshold
            }
            return (was, state.active, state.isLoaded, state.loadedModelSha)
        }
        if transition.nowActive, transition.wasActive, transition.isLoaded {
            if let targetSha, targetSha != transition.loadedSha, syncTask == nil, client != nil {
                syncTask = Task { [weak self] in
                    await self?.prepareAndLoad(client: client, isHotSwap: true, expectedTargetSha: targetSha)
                    if !Task.isCancelled {
                        self?.syncTask = nil
                    }
                }
            } else if let validThreshold {
                Task(priority: .utility) { [weak worker] in
                    await worker?.updateThreshold(validThreshold)
                }
            }
            return
        }
        apply(wasActive: transition.wasActive, nowActive: transition.nowActive, reason: "disabled", client: client)
    }

    /// Updates the Pendant connection state. Activates on a ready Limitless Pendant or a live-streaming custody Omi.
    func setConnection(
        _ connection: ConnectionState, kind: DeviceKind?, isOmiLive: Bool = false, client: ServerClient?
    ) {
        let ready: Bool
        if case .ready = connection, kind?.traits.pushesPages == true || isOmiLive {
            ready = true
        } else {
            ready = false
        }
        let transition = worker.gate.withLock { state -> (wasActive: Bool, nowActive: Bool) in
            let was = state.active
            state.isConnected = ready
            return (was, state.active)
        }
        apply(wasActive: transition.wasActive, nowActive: transition.nowActive, reason: "disconnected", client: client)
    }

    /// Non-blocking entry point invoked from `DrainCoordinator` right after `PageSink.persist` succeeds.
    /// Drops the page immediately if inactive, unloaded, or busy.
    nonisolated func observe(_ page: StoredAudioPage) {
        let accepted = worker.gate.withLock { state -> Bool in
            guard state.active, state.isLoaded else { return false }
            if state.isBusy {
                state.droppedPages += 1
                return false
            }
            state.isBusy = true
            return true
        }
        guard accepted else { return }
        Task(priority: .utility) { [weak worker] in
            await worker?.process(page)
        }
    }

    /// Disables detection, unloads the model, and removes any cached model files on pairing change or server forget.
    func resetForPairingChange() {
        syncTask?.cancel()
        syncTask = nil
        worker.gate.withLock {
            $0.isEnabled = false
            $0.isLoaded = false
            $0.syncedThreshold = nil
            $0.loadedModelSha = nil
            $0.pairingGeneration &+= 1
        }
        Task(priority: .utility) { [weak worker] in
            await worker?.resetForPairingChange()
        }
    }

    private func apply(wasActive: Bool, nowActive: Bool, reason: String, client: ServerClient?) {
        let needsLoad = nowActive && (!wasActive || (!worker.gate.withLock { $0.isLoaded } && syncTask == nil))
        if needsLoad {
            syncTask?.cancel()
            syncTask = Task { [weak self] in
                await self?.prepareAndLoad(client: client)
                if !Task.isCancelled {
                    self?.syncTask = nil
                }
            }
        } else if !nowActive && wasActive {
            syncTask?.cancel()
            syncTask = nil
            worker.gate.withLock {
                $0.isLoaded = false
                $0.loadedModelSha = nil
            }
            Task(priority: .utility) { [weak worker] in
                await worker?.unload(reason: reason)
            }
        }
    }

    private func prepareAndLoad(
        client: ServerClient?, isHotSwap: Bool = false, expectedTargetSha: String? = nil
    ) async {
        let generation = worker.gate.withLock { $0.pairingGeneration }
        let cachedEtag = await worker.cachedEtagIfModelPresent()
        var downloaded: (data: Data, meta: CachedMeta)?
        var downloadOutcome = client == nil ? "no_client" : "skipped"
        if let client {
            do {
                switch try await client.downloadWakeModel(ifNoneMatch: cachedEtag) {
                case .downloaded(let data, let sha256, let threshold, let name):
                    downloadOutcome = "downloaded"
                    downloaded = (data, CachedMeta(sha256: sha256, threshold: threshold, name: name, file: nil))
                case .notModified:
                    downloadOutcome = "not_modified"
                case .notFound:
                    downloadOutcome = "not_found"
                }
            } catch {
                downloadOutcome = error.isOfflineOrCancelled ? "offline_or_cancelled" : "error"
                if !error.isOfflineOrCancelled {
                    appEvent("hey_life.shadow.sync_failed", ["error": String(describing: error)])
                }
            }
        }
        guard !Task.isCancelled else { return }
        guard worker.gate.withLock({ $0.active && $0.pairingGeneration == generation }) else { return }
        await worker.commitAndLoad(
            downloaded: downloaded,
            generation: generation,
            isHotSwap: isHotSwap,
            expectedTargetSha: expectedTargetSha,
            downloadOutcome: downloadOutcome)
    }

    nonisolated private static func defaultCacheDirectory() -> URL {
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("wake-model", isDirectory: true)
    }
}

private actor DetectorWorker {
    private static let healthIntervalPages = 100
    private static let modelKey = "hey_life"

    nonisolated let gate = Mutex(GateState())
    private let queue = DispatchSerialQueue(label: "com.ericedouard.life.hey-life-shadow", qos: .utility)
    private let cacheDirectory: URL
    private let voice: HeyLifeVoice

    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private var model: WakeWordModel?
    private var decoder: LiveOpusDecoder?
    private var threshold: Float = 0.94
    private var modelName = "none"
    private var loadedSha = ""
    private var lastPageIndex: UInt64?
    private var wakeGate = HeyLifeWakeGate()
    private var windowStartMillis: Int64?
    private var windowEndMillis: Int64?
    private var pagesProcessed = 0
    private var candidatesFound = 0
    private var totalWorkMillis: Double = 0
    private var maxWorkMillis: Double = 0

    init(voice: HeyLifeVoice, cacheDirectory: URL) {
        self.voice = voice
        self.cacheDirectory = cacheDirectory
    }

    func readCachedMeta() -> CachedMeta? {
        guard FileManager.default.fileExists(atPath: metaFileURL.path) else { return nil }
        do {
            let data = try Data(contentsOf: metaFileURL)
            return try JSONDecoder().decode(CachedMeta.self, from: data)
        } catch {
            appEvent("hey_life.shadow.meta_read_failed", ["error": String(describing: error)])
            return nil
        }
    }

    /// Returns the cached ETag only when the referenced ONNX file actually exists on disk,
    /// preventing a 304 Not Modified deadlock when `meta.json` outlives its model file.
    func cachedEtagIfModelPresent() -> String? {
        guard let meta = readCachedMeta(),
            let activeURL = currentModelFileURL(for: meta),
            FileManager.default.fileExists(atPath: activeURL.path)
        else { return nil }
        return meta.sha256
    }

    func commitAndLoad(
        downloaded: (data: Data, meta: CachedMeta)?,
        generation: UInt64,
        isHotSwap: Bool = false,
        expectedTargetSha: String? = nil,
        downloadOutcome: String = "unknown"
    ) {
        guard !Task.isCancelled else { return }
        guard gate.withLock({ $0.active && $0.pairingGeneration == generation }) else { return }
        if let downloaded {
            let actualSha = Self.sha256Hex(downloaded.data)
            let expectedSha = Self.shaPrefix(of: downloaded.meta.sha256)
            guard expectedSha.count == 64, actualSha == expectedSha else {
                appEvent(
                    "hey_life.shadow.hot_swap_failed",
                    ["reason": "sha_mismatch", "expected": expectedSha, "actual": actualSha])
                return
            }
            if let expectedTargetSha, actualSha != expectedTargetSha {
                appEvent(
                    "hey_life.shadow.hot_swap_failed",
                    ["reason": "target_sha_mismatch", "expected": expectedTargetSha, "actual": actualSha])
                return
            }
            // Write content-addressed candidate file, load + smoke-test it, then atomically flip meta.json.
            let candidateFile = "model-\(actualSha).onnx"
            let candidateURL = cacheDirectory.appendingPathComponent(candidateFile)
            var committed = false
            defer {
                if !committed,
                    let active = currentModelFileURL(for: readCachedMeta()),
                    candidateURL != active
                {
                    do {
                        try FileManager.default.removeItem(at: candidateURL)
                    } catch {
                        appEvent("hey_life.shadow.cleanup_failed", ["error": "\(error)"])
                    }
                }
            }
            do {
                try ensureCacheDirectory()
                try downloaded.data.write(to: candidateURL, options: .atomic)
                let loaded = try loadAndSmokeTest(url: candidateURL)
                let opus = try LiveOpusDecoder()
                guard !Task.isCancelled, gate.withLock({ $0.active && $0.pairingGeneration == generation }) else {
                    return
                }
                if pagesProcessed > 0 { emitHealth() }
                var nextMeta = downloaded.meta
                nextMeta.file = candidateFile
                try saveMeta(nextMeta)
                committed = true
                pruneUnusedModelFiles(keeping: candidateFile)
                installLoaded(loaded, opus: opus, meta: nextMeta, sha: actualSha)
            } catch {
                appEvent(
                    isHotSwap ? "hey_life.shadow.hot_swap_failed" : "hey_life.shadow.load_failed",
                    ["error": String(describing: error)])
                if !isHotSwap, model == nil {
                    gate.withLock {
                        $0.isLoaded = false
                        $0.loadedModelSha = nil
                    }
                }
            }
            return
        }
        if isHotSwap, model != nil {
            return
        }
        guard let meta = readCachedMeta() else {
            appEvent("hey_life.shadow.no_model", ["reason": "no_meta", "download": downloadOutcome])
            return
        }
        guard let activeURL = currentModelFileURL(for: meta),
            FileManager.default.fileExists(atPath: activeURL.path)
        else {
            appEvent(
                "hey_life.shadow.no_model",
                [
                    "reason": "missing_file",
                    "file": meta.file ?? "unset",
                    "download": downloadOutcome,
                ])
            return
        }
        load(url: activeURL, meta: meta)
    }

    func unload(reason: String) {
        if pagesProcessed > 0 { emitHealth() }
        let wasLoaded = model != nil
        model = nil
        decoder = nil
        loadedSha = ""
        lastPageIndex = nil
        wakeGate.reset()
        windowStartMillis = nil
        windowEndMillis = nil
        if wasLoaded {
            appEvent(
                "hey_life.shadow.unloaded",
                ["reason": reason, "rss_after_mb": String(format: "%.1f", Self.footprintMB())])
        }
    }

    func updateThreshold(_ next: Float) {
        guard gate.withLock({ $0.active && $0.isLoaded }) else { return }
        guard abs(next - threshold) > 0.0005 else { return }
        // Flush the current coverage window under the old threshold before switching.
        if pagesProcessed > 0 { emitHealth() }
        threshold = next
        if var meta = readCachedMeta() {
            meta.threshold = next
            do {
                try saveMeta(meta)
            } catch {
                appEvent("hey_life.shadow.meta_save_failed", ["error": "\(error)"])
            }
        }
        appEvent(
            "hey_life.shadow.threshold_updated",
            ["threshold": String(format: "%.3f", next)])
    }

    func resetForPairingChange() {
        unload(reason: "pairing_reset")
        clearCache()
    }

    func process(_ page: StoredAudioPage) async {
        defer { gate.withLock { $0.isBusy = false } }
        guard let model, decoder != nil else { return }
        let started = ContinuousClock.now
        if let prev = lastPageIndex, page.pageIndex != prev + 1 {
            // Close the prior coverage window before a discontinuity so outages never appear covered.
            if pagesProcessed > 0 { emitHealth() }
            model.reset()
            do {
                decoder = try LiveOpusDecoder()
            } catch {
                gate.withLock { $0.droppedPages += 1 }
                appEvent("hey_life.shadow.decoder_reset_failed", ["error": String(describing: error)])
            }
        }
        lastPageIndex = page.pageIndex

        guard let activeDecoder = decoder else {
            gate.withLock { $0.droppedPages += 1 }
            return
        }
        let pcm = activeDecoder.decodeInt16(page.packets)
        guard !pcm.isEmpty else {
            if pagesProcessed > 0 { emitHealth() }
            gate.withLock { $0.droppedPages += 1 }
            return
        }
        let pageSpan = HeyLifeWakeGate.pageSpan(
            deviceTimeMillis: page.deviceTimeMillis, packetCount: page.packets.count, receivedAt: page.receivedAt)
        let (onLevel, isQuietNow) = gate.withLock { ($0.onLevel, $0.isQuietNow) }
        if let onLevel, isQuietNow?(pageSpan.interval, .now) != true {
            let start =
                pageSpan.hasValidDeviceClock
                ? Date(timeIntervalSince1970: Double(page.deviceTimeMillis) / 1000) : nil
            let heard = voice.hear(pcm, start: start)
            onLevel(heard.level, page.receivedAt, start, heard.frames, pcm)
        }
        guard self.model != nil, gate.withLock({ $0.active && $0.isLoaded }) else { return }
        let score: Float
        do {
            let scores = try model.predict(pcm)
            score = scores[Self.modelKey] ?? 0
        } catch {
            if pagesProcessed > 0 { emitHealth() }
            gate.withLock { $0.droppedPages += 1 }
            appEvent("hey_life.shadow.predict_failed", ["error": String(describing: error)])
            return
        }
        let elapsed = started.duration(to: .now)
        let ms = Double(elapsed.components.seconds) * 1000.0 + Double(elapsed.components.attoseconds) / 1e15
        pagesProcessed += 1
        totalWorkMillis += ms
        if ms > maxWorkMillis { maxWorkMillis = ms }

        if pageSpan.hasValidDeviceClock {
            if windowStartMillis == nil { windowStartMillis = page.deviceTimeMillis }
            windowEndMillis = pageSpan.pageEndMillis
        }

        if let candidate = wakeGate.candidate(
            score: score,
            threshold: threshold,
            deviceTimeMillis: page.deviceTimeMillis,
            packetCount: page.packets.count,
            receivedAt: page.receivedAt)
        {
            let (isQuietNow, isQuiet, generation) = gate.withLock {
                ($0.isQuietNow, $0.isQuiet, $0.pairingGeneration)
            }
            let shaBefore = loadedSha
            let suppressed: Bool
            if isQuietNow?(candidate.range, .now) == true {
                suppressed = true
            } else {
                suppressed = await isQuiet?(candidate.range, .now) ?? false
            }
            guard self.model != nil, self.loadedSha == shaBefore,
                gate.withLock({ $0.active && $0.isLoaded && $0.pairingGeneration == generation })
            else { return }
            if suppressed {
                appEvent(
                    "hey_life.shadow.candidate_suppressed",
                    [
                        "page": "\(page.pageIndex)",
                        "device_ms": "\(page.deviceTimeMillis)",
                        "start_ms": "\(candidate.range.lowerBound.millis)",
                        "end_ms": "\(candidate.range.upperBound.millis)",
                        "sha": loadedSha,
                        "score": String(format: "%.4f", score),
                        "threshold": String(format: "%.3f", threshold),
                        "reason": "quiet",
                    ])
            } else {
                wakeGate.accept(candidate)
                candidatesFound += 1
                appEvent(
                    "hey_life.shadow.candidate",
                    [
                        "page": "\(page.pageIndex)",
                        "device_ms": "\(page.deviceTimeMillis)",
                        "start_ms": "\(candidate.range.lowerBound.millis)",
                        "end_ms": "\(candidate.range.upperBound.millis)",
                        "sha": loadedSha,
                        "score": String(format: "%.4f", score),
                        "threshold": String(format: "%.3f", threshold),
                        "ms": String(format: "%.1f", ms),
                        "rss_mb": String(format: "%.1f", Self.footprintMB()),
                    ])
                let notify = gate.withLock { $0.active && $0.isLoaded ? $0.onWakeCandidate : nil }
                notify?(candidate.start, candidate.end)
            }
        }
        if pagesProcessed % Self.healthIntervalPages == 0 {
            emitHealth()
        }
    }

    private func loadAndSmokeTest(url: URL) throws -> WakeWordModel {
        // CPU only: iOS forbids background GPU/ANE work and kills processes that attempt it.
        let loaded = try WakeWordModel(
            models: [], sampleRate: UInt32(PendantAudio.sampleRate), executionProvider: .cpu)
        try loaded.loadModel(url: url, name: Self.modelKey)
        // Smoke-test one 80 ms zero-PCM frame before swapping the live detector.
        _ = try loaded.predict([Int16](repeating: 0, count: 1_280))
        loaded.reset()
        return loaded
    }

    private func installLoaded(_ loaded: WakeWordModel, opus: LiveOpusDecoder, meta: CachedMeta, sha: String) {
        let beforeMB = Self.footprintMB()
        let effectiveThreshold = gate.withLock { $0.syncedThreshold } ?? meta.threshold
        model = loaded
        decoder = opus
        threshold = effectiveThreshold
        modelName = meta.name
        loadedSha = sha
        lastPageIndex = nil
        wakeGate.reset()
        windowStartMillis = nil
        windowEndMillis = nil
        pagesProcessed = 0
        candidatesFound = 0
        totalWorkMillis = 0
        maxWorkMillis = 0
        gate.withLock {
            $0.isLoaded = true
            $0.loadedModelSha = sha
            $0.droppedPages = 0
        }
        let afterMB = Self.footprintMB()
        voice.prepare()
        appEvent(
            "hey_life.shadow.loaded",
            [
                "model": meta.name,
                "sha": sha,
                "threshold": String(format: "%.3f", effectiveThreshold),
                "rss_before_mb": String(format: "%.1f", beforeMB),
                "rss_after_mb": String(format: "%.1f", afterMB),
            ])
    }

    private func load(url: URL, meta: CachedMeta) {
        guard gate.withLock({ $0.active }) else { return }
        do {
            let loaded = try loadAndSmokeTest(url: url)
            let opus = try LiveOpusDecoder()
            let sha = Self.shaPrefix(of: meta.sha256)
            installLoaded(loaded, opus: opus, meta: meta, sha: sha)
        } catch {
            gate.withLock {
                $0.isLoaded = false
                $0.loadedModelSha = nil
            }
            appEvent("hey_life.shadow.load_failed", ["error": String(describing: error)])
        }
    }

    private func emitHealth() {
        let dropped = gate.withLock { state -> Int in
            let count = state.droppedPages
            state.droppedPages = 0
            return count
        }
        let avg = pagesProcessed > 0 ? totalWorkMillis / Double(pagesProcessed) : 0
        let info = ProcessInfo.processInfo
        var fields: [String: String] = [
            "model": modelName,
            "sha": loadedSha,
            "threshold": String(format: "%.3f", threshold),
            "pages": "\(pagesProcessed)",
            "dropped": "\(dropped)",
            "candidates": "\(candidatesFound)",
            "avg_ms": String(format: "%.1f", avg),
            "max_ms": String(format: "%.1f", maxWorkMillis),
            "rss_mb": String(format: "%.1f", Self.footprintMB()),
            "thermal": "\(info.thermalState.rawValue)",
            "low_power": info.isLowPowerModeEnabled ? "1" : "0",
        ]
        if let startMs = windowStartMillis, let endMs = windowEndMillis, endMs > startMs {
            fields["start_ms"] = "\(startMs)"
            fields["end_ms"] = "\(endMs)"
        }
        appEvent("hey_life.shadow.health", fields)
        windowStartMillis = nil
        windowEndMillis = nil
        pagesProcessed = 0
        candidatesFound = 0
        totalWorkMillis = 0
        maxWorkMillis = 0
    }

    private var metaFileURL: URL { cacheDirectory.appendingPathComponent("meta.json") }

    /// Every committed cache names its ONNX in `meta.file`; missing `file` is not a loadable cache (re-fetch on sync).
    private func currentModelFileURL(for meta: CachedMeta?) -> URL? {
        guard let meta, let file = meta.file, !file.isEmpty else { return nil }
        return cacheDirectory.appendingPathComponent(file)
    }

    private func saveMeta(_ meta: CachedMeta) throws {
        try ensureCacheDirectory()
        let encoded = try JSONEncoder().encode(meta)
        try encoded.write(to: metaFileURL, options: .atomic)
    }

    private func pruneUnusedModelFiles(keeping activeFile: String) {
        let entries: [String]
        do {
            entries = try FileManager.default.contentsOfDirectory(atPath: cacheDirectory.path)
        } catch {
            appEvent("hey_life.shadow.prune_list_failed", ["error": "\(error)"])
            return
        }
        for name in entries where name.hasSuffix(".onnx") && name != activeFile {
            do {
                try FileManager.default.removeItem(at: cacheDirectory.appendingPathComponent(name))
            } catch {
                appEvent("hey_life.shadow.prune_failed", ["file": name, "error": "\(error)"])
            }
        }
    }

    private func clearCache() {
        guard FileManager.default.fileExists(atPath: cacheDirectory.path) else { return }
        do {
            try FileManager.default.removeItem(at: cacheDirectory)
        } catch {
            appEvent("hey_life.shadow.cache_clear_failed", ["error": String(describing: error)])
        }
    }

    private func ensureCacheDirectory() throws {
        let fm = FileManager.default
        try fm.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
        var dir = cacheDirectory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        do {
            try dir.setResourceValues(values)
        } catch {
            appEvent("hey_life.shadow.backup_exclude_failed", ["error": String(describing: error)])
        }
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func shaPrefix(of etag: String) -> String {
        etag.split(separator: ":", maxSplits: 1).first.map(String.init) ?? ""
    }

    /// Physical memory footprint in MB (the same metric iOS Jetsam enforces).
    private static func footprintMB() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size) / 4
        let status = withUnsafeMutablePointer(to: &info) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard status == KERN_SUCCESS else { return 0 }
        return Double(info.phys_footprint) / 1_048_576.0
    }
}
