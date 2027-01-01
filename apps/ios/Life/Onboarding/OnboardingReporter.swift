import CaptureTypes
import Foundation
import Incidents
import LifeTransport
import LifeWire
import PendantProtocol

/// Where onboarding and pendant pairing get stuck, for Life's developer: each step shown, done or skipped and each
/// change of the pendant's connection while pairing, to the paired Life (`POST /reporting/phone`), which forwards them
/// only under Share feature usage. Nothing before the phone is paired, nothing queued: best effort.
@MainActor
final class OnboardingReporter {
    private let life: LifeStore
    private var stepShownAt: Date?
    private var pairing: (kind: DeviceKind, since: Date, state: String?, isPaired: Bool, firmware: String?)?

    private var observed: (version: Int, since: Int64?)?

    private func canReport() -> Bool {
        let period = life.usagePeriod
        if observed?.version != period.version || observed?.since != period.since || !life.sharesUsage {
            stepShownAt = nil
            pairing = nil
            observed = (period.version, period.since)
        }
        return life.sharesUsage
    }

    init(life: LifeStore) { self.life = life }

    /// Records a post-setup UI failure shown or "Try again" tap (`reporting.diagnostics`).
    func uiFailure(_ surface: String, action: String) {
        life.reportUiFailure(surface, action: action)
    }

    func clearUiFailure(_ surface: String) {
        life.clearUiFailure(surface)
    }

    /// A step shown: its seconds are those spent in the step before.
    func shown(_ stage: OnboardingStage, now: Date = .now) {
        guard canReport() else { return }
        send(.step("shown", Self.stepName(stage), seconds: stepShownAt.map { now.timeIntervalSince($0) } ?? 0))
        stepShownAt = now
    }

    /// A step done or skipped: its seconds are those spent in it.
    func left(_ stage: OnboardingStage, isSkipped: Bool, now: Date = .now) {
        guard canReport(), let stepShownAt else { return }
        let seconds = now.timeIntervalSince(stepShownAt)
        // Going on without a pendant ends its pairing's story: a later connection is no part of it.
        if isSkipped, stage == .page(.pendant) { pairing = nil }
        send(.step(isSkipped ? "skipped" : "done", Self.stepName(stage), seconds: seconds))
    }

    /// A pairing try began: what follows counts from now.
    func pairingBegan(_ kind: DeviceKind, now: Date = .now) {
        pairing = canReport() ? (kind, now, nil, false, nil) : nil
    }

    /// The pendant's connection changed while a pairing runs, until its first sync.
    func connection(_ connection: ConnectionState, now: Date = .now) {
        // Several heard is still looking to the server's heartbeat, but here it is where pairing waits on him.
        let state = if case .choosing = connection { "several_nearby" } else { connection.caseName }
        guard canReport(), let p = pairing, p.state != state else { return }
        pairing?.state = state
        sendPendant("pendant_pairing_state", now: now, state: state)
        if !p.isPaired, case .ready = connection {
            pairing?.isPaired = true
            sendPendant("pendant_paired", now: now)
        }
    }

    /// The pendant's firmware version, once per pairing: tells which firmware a pairing that fails ran.
    func firmware(_ revision: String?, now: Date = .now) {
        guard canReport(), let p = pairing, let revision, p.firmware != revision,
            let report = PhoneReport.pendantFirmware(
                kind: p.kind.rawValue, revision: revision, seconds: now.timeIntervalSince(p.since))
        else { return }
        pairing?.firmware = revision
        send(report)
    }

    /// His pick among several heard: the closest or another.
    func chose(isClosest: Bool, now: Date = .now) {
        sendPendant("pendant_chosen", now: now, reason: isClosest ? "closest" : "not_closest")
    }

    /// The pairing failed, by class.
    func failed(_ failure: PendantPairing.Failure, now: Date = .now) {
        sendPendant("pendant_pairing_failed", now: now, reason: failure.rawValue)
    }

    /// A sync caught up: the first after pairing ends the pairing's story.
    func caughtUp(now: Date = .now) {
        guard canReport(), pairing?.isPaired == true else { return }
        sendPendant("pendant_first_sync_done", now: now)
        pairing = nil
    }

    private func sendPendant(_ event: String, now: Date, state: String? = nil, reason: String? = nil) {
        guard canReport(), let p = pairing else { return }
        send(
            .pendant(
                event, kind: p.kind.rawValue, seconds: now.timeIntervalSince(p.since), state: state, reason: reason))
    }

    /// An event that is no step's nor pairing's (an Omi firmware update's), with the same rules.
    func send(_ report: PhoneReport) {
        life.reportUsage(report)
    }

