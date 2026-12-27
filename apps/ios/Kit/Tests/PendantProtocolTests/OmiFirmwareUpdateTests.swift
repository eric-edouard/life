import CryptoKit
import Foundation
import Testing

@testable import PendantProtocol

@Suite struct OmiFirmwareUpdateRules {
    @Test func explainsSkippedWirelessUpdatesOnlyForAffectedCV1Revisions() {
        for revision in ["3.0.20", "v3.0.21-beta"] {
            #expect(OmiFirmwareUpdate.skipsWirelessUpdate(model: "Omi CV 1", revision: revision))
            #expect(!offered(revision))
        }
        #expect(!OmiFirmwareUpdate.skipsWirelessUpdate(model: "Omi Glass", revision: "3.0.21"))
        for revision in ["3.0.19", "3.0.22", "3.0.26", "unknown"] {
            #expect(!OmiFirmwareUpdate.skipsWirelessUpdate(model: nil, revision: revision))
        }
    }

    private static let image = [3, 0, 26]

    private func offered(_ revision: String?, kind: DeviceKind? = .omi, model: String? = "Omi CV 1") -> Bool {
        OmiFirmwareUpdate.isOffered(kind: kind, model: model, revision: revision, imageVersion: Self.image)
    }

    @Test(arguments: ["3.0.6", "3.0.8", "v3.0.15", "3.0.19", "3.0.22", "3.0.24", "3.0.25", "3.0.19\0"])
    func offeredToACV1From306BelowTheImageOutsideTheStockLoaderRange(_ revision: String) {
        #expect(offered(revision))
    }

    @Test(arguments: ["3.0.2", "3.0.5", "3.0.20", "3.0.21", "3.0.21-beta", "3.0.26", "3.0.27", "3.1", "", "unknown"])
    func neverOfferedBelow306OnTheStockLoaderRangeTheImageOrAnUnreadableVersion(_ revision: String) {
        #expect(!offered(revision))
    }

    @Test func aCV1ByItsModelOrAn3xRevisionWithNoModel() {
        #expect(!offered(nil))
        #expect(!offered("3.0.19", kind: .limitless))
        #expect(!offered("3.0.19", kind: nil))
        #expect(!offered("3.0.19", model: "Omi DevKit 2"))
        #expect(!offered("3.0.19", model: "OMI Glass"))
        #expect(offered("3.0.19", model: nil))
        #expect(offered("3.0.8", model: ""))
        #expect(!offered("2.0.10", model: nil))
        #expect(offered("3.0.19", model: " Omi CV 1\n"))
    }

    @Test func aCV1Below306IsTooOldToUpdateAndNothingElseIs() {
        #expect(OmiFirmwareUpdate.isTooOldToUpdate(kind: .omi, model: "Omi CV 1", revision: "3.0.5"))
        #expect(OmiFirmwareUpdate.isTooOldToUpdate(kind: .omi, model: nil, revision: "3.0.2"))
        #expect(!OmiFirmwareUpdate.isTooOldToUpdate(kind: .omi, model: "Omi CV 1", revision: "3.0.6"))
        #expect(!OmiFirmwareUpdate.isTooOldToUpdate(kind: .omi, model: "Omi CV 1", revision: "3.0.21"))
        #expect(!OmiFirmwareUpdate.isTooOldToUpdate(kind: .omi, model: "Omi DevKit 2", revision: "2.0.10"))
        #expect(!OmiFirmwareUpdate.isTooOldToUpdate(kind: .omi, model: "Omi CV 1", revision: nil))
    }

    @Test func onlyLittleFSFirmwareLosesWhatItRecordedBefore() {
        #expect(OmiFirmwareUpdate.losesEarlierRecordings("3.0.19"))
        #expect(!OmiFirmwareUpdate.losesEarlierRecordings("3.0.22"))
        #expect(!OmiFirmwareUpdate.losesEarlierRecordings(nil))
    }

    @Test func startsOnAKnownBatteryOf30OrOnTheCharger() {
        #expect(OmiFirmwareUpdate.hasPowerToStart(battery: 30, isCharging: false))
        #expect(!OmiFirmwareUpdate.hasPowerToStart(battery: 29, isCharging: false))
        #expect(!OmiFirmwareUpdate.hasPowerToStart(battery: nil, isCharging: false))
        #expect(OmiFirmwareUpdate.hasPowerToStart(battery: 5, isCharging: true))
    }
}

@Suite struct BundledOmiImage {
    /// The app's copy of `omi.signed.bin` from BasedHardware/omi's release `Omi_CV1_v3.0.26`
    /// (`Omi_CV1_OTA_v3.0.26.zip`, SHA-256 57428891…64c7).
    static let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().appending(
            path: "Life/Pendant/Phone/OmiFirmware/omi-cv1-3.0.26.bin")

