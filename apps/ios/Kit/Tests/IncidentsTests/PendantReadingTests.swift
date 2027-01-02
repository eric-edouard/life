import CaptureTypes
import Capture
import Foundation
import PendantProtocol
import Testing

@testable import Incidents

private let now = Date(timeIntervalSince1970: 1_750_000_000)
private let pendant = UUID()

/// A connected Pendant that reported recording 6 s ago, with room on its flash.
private func healthy() -> CaptureStatus {
    var status = CaptureStatus()
    status.connection = .ready(pendant)
    status.recording = .recording(confirmedAt: now - 6)
    status.lastKnownRecording = Observed(.recording, at: now - 6)
    status.batteryPercent = Observed(82, at: now - 6)
    status.storage = Observed(
        StorageState(oldestPage: 0, newestPage: 100, session: 1, freePages: 30_000, totalPages: 40_000), at: now - 6)
    status.lastContact = now - 6
    status.lastReply = now - 6
    return status
}

private func reading(
    _ status: CaptureStatus, since: TimeInterval = 3_600, known: Bool = true, lowBattery: Int? = 20,
    recordingSince: Date? = nil
) -> PendantReading {
    PendantReading(
        status: status, context: CaptureContext(hasKnownPendant: known, connectionSince: now - since),
        recordingSince: recordingSince, lowBatteryPercent: lowBattery, now: now)
}

@Suite struct PendantReadings {
    @Test func liveOmiWithoutAMicrophoneReportDoesNotAskForManualSync() {
        var status = healthy()
        status.deviceKind = .omi
        status.isOmiLive = true
        status.recording = .unknown
        status.lastKnownRecording = nil
        status.lastReply = now - 600
        status.lastContact = now
        status.lastOmiAudioAt = now - 5
        let live = reading(status)
        #expect(live.state == .syncing)
        #expect(live.conditions.isEmpty && live.needs == 0 && live.since == nil)

        status.sync = .failed(.noReply)
        #expect(reading(status).conditions.contains(.noReply))
        #expect(reading(status).state != .syncing)
        status.sync = .idle
        status.connection = .bluetoothOff
        #expect(reading(status).state == .notConnected)
    }

    @Test func evenASmallTransferNeedsCareAndAnEmptyQueueCanStillBeLive() {
        var status = healthy()
        status.deviceKind = .omi
        status.isOmiLive = true
        status.lastOmiAudioAt = now
        let progress = DrainProgress(expected: 2, received: 2, settled: 1)
        for phase in [DrainPhase.downloading(progress), .persisting(progress)] {
            status.sync = phase
            #expect(reading(status).isSavingBacklog)
            #expect(!reading(status).canReportNoBacklog)
            status.connection = .bluetoothOff
            #expect(!reading(status).isSavingBacklog)
            #expect(!reading(status).canReportNoBacklog)
            status.connection = .ready(pendant)
        }
        status.sync = .caughtUp(at: now)
        #expect(!reading(status).isSavingBacklog)
        #expect(reading(status).state == .syncing)
        #expect(reading(status).canReportNoBacklog)
        status.sync = .failed(.storage("full"))
        #expect(!reading(status).canReportNoBacklog)
        #expect(!reading(status).isSavingBacklog)
        #expect(reading(status).state != .syncing)
        status.sync = .idle
        status.lastOmiAudioAt = now - 15
        status.lastReply = now - 600
        #expect(!reading(status).canReportNoBacklog)
        #expect(reading(status).state != .syncing)
    }