    static func stepName(_ stage: OnboardingStage) -> String {
        switch stage {
        case .pair: "pair"
        case .page(let page): page.rawValue
        case .day: "all_set"
        }
    }
}

@MainActor
extension LifeStore {
    fileprivate var sharesUsage: Bool {
        isPaired && !isOutOfReach && usagePeriod.client == pairedClientID && usagePeriod.since != nil
    }

    /// Best-effort post-setup UI failure/retry telemetry (`POST /reporting/phone`, gated by `reporting.diagnostics`).
    func reportUiFailure(_ surface: String, action: String) {
        guard isPaired, !isOutOfReach, errorPeriod.client == pairedClientID, let since = errorPeriod.since else {
            return
        }
        let api = self.api
        let report = PhoneReport.Submission(PhoneReport.FailureTracker.shared.record(surface, action: action))
        let version = errorPeriod.version
        Task {
            guard isPaired, !isOutOfReach, errorPeriod.client == pairedClientID,
                errorPeriod.version == version, errorPeriod.since == since
            else { return }
            try? await api.reportToDeveloper(report)
        }
    }

    /// One failed dictation, or how a later try of it went: held until Life can be reached (`HeldReports`).
    func reportDictationFailure(_ report: PhoneReport) {
        guard let client = pairedClientID else { return }
        HeldReports().add([.init(report)], for: client)
        sendHeldReports()
    }

    /// After each read of his settings, and each new report. One that never got there waits,
    /// and so does one an older Life refuses: it goes once that computer is updated.
    func sendHeldReports() {
        guard let client = pairedClientID, errorPeriod.client == client else { return }
        let held = HeldReports()
        guard errorPeriod.since != nil else {
            held.clear()
            return
        }
        guard !isOutOfReach else { return }
        let reports = held.due(for: client)
        guard !reports.isEmpty else { return }
        held.clear()
        let (api, version) = (self.api, errorPeriod.version)
        Task {
            for (sent, report) in reports.enumerated() {
                guard pairedClientID == client, errorPeriod.version == version else { return }
                do { try await api.reportToDeveloper(report) } catch {
                    guard pairedClientID == client, errorPeriod.version == version,
                        let error = error as? MCPError
                    else { continue }
                    guard [.unreachable, .offline, .timedOut].contains(error) else {
                        held.refused(report, for: client)
                        continue
                    }
                    held.add(Array(reports[sent...]), for: client)
                    return
                }
            }
        }
    }

    func clearUiFailure(_ surface: String) {
        PhoneReport.FailureTracker.shared.clear(surface)
    }

    /// Best-effort usage telemetry (`POST /reporting/phone`, gated by `reporting.analytics`).
    func reportUsage(_ observation: @autoclosure () -> PhoneReport?) {
        guard sharesUsage, let observation = observation() else { return }
        let report = PhoneReport.Submission(observation)
        let api = self.api
        let version = usagePeriod.version
        let since = usagePeriod.since
        Task {
            guard sharesUsage, usagePeriod.version == version, usagePeriod.since == since else { return }
            try? await api.reportToDeveloper(report)
        }
    }

    func beginSession(startKind: String? = nil) {
        guard sharesUsage else { return }
        PhoneReport.UsageTracker.shared.beginSession(startKind: startKind, now: now())
    }

    func endSession() {
        reportUsage(PhoneReport.UsageTracker.shared.endSession(now: now()))
    }

    func enterSurface(_ surface: String) {
        reportUsage(PhoneReport.UsageTracker.shared.enterSurface(surface, now: now()))
    }

    func leaveCurrentSurface() {
        reportUsage(PhoneReport.UsageTracker.shared.leaveCurrentSurface(now: now()))
    }

    func reportReadLatency(surface: String, durationSeconds: TimeInterval, outcome: String) {
        reportUsage(
            PhoneReport.UsageTracker.shared.readLatency(
                surface: surface, durationSeconds: durationSeconds, outcome: outcome))
    }

    func reportNetworkState(_ state: String) {
        reportUsage(PhoneReport.UsageTracker.shared.recordNetworkState(state, now: now()))
    }

    func reportPermission(_ permission: String, state: String) {
        reportUsage(PhoneReport.UsageTracker.shared.recordPermission(permission, state: state))
    }

    func reportWorkerRun(
        worker: String,
        outcome: String,
        attemptBucket: String? = nil,
        durationSeconds: TimeInterval? = nil
    ) {
        reportUsage(
            PhoneReport.UsageTracker.shared.workerRun(
                worker: worker,
                outcome: outcome,
                attemptBucket: attemptBucket,
                durationSeconds: durationSeconds))
    }

    func reportPushEvent(kind: String, outcome: String) {
        reportUsage(PhoneReport.UsageTracker.shared.pushEvent(kind: kind, outcome: outcome))
    }
}