    @Test func isTheReleasedImageSignedAs3026() throws {
        let data = try Data(contentsOf: Self.url)
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        #expect(digest == "69ce6c482ee27216e8cd3ed153c0873af1747362d61aea8dd8e7611c3a6ffcfa")
        let image = try #require(MCUbootImage(data))
        #expect(image.version == [3, 0, 26])
        #expect(image.versionWords == "3.0.26")
        #expect(image.size == 269_100)
    }

    @Test func refusesBytesThatAreNotAnMCUbootImage() {
        #expect(MCUbootImage(Data(repeating: 0, count: 64)) == nil)
        #expect(MCUbootImage(Data([0x3d, 0xb8, 0xf3, 0x96])) == nil)
    }
}

@Suite struct OmiUpdateRunStates {
    private func run() -> OmiUpdateRun { OmiUpdateRun(imageVersion: [3, 0, 26], total: 1000) }

    @Test func uploadsRestartsAndIsInstalledOnlyWhenItsVersionReadsNew() {
        var run = run()
        run.apply(.sent(bytes: 400, of: 1000), at: .seconds(10))
        #expect(run.state == .uploading(sent: 400, total: 1000))
        run.apply(.sent(bytes: 1000, of: 1000), at: .seconds(20))
        run.apply(.uploaded, at: .seconds(21))
        #expect(run.state == .restarting)
        run.apply(.revisionRead("3.0.19"), at: .seconds(22))
        #expect(run.state == .restarting, "a read before the uploader ended is the old link's")
        run.apply(.uploaderEnded(failed: false), at: .seconds(40))
        run.apply(.revisionRead("3.0.26"), at: .seconds(50))
        #expect(run.state == .installed)
    }

    @Test func aRestartOnTheOldVersionIsNotInstalledEvenWhenTheUploaderSaysDone() {
        var run = run()
        run.apply(.uploaded, at: .seconds(20))
        run.apply(.uploaderEnded(failed: false), at: .seconds(30))
        run.apply(.revisionRead("3.0.19"), at: .seconds(40))
        #expect(run.state == .notInstalled(revision: "3.0.19"))
        #expect(run.state.failureReason == "not_installed")
        #expect(!run.state.isRunning)
    }

    @Test func aFailedUploaderAfterTheUploadStillWaitsForTheVersion() {
        var run = run()
        run.apply(.uploaded, at: .seconds(20))
        run.apply(.uploaderEnded(failed: true), at: .seconds(30))
        #expect(run.state == .restarting)
        run.apply(.revisionRead("3.0.26"), at: .seconds(40))
        #expect(run.state == .installed)
    }

    @Test func aFailureDuringTheUploadKeepsTheOldFirmwareAndMayBeTriedAgain() {
        var run = run()
        run.apply(.sent(bytes: 200, of: 1000), at: .seconds(5))
        run.apply(.uploaderEnded(failed: true), at: .seconds(6))
        #expect(run.state == .uploadFailed(timedOut: false))
        #expect(run.state.failureReason == "upload_failed")
        run.apply(.revisionRead("3.0.26"), at: .seconds(7))
        #expect(run.state == .uploadFailed(timedOut: false), "nothing after an outcome changes it")
    }

    @Test func anUploadWithNoProgressForAMinuteTimesOut() {
        var run = run()
        run.apply(.sent(bytes: 100, of: 1000), at: .seconds(10))
        run.tick(at: .seconds(69))
        #expect(run.state.isRunning)
        run.tick(at: .seconds(70))
        #expect(run.state == .uploadFailed(timedOut: true))
        #expect(run.state.failureReason == "timed_out")
    }

    @Test func aSlowUploadStillEndsAtTheUploadLimit() {
        var run = run()
        for second in stride(from: 30, through: 300, by: 30) {
            run.apply(.sent(bytes: second, of: 1000), at: .seconds(second))
            run.tick(at: .seconds(second))
        }
        #expect(run.state == .uploadFailed(timedOut: true))
    }

    @Test func noAnswerAfterTheRestartIsUnreachableAndACheckLaterStillSettlesIt() {
        var run = run()
        run.apply(.uploaded, at: .seconds(20))
        run.apply(.uploaderEnded(failed: false), at: .seconds(30))
        run.tick(at: .seconds(209))
        #expect(run.state == .restarting)
        run.tick(at: .seconds(210))
        #expect(run.state == .unreachable)
        #expect(run.state.failureReason == "no_reconnect")
        run.apply(.revisionRead("3.0.26"), at: .seconds(400))
        #expect(run.state == .installed)
    }
}
