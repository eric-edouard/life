import Wire
import AVFoundation
import Synchronization
import Timeline

/// One derived playback file: a stretch of one continuous span, AAC in `.m4a`, about `maxMillis` long at most. Offset 0
/// of the file is `interval.lowerBound`, and the file is exactly `interval.millis` long.
public struct PlaybackSegment: Sendable, Equatable, Codable {
    /// About 10 minutes, so a file stays small enough to seek and stream without loading a recording whole.
    public static let maxMillis: Int64 = 600_000

    public var deviceID: String
    /// File name inside the device's derived directory.
    public var file: String
    /// Source pages the audio came from (some may hold no audio).
    public var pages: ClosedRange<UInt64>
    public var interval: Range<CaptureInstant>
    public var decodeGaps: [DecodeGap]
    var windows: [StoredWindow]
    /// The audio file was deleted to save space (`DerivedAudioWorker.evictPlayback`); this sidecar and its analysis
    /// stay. `nil` in older sidecars.
    public var evicted: Bool?

    public var activity: [ActivityWindow] { windows.map(\.window) }
}

/// The device's playback files, in capture time order.
public struct PlaybackManifest: Sendable, Equatable {
    public let segments: [PlaybackSegment]

    public init(segments: [PlaybackSegment]) {
        self.segments = segments.sorted { $0.interval.lowerBound < $1.interval.lowerBound }
    }
}

/// Derived audio lives in Application Support/lifelog/derived, one directory per device: playback files and their
/// JSON sidecars. All of it is rebuilt from the source packs, so it is excluded from backup and may be deleted.
public struct DerivedAudioDirectory: Sendable {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    /// Moves a fixed pendant derived folder (`omi-pendant` / `limitless-pendant`) to its per-device slot once
    /// on upgrade when the destination does not exist yet (#4913).
    public func migrateDeviceID(from prior: String, to current: String) {
        guard prior != current else { return }
        let files = FileManager.default
        let source = directory(prior)
        let target = directory(current)
        guard files.fileExists(atPath: source.path), !files.fileExists(atPath: target.path) else { return }
        try? files.moveItem(at: source, to: target)
    }

    public static func standard() throws -> Self {
        var url = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ).appending(path: "lifelog/derived", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return Self(url: url)
    }

    /// Every playback sidecar of the device, from memory while the directory hasn't changed. Sidecars are written
    /// atomically, so each write moves the directory's date; a changed directory decodes only the sidecars written
    /// since. Thousands of sidecars take seconds to decode, and screens ask for this on every open.
    public func manifest(deviceID: String) throws -> PlaybackManifest {
        let directory = directory(deviceID)
        // Read before listing: a write landing in between leaves a stale date behind, which the next call sees.
        guard let modified = try modified(deviceID: deviceID) else { return PlaybackManifest(segments: []) }
        let cached = Self.manifests.withLock { $0[directory] }
        if let cached, cached.isComplete, cached.modified == modified { return cached.manifest }
        var files: [String: ManifestCache.File] = [:]
        for (name, written) in try sidecarFiles(deviceID: deviceID) {
            files[name] =
                try cached?.files[name].flatMap { $0.written == written ? $0 : nil }
                ?? ManifestCache.File(written: written, segment: segment(deviceID: deviceID, named: name))
        }
        let fresh = ManifestCache(
            modified: modified, files: files, manifest: PlaybackManifest(segments: files.values.map(\.segment)),
            isComplete: true)
        Self.manifests.withLock { cache in
            var kept = fresh
            if files.count > Self.maxCachedSegments {
                let retained = Set(fresh.manifest.segments.suffix(Self.maxCachedSegments).map(\.file))
                kept.files = files.filter { retained.contains($0.value.segment.file) }
                kept.manifest = PlaybackManifest(segments: kept.files.values.map(\.segment))
                kept.isComplete = false
            }
            cache[directory] = kept
            while cache.count > Self.maxCachedDevices {
                guard
                    let oldest = cache.filter({ $0.key != directory }).min(by: { $0.value.modified < $1.value.modified }
                    )?.key
                else { break }
                cache.removeValue(forKey: oldest)
            }
        }
        return fresh.manifest
    }

    private struct ManifestCache {
        struct File {
            var written: Date
            var segment: PlaybackSegment
        }

        var modified: Date
        var files: [String: File]
        var manifest: PlaybackManifest
        var isComplete: Bool
    }

