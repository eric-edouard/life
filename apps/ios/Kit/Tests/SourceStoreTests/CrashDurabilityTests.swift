#if os(macOS)
    import Darwin
    import Foundation
    import Testing
    @testable import SourceStore

    /// A real SIGKILL between pack fsync, receipt commit and the first possible ACK.
    struct CrashDurabilityTests {
        @Test func processDeathCannotAuthorizeAnUncommittedPage() async throws {
            for afterCommit in [false, true] {
                let directory = FileManager.default.temporaryDirectory.appending(path: "crash-\(UUID())")
                defer { try? FileManager.default.removeItem(at: directory) }
                let bundleIndex = CommandLine.arguments.firstIndex(of: "--test-bundle-path")
                let bundlePath = bundleIndex.map { CommandLine.arguments[$0 + 1] }
                var parent = bundlePath.map { URL(filePath: $0) } ?? Bundle.main.bundleURL
                var helper: URL?
                for _ in 0..<8 {
                    let candidate = parent.appending(path: "DurabilityCrashHelper")
                    if FileManager.default.isExecutableFile(atPath: candidate.path) { helper = candidate; break }
                    parent.deleteLastPathComponent()
                }
                let executable = try #require(helper)
                let child = Process()
                let output = Pipe()
                let input = Pipe()
                child.executableURL = executable
                child.arguments = [directory.path, afterCommit ? "receipt" : "pack"]
                child.standardOutput = output
                child.standardInput = input
                try child.run()
                // Dispatch timeout makes a broken helper fail closed instead of hanging the test process.
                let deadline = DispatchSource.makeTimerSource()
                deadline.schedule(deadline: .now() + 2)
                let pid = child.processIdentifier
                deadline.setEventHandler { kill(pid, SIGKILL) }
                deadline.resume()
                let ready = output.fileHandleForReading.availableData
                #expect(String(decoding: ready, as: UTF8.self) == "ready\n")
                kill(pid, SIGKILL)
                child.waitUntilExit()
                deadline.cancel()
                let reopened = try SourceStore(directory: directory)
                #expect(
                    try await reopened.ackableIndex(deviceID: "crash-device", startingAt: 0) == (afterCommit ? 3 : 2))
                for index: UInt64 in 0...3 {
                    let page = RawPage(
                        key: PageKey(deviceID: "crash-device", index: index), session: 1,
                        deviceTimeMillis: 1_800_000_000_000 + Int64(index), payload: Data([UInt8(index)]),
                        receivedAt: .distantPast)
                    _ = try await reopened.persist(page)
                }
                #expect(try await reopened.ackableIndex(deviceID: "crash-device", startingAt: 0) == 3)
            }
        }
    }
#endif
