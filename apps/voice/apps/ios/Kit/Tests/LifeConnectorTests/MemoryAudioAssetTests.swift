#if os(macOS)
    import AVFoundation
    import CoreServices
    import Foundation
    import Testing

    @testable import LifeConnector

    /// Regression case `voice-note-plays-from-memory`: a chat note's bytes play from memory, and no file created under
    /// Caches or tmp while it plays holds them. The folders are watched (FSEvents names each file created), never listed:
    /// other processes fill tmp (a developer's Mac can hold hundreds of thousands of entries there, minutes to list).
    @Test func aChatNotePlaysFromMemory() async throws {
        let url = try #require(
            Bundle.module.url(forResource: "silent-note", withExtension: "m4a", subdirectory: "Fixtures"))
        let bytes = try Data(contentsOf: url)
        let watch = try #require(CreatedFiles(in: [URL.cachesDirectory, URL.temporaryDirectory]))

        let asset = MemoryAudioAsset(bytes)
        #expect(!asset.url.isFileURL)
        let duration = try await asset.load(.duration).seconds
        #expect(abs(duration - 1) < 0.1)

        // Read whole: every packet through the loader (AAC's priming makes the packets a little longer than the note).
        let track = try #require(try await asset.loadTracks(withMediaType: .audio).first)
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        let samples = reader.outputProvider(for: output)
        try reader.start()
        var read = 0.0
        while let sample = try await samples.next() { read += sample.duration.seconds }
        #expect(read >= duration, "read \(read) s of \(duration) s")

        // No file created meanwhile holds its bytes (other processes add theirs: only ours would hold these).
        let marker = bytes.suffix(256)
        let created = try watch.finish()
        for path in created {
            #expect((try? Data(contentsOf: URL(filePath: path)))?.range(of: marker) == nil, "\(path) holds the note")
        }
    }

    /// Every file created under the folders from now until `finish`. `finish` writes one probe file into each folder and
    /// waits for its event, so the watch is proved to see both folders and every earlier event has arrived (FSEvents keeps
    /// their order).
    private final class CreatedFiles: @unchecked Sendable {
        private let folders: [URL]
        private let lock = NSLock()
        private var paths: [String] = []
        private var stream: FSEventStreamRef?

        init?(in folders: [URL]) {
            self.folders = folders
            var context = FSEventStreamContext(
                version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil,
                copyDescription: nil)
            let flags =
                kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagUseCFTypes
                | kFSEventStreamCreateFlagNoDefer
            guard
                let stream = FSEventStreamCreate(
                    nil,
                    { _, info, _, paths, _, _ in
                        let watch = Unmanaged<CreatedFiles>.fromOpaque(info!).takeUnretainedValue()
                        let names = unsafeBitCast(paths, to: NSArray.self) as? [String] ?? []
                        watch.lock.withLock { watch.paths += names }
                    }, &context, folders.map(\.path) as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0,
                    FSEventStreamCreateFlags(flags))
            else { return nil }
            self.stream = stream
            FSEventStreamSetDispatchQueue(stream, DispatchQueue(label: "created-files"))
            guard FSEventStreamStart(stream) else { return nil }
        }

        func finish() throws -> [String] {
            guard let stream else { return [] }
            defer {
                FSEventStreamStop(stream)
                FSEventStreamInvalidate(stream)
                FSEventStreamRelease(stream)
                self.stream = nil
            }
            let probes = folders.map { $0.appending(path: "created-files-probe-\(UUID().uuidString)") }
            defer { for probe in probes { try? FileManager.default.removeItem(at: probe) } }
            for probe in probes { try Data().write(to: probe) }
            let probeNames = Set(probes.map(\.lastPathComponent))
            for _ in 0..<50 {
                FSEventStreamFlushSync(stream)
                let seen = lock.withLock { paths }
                if probeNames.isSubset(of: seen.map { URL(filePath: $0).lastPathComponent }) {
                    return seen.filter { !probeNames.contains(URL(filePath: $0).lastPathComponent) }
                }
                Thread.sleep(forTimeInterval: 0.1)
            }
            throw WatchFailed()
        }

        struct WatchFailed: Error {}
    }
#endif