    /// By device directory, for the whole process: the worker and playback read the same sidecars.
    public static let maxCachedDevices = 4
    public static let maxCachedSegments = 512
    private static let manifests = Mutex<[URL: ManifestCache]>([:])

    static var cachedManifestSizes: [Int] { manifests.withLock { $0.values.map { $0.files.count } } }

    /// When the device's directory last gained or replaced a file (sidecars are written atomically, so each write
    /// moves it); `nil` while it doesn't exist.
    public func modified(deviceID: String) throws -> Date? {
        let directory = directory(deviceID)
        guard FileManager.default.fileExists(atPath: directory.path) else { return nil }
        return try directory.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
    }

    /// The device's playback sidecars by file name, each with when it was last written.
    /// Sidecar file names on disk for `deviceID` without reading per-file attributes.
    public func sidecarNames(deviceID: String) throws -> [String] {
        let directory = directory(deviceID)
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(atPath: directory.path).filter {
            $0.hasSuffix(".segment.json")
        }
    }

    /// Sidecar files on disk for `deviceID`, with when each was written.
    public func sidecarFiles(deviceID: String) throws -> [(name: String, modified: Date)] {
        let directory = directory(deviceID)
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.contentModificationDateKey]
        ).filter { $0.lastPathComponent.hasSuffix(".segment.json") }.map {
            (
                $0.lastPathComponent,
                try $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? .distantPast
            )
        }
    }

    /// The device's playback files still on disk (evicted ones are gone), by their pages, each with when it was
    /// written. Listing only: no sidecar is decoded.
    func playbackFiles(deviceID: String) throws -> [(pages: ClosedRange<UInt64>, modified: Date)] {
        let directory = directory(deviceID)
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.contentModificationDateKey]
        ).compactMap { file in
            let name = file.lastPathComponent
            guard name.hasSuffix(".m4a"), !name.hasSuffix(".partial.m4a"), let pages = Self.pages(ofSidecar: name)
            else { return nil }
            let modified = try file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            return (pages, modified ?? .distantFuture)
        }
    }

    /// Deletes the playback audio holding any of `pages`; the sidecars stay, marked evicted.
    public func dropAudio(deviceID: String, of pages: IndexSet) throws {
        for (range, _) in try playbackFiles(deviceID: deviceID)
        where pages.intersects(integersIn: Int(range.lowerBound)...Int(range.upperBound)) {
            try evict(deviceID, pages: range)
        }
    }

    /// Marked first: a crash in between leaves an evicted sidecar beside its file, never a file lost.
    func evict(_ deviceID: String, pages: ClosedRange<UInt64>) throws {
        if var segment = segment(deviceID, pages: pages), segment.evicted != true {
            segment.evicted = true
            try write(segment)
        }
        try FileManager.default.removeItem(at: audioURL(deviceID, pages: pages))
    }

    /// One playback sidecar, by its file name (`sidecarFiles`). Its device is the folder it is in: one written before the
    /// folder moved (`migrateDeviceID`) still names the old one, and a write by that name fails.
    public func segment(deviceID: String, named name: String) throws -> PlaybackSegment {
        var segment = try JSONDecoder.json().decode(
            PlaybackSegment.self, from: Data(contentsOf: directory(deviceID).appending(path: name)))
        segment.deviceID = deviceID
        return segment
    }

    /// Decode gaps of the device: bad packets inside playback files and pages that could not be read at all.
    public func decodeGaps(deviceID: String) throws -> [DecodeGap] {
        try manifest(deviceID: deviceID).segments.flatMap(\.decodeGaps)
            + sidecars(deviceID, suffix: ".pages.json", as: [DecodeGap].self).flatMap(\.self)
    }

    /// Playback files whose sidecar is here but whose audio is not (a restored backup), for the worker to rebuild.
    /// Evicted files are left out: they are rebuilt when played.
    public func missingAudio() throws -> [(deviceID: String, pages: ClosedRange<UInt64>)] {
        try segments {
            $0.evicted != true && !FileManager.default.fileExists(atPath: audioURL($0.deviceID, pages: $0.pages).path)
        }
    }

    /// Playback files analyzed before Silero ran on the phone, for the worker to rebuild with every analyzer.
    public func staleAnalysis() throws -> [(deviceID: String, pages: ClosedRange<UInt64>)] {
        try segments { !$0.windows.contains { $0.analyzer == SileroDetector.analyzer } }
    }

    private func segments(
        where isIncluded: (PlaybackSegment) -> Bool
    ) throws -> [(deviceID: String, pages: ClosedRange<UInt64>)] {
        try devices().flatMap { device in
            try manifest(deviceID: device).segments.filter(isIncluded).map { (device, $0.pages) }
        }
    }

    func devices() throws -> [String] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(
            at: url, includingPropertiesForKeys: nil, options: .skipsHiddenFiles
        ).compactMap { $0.lastPathComponent.removingPercentEncoding }
    }

    func directory(_ deviceID: String) -> URL {
        url.appending(
            path: deviceID.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? deviceID,
            directoryHint: .isDirectory)
    }

    public func audioURL(_ deviceID: String, pages: ClosedRange<UInt64>) -> URL {
        directory(deviceID).appending(path: "\(pages.lowerBound)-\(pages.upperBound).m4a")
    }

    public func sidecarURL(_ deviceID: String, pages: ClosedRange<UInt64>) -> URL {
        directory(deviceID).appending(path: "\(pages.lowerBound)-\(pages.upperBound).segment.json")
    }

    /// The pages a sidecar's file name says it covers (`sidecarURL`'s inverse).
    public static func pages(ofSidecar name: String) -> ClosedRange<UInt64>? {
        let bounds = name.prefix { $0 != "." }.split(separator: "-").compactMap { UInt64($0) }
        guard bounds.count == 2, bounds[0] <= bounds[1] else { return nil }
        return bounds[0]...bounds[1]
    }

    func segment(_ deviceID: String, pages: ClosedRange<UInt64>) -> PlaybackSegment? {
        try? segment(deviceID: deviceID, named: sidecarURL(deviceID, pages: pages).lastPathComponent)
    }

    func write(_ segment: PlaybackSegment) throws {
        try JSONEncoder().encode(segment).write(
            to: sidecarURL(segment.deviceID, pages: segment.pages), options: .atomic)
    }

    func write(pageGaps: [DecodeGap], deviceID: String, job: ClosedRange<UInt64>) throws {
        let url = directory(deviceID).appending(path: "\(job.lowerBound)-\(job.upperBound).pages.json")
        try FileManager.default.createDirectory(at: directory(deviceID), withIntermediateDirectories: true)
        try JSONEncoder().encode(pageGaps).write(to: url, options: .atomic)
    }

    private func sidecars<T: Decodable>(_ deviceID: String, suffix: String, as: T.Type) throws -> [T] {
        let directory = directory(deviceID)
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.lastPathComponent.hasSuffix(suffix) }
            .map { try JSONDecoder.json().decode(T.self, from: Data(contentsOf: $0)) }
    }
}

