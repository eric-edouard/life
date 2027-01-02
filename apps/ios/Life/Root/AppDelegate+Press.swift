import AudioPipeline
import Capture
import Foundation
import Glance
import HeyLife
import Library
import LifeThreadState
import LifeWire
import ServerAPI
import Timeline

extension AppDelegate {
    private var pressPairing: String? {
        guard let server = sync.pairedServerID, life.pairedClientID != nil,
            let pendant = CaptureStore.pairedPeripheral
        else { return nil }
        return [server, pendant.uuidString].joined(separator: "/")
    }

    func receivedButton(_ event: PressEvent) {
        var mark: WakePresses.Mark?
        if let ask = life.thread.heyLife.shown, ask.phase == .listening, ask.sent == nil,
            let wake = HeyLifeRun.activeWake(of: ask), wake.start <= event.at.date
        {
            mark = .init(
                start: wake.start, end: wake.end, ask: ask.id,
                hasActivity: heyLifeOutside.ask(holding: wake.start)?.isShowing ?? false)
        }
        guard let pairing = pressPairing else { return }
        do {
            guard let press = try capture.wakePresses.accept(event, wake: mark, pairing: pairing) else { return }
            appEvent("capture.short_press", ["id": press.id, "mode": press.mode.rawValue])
            if let mark, life.thread.heyLife.shown?.id == mark.ask {
                heyLifeRun.finishListening(at: press.at.date)
            }
            life.thread.reconcilePresses()
            // Its mode may have become known while the press was on its way here.
            if press.mode == .unknown, let known = capture.knownRecordingMode { applyRecordingMode(known) }
        } catch { _ = report(error) }
    }

    func applyRecordingMode(_ mode: PressMode) {
        guard let pairing = pressPairing else { return }
        do {
            for press in try capture.wakePresses.applyMode(mode, pairing: pairing) {
                capture.notifier.receivedPress(paused: true)
                life.thread.markPressPaused(id: press.id)
                sendPausedPress(press, isFirst: true)
            }
        } catch { _ = report(error) }
    }

    func resolveButtons(
        liveOnly: Bool = false, historyPressIDs: Set<String>? = nil, decision: (Date) -> Bool?
    ) {
        guard let pairing = pressPairing else { return }
        let store = capture.wakePresses
        do {
            if let historyPressIDs {
                try store.reconcileHistory(historyPressIDs, pairing: pairing)
            }
            for press in try store.resolve(pairing: pairing, liveOnly: liveOnly, decision: decision) {
                let isLive = store.takeLive(press.id)
                if press.mode == .paused {
                    if isLive {
                        capture.notifier.receivedPress(paused: true)
                        life.thread.showPress(id: press.id, at: press.at.date, isPaused: true)
                    }
                    sendPausedPress(press, isFirst: isLive)
                } else if isLive {
                    beginPress(press)
                } else {
                    sync.queuePress(press) { [capture] in capture.wakePresses.queued(press.id, success: $0) }
                }
            }
            guard !liveOnly, let client = sync.client else { return }
            let source = CaptureStore.deviceID
            for (mark, end) in try store.unconfirmed(pairing: pairing) {
                Task {
                    guard pairing == pressPairing else { return }
                    do {
                        let accepted = try await client.postWake(
                            source: source, start: mark.start, end: mark.end, ask: mark.ask,
                            hasActivity: mark.hasActivity)
                        guard pairing == pressPairing else { return }
                        if !accepted {
                            // A stopped worker or disabled switch cannot disprove a previous registration.
                            // Let history release an explicit noRequest, then drop any unresolved hold.
                            await life.thread.refreshConversation?()
                            guard pairing == pressPairing else { return }
                            try store.refused(mark, pairing: pairing)
                            return
                        }
                        try await client.postWakeSpeechEnd(
                            source: source, start: mark.start, speechEnd: end, closed: false)
                        sync.run(audio: false)
                    } catch { store.retryMark(mark.start) }
                }
            }
        } catch { _ = report(error) }
    }

