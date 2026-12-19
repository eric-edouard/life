import Foundation
import QuietCore
import Testing

// All suites that mutate or assert on the process-global CodexTrust cache nest here
// so Swift Testing serializes them together across files.
@Suite(.serialized)
internal struct CodexTrustTests {
    internal enum TestMachO {
        private static let totalBytes: Int = 128
        private static let magicByte0: UInt8 = 0xCF
        private static let magicByte1: UInt8 = 0xFA
        private static let magicByte2: UInt8 = 0xED
        private static let magicByte3: UInt8 = 0xFE
        private static let magicIndex1: Int = 1
        private static let magicIndex2: Int = 2
        private static let magicIndex3: Int = 3
        private static let cpuArm64: UInt32 = 0x0100_000C
        private static let cpuX64: UInt32 = 0x0100_0007
        private static let cpuOffsetStart: Int = 4
        private static let cpuOffsetEnd: Int = 8
        private static let tagOffset: Int = 64
        private static let privateDirPermissions: Int = 0o700
        internal static let worldWritablePermissions: Int = 0o757
        internal static let sha256HexLength: Int = 64
        internal static let binarySizeBytes: Int64 = 128
        internal static let expectedTwoCalls: Int = 2
        internal static let expectedThreeCalls: Int = 3

        internal static func realPathString(_ path: String) -> String {
            guard let ptr: UnsafeMutablePointer<CChar> = realpath(path, nil) else { return path }
            defer { free(ptr) }
            return String(cString: ptr)
        }

        internal static func makeTempDir(_ prefix: String) throws -> URL {
            let url: URL = FileManager.default.temporaryDirectory.appending(path: "\(prefix)\(UUID().uuidString)")
            try FileManager.default.createDirectory(
                at: url,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: Self.privateDirPermissions]
            )
            return URL(filePath: realPathString(url.path))
        }

