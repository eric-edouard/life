import CaptureTypes
import Foundation
import PendantProtocol
import Testing

@testable import Incidents

private let id = UUID()
private let start = Date(timeIntervalSince1970: 1_800_000_000)

private func facts(
    _ connection: ConnectionState, _ sync: DrainPhase = .idle, isFull: Bool = true, isRoomKnown: Bool = true
) -> PendantSync.Facts {
    .init(connection: connection, sync: sync, isFull: isFull, isRoomKnown: isRoomKnown)
}

private let downloading = DrainPhase.downloading(DrainProgress(expected: 100, received: 20, settled: 10))

@Test func aSyncRunsUntilThePendantSaysItHasRoom() {
    var sync = PendantSync(since: start)
    #expect(sync.stage == .looking)
    sync.see(facts(.connecting(id)), now: start + 5)
    #expect(sync.stage == .looking)
    sync.see(facts(.ready(id), downloading), now: start + 8)
    #expect(sync.stage == .running)
    // All of it came in, but its last word is still "full".
    sync.see(facts(.ready(id), .caughtUp(at: start + 90)), now: start + 90)
    #expect(sync.stage == .running)
    sync.see(facts(.ready(id), .caughtUp(at: start + 90), isFull: false), now: start + 95)
    #expect(sync.stage == .done)
    // The next minute's sync, or a pendant he carried away, changes nothing said.
    sync.see(facts(.disconnected(id, .linkLost(nil)), downloading), now: start + 200)
    #expect(sync.stage == .done)
}

@Test func anOldCatchUpOrARoomNeverSaidIsNotDone() {
    var sync = PendantSync(since: start)
    sync.see(facts(.ready(id), .caughtUp(at: start - 600), isFull: false), now: start + 1)
    #expect(sync.stage == .looking)
    sync.see(facts(.ready(id), .caughtUp(at: start + 2), isFull: false, isRoomKnown: false), now: start + 3)
    #expect(sync.stage != .done)
}

@Test func aSyncThatEndsEarlySaysWhy() {
    var ran = PendantSync(since: start)
    ran.see(facts(.ready(id), downloading), now: start + 1)
    ran.see(facts(.disconnected(id, .linkLost(nil))), now: start + 20)
    #expect(ran.stage == .stopped)
    // It goes on by itself when the pendant is back.
    ran.see(facts(.ready(id), downloading), now: start + 40)
    #expect(ran.stage == .running)
    ran.see(facts(.ready(id), .failed(.storage("disk"))), now: start + 41)
    #expect(ran.stage == .phoneRefused)
    ran.see(facts(.ready(id), .failed(.noReply)), now: start + 42)
    #expect(ran.stage == .stopped)
    ran.startOver(at: start + 50)
    #expect(ran.stage == .looking && ran.since == start + 50)

    var never = PendantSync(since: start)
    never.see(facts(.connecting(id)), now: start + CaptureCondition.noPendantAfter)
    #expect(never.stage == .notFound)
    never.see(facts(.bluetoothOff), now: start + 70)
    #expect(never.stage == .bluetoothOff)
    // Back on, the minute to find it starts over.
    never.see(facts(.connecting(id)), now: start + 300)
    #expect(never.stage == .looking && never.since == start + 300)
    never.see(facts(.unauthorized), now: start + 71)
    #expect(never.stage == .notAllowed)
    never.see(facts(.busyElsewhere(id)), now: start + 72)
    #expect(never.stage == .noAnswer)
}

@Test func theSyncSaysOnlyTheTimesItKnows() {
    let known = PendantSyncWords(.running, left: .seconds(25 * 60), toGo: .seconds(130))
    #expect(known.title == "25 minutes left on it")
    #expect(known.lead == "Keep it near this iPhone. About 2 minutes to go.")
    let unknown = PendantSyncWords(.running, toGo: .seconds(130))
    #expect(unknown.title == "Syncing your pendant" && unknown.lead == "Keep it near this iPhone.")
    #expect(PendantSyncWords(.running, left: .seconds(20)).title == "1 minute left on it")
    #expect(PendantSyncWords(.running, left: .seconds(5 * 3_600)).title == "5 hours left on it")
    // A pause is his choice: the end never says it records again.
    #expect(PendantSyncWords(.done).lead == "It records by itself.")
    #expect(!PendantSyncWords(.done, isPaused: true).lead.contains("records"))
}

