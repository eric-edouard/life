import Foundation
import SourceStore

@main struct DurabilityCrashHelper {
    static func main() async throws {
        let args = CommandLine.arguments
        let store = try SourceStore(directory: URL(filePath: args[1]))
        for index: UInt64 in 0...2 { _ = try await store.persist(page(index)) }
        let afterCommit = args[2] == "receipt"
        await store.observeDurability { checkpoint in
            guard (afterCommit && checkpoint == .receiptCommitted) || (!afterCommit && checkpoint == .packSynced) else {
                return
            }
            FileHandle.standardOutput.write(Data("ready\n".utf8))
            _ = FileHandle.standardInput.readDataToEndOfFile()
        }
        _ = try await store.persist(page(3))
    }

    static func page(_ index: UInt64) -> RawPage {
        RawPage(
            key: PageKey(deviceID: "crash-device", index: index), session: 1,
            deviceTimeMillis: 1_800_000_000_000 + Int64(index), payload: Data([UInt8(index)]), receivedAt: .distantPast)
    }
}