        internal static func fakeMachO(_ arch: CodexTrust.Architecture, tag: String) -> Data {
            var data: Data = .init(repeating: 0, count: Self.totalBytes)
            data[0] = Self.magicByte0
            data[Self.magicIndex1] = Self.magicByte1
            data[Self.magicIndex2] = Self.magicByte2
            data[Self.magicIndex3] = Self.magicByte3
            var cpu: UInt32 = arch == .arm64 ? Self.cpuArm64.littleEndian : Self.cpuX64.littleEndian
            withUnsafeBytes(of: &cpu) { bytes in
                data.replaceSubrange(Self.cpuOffsetStart..<Self.cpuOffsetEnd, with: bytes)
            }
            let tagBytes: Data = .init(tag.utf8)
            data.replaceSubrange(Self.tagOffset..<(Self.tagOffset + tagBytes.count), with: tagBytes)
            return data
        }
    }

    @Test
    internal func rejectsWorldWritableAndWrongArch() throws {
        CodexTrust.clearCaches()
        let root: URL = try TestMachO.makeTempDir("quiet-codex-trust-")
        defer { try? FileManager.default.removeItem(at: root) }

        let x64File: URL = root.appending(path: "codex-x64")
        try TestMachO.fakeMachO(.x64, tag: "v1").write(to: x64File)
        #expect(CodexTrust.checkMachO(at: x64File.path, arch: .arm64)?.code == .wrongArch)

        let worldFile: URL = root.appending(path: "codex-world")
        try TestMachO.fakeMachO(.arm64, tag: "v1").write(to: worldFile)
        try FileManager.default.setAttributes(
            [.posixPermissions: TestMachO.worldWritablePermissions], ofItemAtPath: worldFile.path)
        let staged: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageAndVerify(
            sourcePath: worldFile.path,
            stagingRoot: root.appending(path: "staged").path,
            arch: .arm64
        ) { _ in CodexTrust.SignatureResult(isValid: true) }
        if case let .failure(rej) = staged {
            #expect(rej.code == .worldWritable)
        } else {
            Issue.record("expected world_writable rejection")
        }
    }

    @Test
    internal func stagesPrivatelyPreservesBytesOnSourceSwapAndRejectsUntrustedSwap() throws {
        CodexTrust.clearCaches()
        let root: URL = try TestMachO.makeTempDir("quiet-codex-trust-")
        defer { try? FileManager.default.removeItem(at: root) }

        let src: URL = root.appending(path: "codex")
        let staging: String = root.appending(path: "staged").path
        let good: Data = TestMachO.fakeMachO(.arm64, tag: "GOOD")
        let evil: Data = TestMachO.fakeMachO(.arm64, tag: "EVIL")
        try good.write(to: src)

        var verifyCount: Int = 0
        let verifier: (String) -> CodexTrust.SignatureResult = { path in
            verifyCount += 1
            let bytes: Data = (try? Data(contentsOf: URL(filePath: path))) ?? Data()
            return bytes == good
                ? CodexTrust.SignatureResult(isValid: true)
                : CodexTrust.SignatureResult(isValid: false, detail: "bad sig")
        }

        let first: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageAndVerify(
            sourcePath: src.path, stagingRoot: staging, arch: .arm64, verifySignature: verifier)
        let binary: CodexTrust.StagedBinary = try first.get()
        #expect(verifyCount == 1)

        // Source replacement after verification does not mutate staged executable bytes.
        try evil.write(to: src)
        let stagedBytes: Data = try Data(contentsOf: URL(filePath: binary.stagedPath))
        #expect(stagedBytes == good)

        // Re-verification after source replacement rejects the untrusted swap.
        let afterSwap: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageAndVerify(
            sourcePath: src.path, stagingRoot: staging, arch: .arm64, verifySignature: verifier)
        #expect(verifyCount == TestMachO.expectedTwoCalls)
        if case let .failure(rej) = afterSwap {
            #expect(rej.code == .untrustedSignature)
        } else {
            Issue.record("expected untrustedSignature rejection after swap")
        }
    }

    @Test
    internal func scopesSwiftCompatibilityCacheByModelAndConfig() {
        CodexTrust.clearCaches()
        let staged: CodexTrust.StagedBinary = .init(
            sourcePath: "/src/codex",
            stagedPath: "/staged/codex",
            identity: CodexTrust.BinaryIdentity(
                path: "/staged/codex",
                sha256: String(repeating: "a", count: TestMachO.sha256HexLength),
                dev: 1,
                ino: 1,
                size: TestMachO.binarySizeBytes,
                mtimeSec: 1,
                mtimeNsec: 0,
                ctimeSec: 1,
                ctimeNsec: 0
            )
        )
        var calls: Int = 0
        let runner: (CodexTrust.StagedBinary, String, String?) -> CodexTrust.VerificationReport = {
            _, model, _ in
            calls += 1
            if model == "model-zero-tools" {
                return CodexTrust.VerificationReport(isPassed: true, model: model, detail: "ok")
            }
            return CodexTrust.VerificationReport(
                isPassed: false,
                model: model,
                exposedTools: ["collaboration.spawn_agent"],
                executedTools: ["collaboration.spawn_agent"],
                detail: "collaboration.spawn_agent exposed"
            )
        }

        let firstHit: CodexTrust.VerificationReport = CodexTrust.verifyIsolation(
            staged: staged, model: "model-zero-tools", effort: "low", runner: runner)
        let secondHit: CodexTrust.VerificationReport = CodexTrust.verifyIsolation(
            staged: staged, model: "model-zero-tools", effort: "low", runner: runner)
        #expect(firstHit.isPassed && secondHit.isPassed && calls == 1)

        // Different model MUST miss cache and fail.
        let blockedModel: CodexTrust.VerificationReport = CodexTrust.verifyIsolation(
            staged: staged, model: "gpt-6.1-sol", effort: "low", runner: runner)
        #expect(!blockedModel.isPassed && calls == TestMachO.expectedTwoCalls)
        #expect(blockedModel.executedTools.contains("collaboration.spawn_agent"))

        // Different effort config MUST miss cache too.
        let highEffort: CodexTrust.VerificationReport = CodexTrust.verifyIsolation(
            staged: staged, model: "model-zero-tools", effort: "high", runner: runner)
        #expect(highEffort.isPassed && calls == TestMachO.expectedThreeCalls)
    }

    @Test
    internal func securityFrameworkRejectsSystemLsAndAcceptsInstalledOpenAICodex() throws {
        CodexTrust.clearCaches()
        let lsSig: CodexTrust.SignatureResult = CodexTrust.verifyAppleSignature(at: "/bin/ls")
        #expect(!lsSig.isValid)

        let fixtureBinary: URL = PinnedCodexFixture.binaryURL()
        if FileManager.default.fileExists(atPath: fixtureBinary.path) {
            let root: URL = try TestMachO.makeTempDir("quiet-real-stage-")
            defer { try? FileManager.default.removeItem(at: root) }
            let staged: Result<CodexTrust.StagedBinary, CodexTrust.Rejection> = CodexTrust.stageAndVerify(
                sourcePath: fixtureBinary.path, stagingRoot: root.path)
            #expect((try? staged.get()) != nil)
        }
    }
}