    @Test func onlyAnActiveTransferNeedsTheOmiWarning() {
        var status = healthy()
        status.deviceKind = .omi
        status.firmwareRevision = "3.0.21"
        #expect(!reading(status).isReceivingAudio)
        status.sync = .downloading(DrainProgress(expected: 2, received: 1, settled: 0))
        #expect(reading(status).isReceivingAudio)
        status.sync = .persisting(DrainProgress(expected: 2, received: 2, settled: 1))
        #expect(reading(status).isReceivingAudio)
        status.sync = .caughtUp(at: now)
        #expect(!reading(status).isReceivingAudio)
        status.isOmiLive = true
        status.lastOmiAudioAt = now
        #expect(reading(status).isReceivingAudio)
        status.connection = .bluetoothOff
        #expect(!reading(status).isReceivingAudio)
        status.connection = .ready(pendant)
        status.lastOmiAudioAt = now - 60
        #expect(!reading(status).isReceivingAudio)
        status.lastOmiAudioAt = now
        status.sync = .failed(.noReply)
        #expect(!reading(status).isReceivingAudio)
    }

    @Test func onlyRecentAudioFromThisLiveOmiLinkCounts() {
        var status = healthy()
        status.deviceKind = .omi
        status.isOmiLive = true
        status.lastReply = now - 600
        status.lastContact = now
        status.batteryPercent = Observed(89, at: now)
        let stale = CaptureCondition.staleTelemetry(lastContact: now)
        for at: Date? in [nil, now - 20, now + 60] {
            status.lastOmiAudioAt = at
            #expect(reading(status).conditions.contains(stale))
        }
        status.lastOmiAudioAt = now
        status.deviceKind = .limitless
        #expect(reading(status).conditions.contains(stale))
        status.deviceKind = .omi
        status.isOmiLive = false
        status.isOmiLive = true
        #expect(reading(status).conditions.contains(stale))
    }

    @Test func aConfirmedRecordingIsRecordingWithItsStart() {
        let began = now - 1_920
        let recording = reading(healthy(), recordingSince: began)
        #expect(recording.state == .recording)
        #expect(!recording.isFlag && recording.conditions.isEmpty && recording.lowBattery == nil)
        #expect(recording.since == began)
    }

    @Test func aPauseOnThePendantSaysWhenItWasPressed() {
        var status = healthy()
        status.recording = .paused(confirmedAt: now - 20)
        status.lastKnownRecording = Observed(.paused, at: now - 20)
        status.lastButton = Observed(.long, at: now - 24)
        let paused = reading(status, recordingSince: now - 1_000)
        #expect(paused.state == .notRecording)
        #expect(paused.pausedAt == now - 24)
        #expect(paused.since == nil)
        #expect(!paused.isFlag)
        status.lastButton = Observed(.long, at: now - 3_000)
        #expect(reading(status).pausedAt == nil)
    }

    @Test func outOfReachIsOutOfRangeAndFlagged() {
        var status = healthy()
        status.connection = .disconnected(pendant, .linkLost(nil))
        status.recording = .unknown
        let lost = reading(status, since: 600)
        #expect(lost.state == .outOfRange)
        #expect(lost.isFlag)
        #expect(lost.needs == 0)
    }

    @Test func aLinkBlockerIsNotConnected() {
        var status = healthy()
        status.connection = .bluetoothOff
        status.recording = .unknown
        let off = reading(status)
        #expect(off.state == .notConnected)
        #expect(off.isFlag && off.conditions == [.bluetoothOff])
    }

    @Test func noPendantHasNoProblemsOfItsOwn() {
        var status = CaptureStatus()
        status.connection = .idle
        let none = reading(status, known: false)
        #expect(none.state == .noPendant)
        #expect(none.conditions.isEmpty && !none.isFlag)
    }

    @Test func fullStorageOnAConnectedPendantIsFull() {
        var status = healthy()
        status.storage = Observed(
            StorageState(oldestPage: 0, newestPage: 100, session: 1, freePages: 0, totalPages: 40_000), at: now - 6)
        let full = reading(status)
        #expect(full.state == .full)
        #expect(CaptureCondition.isConnectedAndFull(status))
        status.connection = .bluetoothOff
        #expect(!CaptureCondition.isConnectedAndFull(status))
        #expect(full.isFlag && full.conditions == [.pendantStorageFull])
    }