@Test func everyPairingEndHasItsStage() {
    func stage(_ connection: ConnectionState, hasGivenUp: Bool = false) -> PendantPairStage.State {
        PendantPairStage(
            phase: .of(connection: connection, found: id, hasCaughtUp: true, hasGivenUp: hasGivenUp),
            failure: .of(connection: connection, found: id, hasCaughtUp: true, hasGivenUp: hasGivenUp),
            isAsked: connection == .pairingPending(id), kind: nil
        ).state
    }
    #expect(stage(.scanning) == .looking)
    #expect(stage(.connecting(id)) == .found(isAsked: false))
    #expect(stage(.pairingPending(id)) == .found(isAsked: true))
    #expect(stage(.ready(id)) == .paired)
    #expect(stage(.scanTimedOut) == .noneFound && stage(.scanning, hasGivenUp: true) == .noneFound)
    #expect(stage(.bluetoothOff) == .bluetoothOff)
    #expect(stage(.unauthorized) == .notAllowed)
    #expect(stage(.busyElsewhere(id)) == .noAnswer)
    #expect(stage(.pairingPending(id), hasGivenUp: true) == .failed(PendantPairing.didNotPair))
    #expect(stage(.unsupported) == .failed(PendantPairing.Failure.bluetoothUnsupported.words))
}

@Test func restrictedBluetoothNeverOffersLifesSettings() {
    func stage(isRestricted: Bool) -> PendantPairStage {
        PendantPairStage(
            phase: .of(
                connection: .unauthorized, found: nil, hasCaughtUp: true, hasGivenUp: false,
                isBluetoothRestricted: isRestricted),
            failure: .of(
                connection: .unauthorized, found: nil, hasCaughtUp: true, hasGivenUp: false,
                isBluetoothRestricted: isRestricted),
            isAsked: false, kind: nil)
    }
    #expect(stage(isRestricted: true).state == .restricted && stage(isRestricted: true).button == nil)
    #expect(stage(isRestricted: true).lead.contains("Screen Time"))
    #expect(stage(isRestricted: false).state == .notAllowed && stage(isRestricted: false).button != nil)

    var sync = PendantSync(since: start)
    var blocked = facts(.unauthorized)
    blocked.isBluetoothRestricted = true
    sync.see(blocked, now: start + 1)
    #expect(sync.stage == .restricted && PendantSyncWords(sync.stage).button == nil)
    // A profile is no reason while the radio itself is off.
    blocked.connection = .bluetoothOff
    sync.see(blocked, now: start + 2)
    #expect(sync.stage == .bluetoothOff)
}

@Test func pairingNeverGuessesTheModel() {
    let unknown = PendantPairStage(.start).readyLight
    #expect(unknown.contains("blue on a Limitless") && unknown.contains("red on an Omi"))
    #expect(!PendantPairStage(.start, kind: .omi).readyLight.contains("blue"))
    #expect(PendantPairStage(.looking, kind: .omi).light == .red)
    #expect(PendantPairStage(.noneFound).light == nil)
}

@Test func eachLightHeldStillKeepsItsRhythm() {
    func mark(_ kind: DeviceKind, _ id: String) -> PendantLight.StillMark? {
        PendantLight.all(kind).first { $0.id == id }?.stillMark
    }
    #expect(mark(.limitless, "recording") == .steady)
    #expect(mark(.limitless, "charging") == .halves)
    #expect(mark(.limitless, "clock") == .blinks(3) && mark(.limitless, "storageFull") == .blinks(10))
    #expect(mark(.limitless, "microphone") == .breath)
    #expect(mark(.limitless, "startUp") == .fast)
    #expect(mark(.omi, "notConnected") == .steady && mark(.omi, "clock") == .blinks(1))
    #expect(mark(.omi, "safeMode") == .spark && mark(.omi, "off") == PendantLight.StillMark.none)
    for kind in DeviceKind.allCases {
        #expect(Set(PendantLight.all(kind).map(\.name)).count == PendantLight.all(kind).count)
    }
}