    private func sendPausedPress(_ press: ShortPress, isFirst: Bool) {
        let screen = life.readScreenInFront()
        guard let request = MainSessionRequest.Press(id: press.id, at: press.at.date, isPaused: true) else {
            capture.wakePresses.acknowledged(press.id, success: false)
            return
        }
        Task {
            let started = ContinuousClock.now
            let ok = await life.thread.sendPress(request, at: press.at.date, screen: screen)
            let sendMs = Self.elapsedMs(since: started)
            capture.wakePresses.acknowledged(press.id, success: ok)
            if isFirst {
                Self.logPressFast(
                    id: press.id, outcome: ok ? "paused" : "send_failed", soundMs: 0, checkMs: 0, sendMs: sendMs)
            }
        }
    }

    private func beginPress(_ press: ShortPress) {
        let screen = life.readScreenInFront()
        life.thread.showPress(id: press.id, at: press.at.date)
        sync.pressTriggered(press) { [capture] in capture.wakePresses.queued(press.id, success: $0) }
        guard capture.transcribesPresses else {
            Self.logPressFast(id: press.id, outcome: "transcription_off", soundMs: 0, checkMs: 0, sendMs: 0)
            return
        }
        guard let pairing = pressPairing, let client = sync.client, let library else {
            Self.logPressFast(id: press.id, outcome: "unpaired", soundMs: 0, checkMs: 0, sendMs: 0)
            return
        }
        let sync = self.sync
        let capture = self.capture
        let audio = capture.pressAudio
        let live = life.liveVoice.session.hearing
        let held: @Sendable (Range<CaptureInstant>) async throws -> Bool = {
            if sync.isDictatingNow || live.overlaps($0.dates) { return true }
            return try await library.isQuiet(overlapping: $0)
        }
        Task {
            let soundStart = ContinuousClock.now
            guard
                let clip = await audio.clip(
                    at: press.at, previous: press.previous,
                    silenceProof: { await capture.checkPressSilence().map(PressAudio.SilenceProof.init) },
                    held: held)
            else {
                Self.logPressFast(
                    id: press.id, outcome: "no_sound", soundMs: Self.elapsedMs(since: soundStart), checkMs: 0,
                    sendMs: 0)
                return
            }
            let soundMs = Self.elapsedMs(since: soundStart)
            guard pairing == pressPairing else {
                Self.logPressFast(id: press.id, outcome: "cancelled", soundMs: soundMs, checkMs: 0, sendMs: 0)
                return
            }
            let maySend: @Sendable () -> Bool = {
                audio.isCurrent(clip)
                    && !sync.isDictatingNow && !live.overlaps(clip.from..<clip.to)
                    && !library.isQuietNow(
                        overlapping: CaptureInstant(clip.from)..<CaptureInstant(clip.to))
            }
            let checkStart = ContinuousClock.now
            let turns: [MainSessionRequest.Press.Turn]
            do {
                turns = try await client.pressTurns(clip.ogg, from: clip.from, to: clip.to, maySend: maySend)
            } catch {
                // The recording owns this same id, including when the check times out.
                Self.logPressFast(
                    id: press.id, outcome: "check_failed", soundMs: soundMs,
                    checkMs: Self.elapsedMs(since: checkStart), sendMs: 0)
                return
            }
            let checkMs = Self.elapsedMs(since: checkStart)
            guard pairing == pressPairing, maySend(),
                let request = MainSessionRequest.Press(id: press.id, at: press.at.date, turns: turns)
            else {
                Self.logPressFast(id: press.id, outcome: "cancelled", soundMs: soundMs, checkMs: checkMs, sendMs: 0)
                return
            }
            let sendStart = ContinuousClock.now
            let ok = await life.thread.sendPress(request, at: press.at.date, screen: screen)
            let sendMs = Self.elapsedMs(since: sendStart)
            Self.logPressFast(
                id: press.id, outcome: ok ? "sent" : "send_failed", soundMs: soundMs, checkMs: checkMs, sendMs: sendMs)
        }
    }

    private static func elapsedMs(since start: ContinuousClock.Instant) -> Int {
        let duration = ContinuousClock.now - start
        let (seconds, attoseconds) = duration.components
        return max(0, Int(seconds) * 1_000 + Int(attoseconds / 1_000_000_000_000_000))
    }

    static func logPressFast(id: String, outcome: String, soundMs: Int, checkMs: Int, sendMs: Int) {
        appEvent(
            "press.fast",
            [
                "id": id,
                "outcome": outcome,
                "sound_ms": "\(soundMs)",
                "check_ms": "\(checkMs)",
                "send_ms": "\(sendMs)",
            ])
    }
}
