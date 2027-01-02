import Foundation
import LifeTransport
import LifeWire
import MacLink
import Synchronization
import Testing

@Suite("HostBackupCustody")
struct HostBackupCustodyTests {
    private static let folder = HostBackup.Folder(name: "iCloud Drive", path: "/made-up/iCloud", free: "80 GB free")
    private static let secretKey = "made-up-secret-backup-key-01"
    private static let expectedKeyId = BackupKeys.id(of: secretKey)

    @MainActor
    @Test func startKeepAndConfirmSendsExactKeyId() async {
        let life = FakeLife()
        let savedKeyIds = Mutex<[String]>([])
        let stored = Mutex<[(String, String)]>([])
        let generation = 1
        life.hostBackupStart = { _ in Self.secretKey }
        life.hostBackupKeySaved = { keyId in savedKeyIds.withLock { $0.append(keyId) } }

        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: { generation },
            api: life,
            keepKey: { key, place in
                stored.withLock { $0.append((key, place)) }
                return true
            })

        #expect(result == .confirmed(keyId: Self.expectedKeyId))
        #expect(stored.withLock { $0.count == 1 && $0[0].0 == Self.secretKey && $0[0].1 == "iCloud Drive" })
        #expect(savedKeyIds.withLock { $0 } == [Self.expectedKeyId])
    }

    @MainActor
    @Test(arguments: [(true, false, 1), (false, false, 0), (true, true, 0)])
    func keepsTheRecoveryKeyByItself(readsBack: Bool, pairsAgain: Bool, confirmations: Int) async {
        let life = FakeLife()
        let confirmed = Mutex<[String]>([])
        let isPairedAgain = Mutex(false)
        life.recoveryKey = {
            isPairedAgain.withLock { $0 = pairsAgain }
            return Self.secretKey
        }
        life.hostBackupKeySaved = { id in confirmed.withLock { $0.append(id) } }
        await HostBackupCustody.keepRecoveryKey(
            place: "Your computer", currentGeneration: { isPairedAgain.withLock { $0 } ? 2 : 1 }, api: life,
            keepKey: { _, _ in readsBack })
        #expect(confirmed.withLock { $0 } == Array(repeating: Self.expectedKeyId, count: confirmations))
    }

    @MainActor
    @Test func catalystRefusesCustodyWithoutCallingHostOrKeychain() async {
        let life = FakeLife()
        let calledStart = Mutex(false)
        let calledKeep = Mutex(false)
        life.hostBackupStart = { _ in
            calledStart.withLock { $0 = true }
            return Self.secretKey
        }

        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "Mac",
            canKeepOnDevice: false,
            currentGeneration: { 1 },
            api: life,
            keepKey: { _, _ in
                calledKeep.withLock { $0 = true }
                return true
            })

        if case .failed = result {
            #expect(!calledStart.withLock { $0 })
            #expect(!calledKeep.withLock { $0 })
        } else {
            Issue.record("Expected failure on Catalyst, got \(result)")
        }
    }

    @MainActor
    @Test func emptyKeyAndBadReadBackFailClosedWithoutAck() async {
        let life = FakeLife()
        let acked = Mutex(false)
        let generation = 1
        life.hostBackupKeySaved = { _ in acked.withLock { $0 = true } }

        life.hostBackupStart = { _ in "" }
        let emptyResult = await HostBackupCustody.startAndKeep(
            in: Self.folder, deviceName: "iPhone", canKeepOnDevice: true,
            currentGeneration: { generation }, api: life, keepKey: { _, _ in true })
        if case .failed = emptyResult {} else { Issue.record("Expected failure on empty key") }
        #expect(!acked.withLock { $0 })

        life.hostBackupStart = { _ in Self.secretKey }
        let readBackResult = await HostBackupCustody.startAndKeep(
            in: Self.folder, deviceName: "iPhone", canKeepOnDevice: true,
            currentGeneration: { generation }, api: life, keepKey: { _, _ in false })
        if case .failed(let reason) = readBackResult {
            #expect(!reason.contains(Self.secretKey))
        } else {
            Issue.record("Expected failure on bad read-back")
        }
        #expect(!acked.withLock { $0 })
    }

    @MainActor
    @Test func stalePairingBeforeStorageRefusesStorageAndAck() async {
        let life = FakeLife()
        var currentGen = 1
        let stored = Mutex(false)
        let acked = Mutex(false)
        life.hostBackupStart = { _ in Self.secretKey }
        life.hostBackupKeySaved = { _ in acked.withLock { $0 = true } }

        var reads = 0
        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: {
                reads += 1
                if reads == 2 { currentGen += 1 }
                return currentGen
            },
            api: life,
            keepKey: { _, _ in
                stored.withLock { $0 = true }
                return true
            })

        if case .failed = result {
            #expect(!stored.withLock { $0 })
            #expect(!acked.withLock { $0 })
        } else {
            Issue.record("Expected stale pairing failure before storage, got \(result)")
        }
    }

    @MainActor
    @Test func stalePairingBeforeAckKeepsLocalSaveWithoutAcknowledgingWrongHost() async {
        let life = FakeLife()
        var currentGen = 1
        let acked = Mutex(false)
        life.hostBackupStart = { _ in Self.secretKey }
        life.hostBackupKeySaved = { _ in acked.withLock { $0 = true } }

        var reads = 0
        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: {
                reads += 1
                if reads == 3 { currentGen += 1 }
                return currentGen
            },
            api: life,
            keepKey: { _, _ in true })

        if case .savedLocallyNeedsConfirmation(let keyId, let reason) = result {
            #expect(keyId == Self.expectedKeyId)
            #expect(!reason.contains(Self.secretKey))
            #expect(!acked.withLock { $0 })
        } else {
            Issue.record("Expected local save needing confirmation, got \(result)")
        }
    }

    @MainActor
    @Test func mismatch409FailsClosedAndDistinguishesLocalSave() async {
        let life = FakeLife()
        let generation = 1
        life.hostBackupStart = { _ in Self.secretKey }
        life.hostBackupKeySaved = { _ in throw MCPError.failed("Backup key ID does not match the pending key.") }

        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: { generation },
            api: life,
            keepKey: { _, _ in true })

        if case .savedLocallyNeedsConfirmation(let keyId, let reason) = result {
            #expect(keyId == Self.expectedKeyId)
            #expect(!reason.contains(Self.secretKey))
        } else {
            Issue.record("Expected local save needing confirmation on 409, got \(result)")
        }
    }

    @MainActor
    @Test func lostResponseReReadsStatusAndRetriesConfirmationWhenStillPending() async {
        let life = FakeLife()
        let generation = 1
        let ackAttempts = Mutex<[String]>([])
        let readCount = Mutex(0)
        life.hostBackupStart = { _ in Self.secretKey }
        life.hostBackupRead = {
            readCount.withLock { $0 += 1 }
            return HostBackup(folders: [Self.folder], isKeyUnsaved: true)
        }
        life.hostBackupKeySaved = { keyId in
            let attempt = ackAttempts.withLock {
                $0.append(keyId)
                return $0.count
            }
            if attempt == 1 { throw MCPError.streamDropped }
        }

        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: { generation },
            api: life,
            keepKey: { _, _ in true })

        #expect(result == .confirmed(keyId: Self.expectedKeyId))
        #expect(readCount.withLock { $0 } == 1)
        #expect(ackAttempts.withLock { $0 } == [Self.expectedKeyId, Self.expectedKeyId])
    }

    @MainActor
    @Test func lostResponseAlreadyClearedOnHostConfirmsWithoutDuplicateRetry() async {
        let life = FakeLife()
        let generation = 1
        let ackAttempts = Mutex(0)
        life.hostBackupStart = { _ in Self.secretKey }
        life.hostBackupRead = { HostBackup(folders: [], isKeyUnsaved: false) }
        life.hostBackupKeySaved = { _ in
            ackAttempts.withLock { $0 += 1 }
            throw MCPError.streamDropped
        }

        let result = await HostBackupCustody.startAndKeep(
            in: Self.folder,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: { generation },
            api: life,
            keepKey: { _, _ in true })

        #expect(result == .confirmed(keyId: Self.expectedKeyId))
        #expect(ackAttempts.withLock { $0 } == 1)
    }

    @MainActor
    @Test func retryConfirmationForLocallySavedKeySucceedsWhenHostRecovers() async {
        let life = FakeLife()
        let generation = 1
        let acked = Mutex<[String]>([])
        life.hostBackupKeySaved = { keyId in acked.withLock { $0.append(keyId) } }

        let result = await HostBackupCustody.confirmSavedKey(
            keyId: Self.expectedKeyId,
            expectedGeneration: generation,
            deviceName: "iPhone",
            canKeepOnDevice: true,
            currentGeneration: { generation },
            api: life)

        #expect(result == .confirmed(keyId: Self.expectedKeyId))
        #expect(acked.withLock { $0 } == [Self.expectedKeyId])
    }
}
