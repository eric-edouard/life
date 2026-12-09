import AVFoundation
import Foundation
import Testing

@testable import LifeConnector

/// Regression case `voice-note-plays-from-memory`: a chat note's bytes play from memory, and nothing of them reaches
/// Caches. Its URL is no file, so nothing reaches tmp either; tmp itself goes unlisted, as other processes fill it (a
/// developer's Mac can hold hundreds of thousands of entries there, minutes to list).
@Test func aChatNotePlaysFromMemory() async throws {
    let url = try #require(Bundle.module.url(forResource: "silent-note", withExtension: "m4a", subdirectory: "Fixtures"))
    let bytes = try Data(contentsOf: url)
    let before = entries(URL.cachesDirectory)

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

    // No new file under Caches holds its bytes (other processes add theirs: only ours would hold these).
    let marker = bytes.suffix(256)
    for name in entries(URL.cachesDirectory).subtracting(before) {
        let added = URL.cachesDirectory.appending(path: name)
        let files =
            added.hasDirectoryPath || (try? added.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
            ? (FileManager.default.enumerator(at: added, includingPropertiesForKeys: nil)?.compactMap {
                $0 as? URL
            } ?? []) : [added]
        for file in files {
            #expect((try? Data(contentsOf: file))?.range(of: marker) == nil, "\(file.path) holds the note")
        }
    }
}

private func entries(_ folder: URL) -> Set<String> {
    Set((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [])
}
