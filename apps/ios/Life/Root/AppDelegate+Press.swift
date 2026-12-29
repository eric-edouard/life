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
            appEvent("capture.short_press", ["id": press.id, "paused": press.isPausedAtPress ? "1" : "0"])
            if let mark, life.thread.heyLife.shown?.id == mark.ask {
                heyLifeRun.finishListening(at: press.at.date)
            }
            life.thread.reconcilePresses()
        } catch { _ = report(error) }
    }

    func resolveButtons(liveOnly: Bool = false, decision: (Date) -> Bool?) {
        guard let pairing = pressPairing else { return }
        let store = capture.wakePresses
        do {
            for press in try store.resolve(pairing: pairing, liveOnly: liveOnly, decision: decision) {
                if store.takeLive(press.id) {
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

    private func beginPress(_ press: ShortPress) {
        let screen = life.readScreenInFront()
        life.thread.showPress(id: press.id, at: press.at.date)
        sync.pressTriggered(press) { [capture] in capture.wakePresses.queued(press.id, success: $0) }
        guard !press.isPausedAtPress, let pairing = pressPairing, let client = sync.client, let library else { return }
        let sync = self.sync
        let audio = capture.pressAudio
        Task {
            do {
                guard
                    let clip = await audio.clip(
                        at: press.at, previous: press.previous,
                        held: {
                            if sync.isDictatingNow { return true }
                            return try await library.isQuiet(overlapping: $0)
                        }), pairing == pressPairing
                else { return }
                let maySend: @Sendable () -> Bool = {
                    audio.isCurrent(clip)
                        && !sync.isDictatingNow
                        && !library.isQuietNow(
                            overlapping: CaptureInstant(clip.from)..<CaptureInstant(clip.to))
                }
                let turns = try await client.pressTurns(clip.ogg, from: clip.from, to: clip.to, maySend: maySend)
                guard pairing == pressPairing, maySend(),
                    let request = MainSessionRequest.Press(id: press.id, at: press.at.date, turns: turns)
                else { return }
                await life.thread.sendPress(request, screen: screen)
            } catch {
                // The recording owns this same id, including when the check times out.
                return
            }
        }
    }
}