    @Test func aLowBatteryNamesItsLevelOnlyWhileCurrentAndOn() {
        var status = healthy()
        status.batteryPercent = Observed(12, at: now - 6)
        #expect(reading(status).lowBattery == 12)
        #expect(reading(status, lowBattery: nil).lowBattery == nil)
        status.charging = Observed(.charging, at: now - 6)
        #expect(reading(status).lowBattery == nil)
    }

    @Test func staleOrUnknownChargingNeverCountsAsActiveCharging() {
        var status = healthy()
        status.batteryPercent = Observed(1, at: now - 6)
        // Fresh battery + stale charging reading: unknown charge state, never charging or drain estimate.
        status.charging = Observed(.charging, at: now - 400)
        #expect(status.liveChargeReading(now: now) == .unknown)
        #expect(status.liveChargeReading(now: now).liveSuffix(timeLeft: "14 hr") == "")
        #expect(!status.isChargingCurrent(now: now))
        #expect(reading(status).lowBattery == 1)
        #expect(PendantSnapshot(status, previous: nil).liveChargeReading(now: now) == .unknown)

        // Fresh charging reading while connected: active charging suppresses low battery and drain estimate.
        status.charging = Observed(.charging, at: now - 6)
        #expect(status.liveChargeReading(now: now) == .charging)
        #expect(status.liveChargeReading(now: now).liveSuffix(timeLeft: "14 hr") == ", charging")
        #expect(status.isChargingCurrent(now: now))
        #expect(reading(status).lowBattery == nil)
        #expect(PendantSnapshot(status, previous: nil).liveChargeReading(now: now) == .charging)

        // Confirmed not charging is distinct from unknown and carries an optional drain estimate.
        status.charging = Observed(.notCharging, at: now - 6)
        #expect(status.liveChargeReading(now: now) == .notCharging)
        #expect(status.liveChargeReading(now: now).liveSuffix() == "")
        #expect(status.liveChargeReading(now: now).liveSuffix(timeLeft: "14 hr") == ", about 14 hr left")
        #expect(!status.isChargingCurrent(now: now))
        #expect(reading(status).lowBattery == 1)
        #expect(PendantSnapshot(status, previous: nil).liveChargeReading(now: now) == .notCharging)

        // Unverified (Limitless raw non-charging enum) stays unknown and never shows a drain estimate.
        status.charging = Observed(.unverified(0), at: now - 6)
        #expect(status.liveChargeReading(now: now) == .unknown)
        #expect(status.liveChargeReading(now: now).liveSuffix(timeLeft: "14 hr") == "")
        #expect(!status.isChargingCurrent(now: now))
        let unverifiedSnapshot = PendantSnapshot(status, previous: nil)
        #expect(unverifiedSnapshot.charging == nil)
        #expect(unverifiedSnapshot.liveChargeReading(now: now) == .unknown)

        // Connected snapshot with unknown charging never inherits an earlier link's charging flag.
        let previous = PendantSnapshot(link: .notConnected, charging: Observed(true, at: now - 6))
        status.charging = nil
        let connected = PendantSnapshot(status, previous: previous)
        #expect(connected.charging == nil)
        #expect(connected.liveChargeReading(now: now) == .unknown)
        #expect(!connected.isChargingCurrent(now: now))

        // Disconnected / resting with a recent timestamp is an old report, never live charging.
        status.connection = .resting(pendant)
        status.charging = Observed(.charging, at: now - 6)
        #expect(status.liveChargeReading(now: now) == .unknown)
        #expect(!status.isChargingCurrent(now: now))
    }

    @Test func onlyOwnerWorkCountsForTheItem() {
        var status = healthy()
        status.sync = .failed(.incomplete(missingFrom: 7))
        #expect(reading(status).needs == 1)
    }
}