/// AAC-LC, 16 kHz mono, 24 kbps: about 11 MB per hour, sample-exact seeking, played by `AVPlayer` everywhere.
enum PlaybackEncoding {
    static var settings: [String: Any] {
        [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: PendantAudio.sampleRate, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 24_000,
        ]
    }
}

/// `ActivityWindow` as stored in a sidecar.
struct StoredWindow: Sendable, Equatable, Codable {
    var start: Int64
    var end: Int64
    var activity: Activity
    var confidence: Double
    var analyzer: String

    init(_ window: ActivityWindow) {
        start = window.interval.lowerBound.millis
        end = window.interval.upperBound.millis
        activity = window.activity
        confidence = window.confidence
        analyzer = window.analyzer
    }

    var window: ActivityWindow {
        ActivityWindow(
            interval: CaptureInstant(millis: start)..<CaptureInstant(millis: end), activity: activity,
            confidence: confidence, analyzer: analyzer)
    }
}

extension AVPlayerItem {
    /// An item backed by an asset with exact timing (`AVURLAssetPreferPreciseDurationAndTimingKey`), so seeking into
    /// VBR Ogg Opus files reads the Ogg page index instead of a bitrate estimate (which drifts by several seconds).
    /// When `end` is given, `forwardPlaybackEndTime` stops playback at that media instant rather than a wall-clock timer.
    public static func precise(url: URL, end: Double? = nil) -> AVPlayerItem {
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        let item = AVPlayerItem(asset: asset)
        if let end {
            item.forwardPlaybackEndTime = CMTime(seconds: max(end, 0), preferredTimescale: 600)
        }
        return item
    }
}
