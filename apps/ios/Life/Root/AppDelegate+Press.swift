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
        guard let server = sync.pairedServerID, let client = life.pairedClientID,
            let pendant = CaptureStore.pairedPeripheral else { return nil }
        return [server, client, pendant.uuidString].joined(separator: "/")
    }

    func receivedButton(_ event: PressEvent) {
        var mark: WakePresses.Mark?
        if let ask = life.thread.heyLife.shown, ask.phase == .listening, ask.sent == nil,
            let wake = HeyLifeRun.activeWake(of: ask), wake.start <= event.at.date {
            mark = .init(start: wake.start, end: wake.end, ask: ask.id,
                         hasActivity: heyLifeOutside.ask(holding: wake.start)?.isShowing ?? false)
        }
        guard let pairing = pressPairing else { return }
        saveButton(event, mark: mark, pairing: pairing)
    }

    private func saveButton(_ event: PressEvent, mark: WakePresses.Mark?, pairing: String) {
        let store = capture.wakePresses
        do {
            guard let press = try store.accept(event, wake: mark, pairing: pairing) else { return }
            appEvent("capture.short_press", ["id": press.id, "paused": press.isPausedAtPress ? "1" : "0"])
            if let mark, life.thread.heyLife.shown?.id == mark.ask {
                heyLifeRun.finishListening(at: press.at.date)
            }
            life.thread.reconcilePresses()
        } catch {
            _ = report(error)
            let generation = store.generation
            Task {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard generation == store.generation, pairing == pressPairing else { return }
                saveButton(event, mark: mark, pairing: pairing)
            }
        }
    }

    func resolveButtons(liveOnly: Bool = false, decision: (Date) -> Bool?) {
        guard let pairing = pressPairing else { return }
        let store = capture.wakePresses
        do {
            for press in try store.resolve(pairing: pairing, liveOnly: liveOnly, decision: decision) {
                if store.takeLive(press.id) {
                    beginPress(press)
                } else {
                    sync.queuePress(press) { [capture] in Self.queued(press, in: capture, success: $0) }
                }
            }
            guard !liveOnly, let client = sync.client else { return }
            let source = CaptureStore.deviceID
            for (mark, end) in try store.unconfirmed(pairing: pairing) {
                Task {
                    guard pairing == pressPairing else { return }
                    do {
                        guard try await client.postWake(source: source, start: mark.start, end: mark.end,
                                                        ask: mark.ask, hasActivity: mark.hasActivity),
                            pairing == pressPairing,
                            try await client.postWakeSpeechEnd(source: source, start: mark.start, speechEnd: end, closed: false)
                        else { store.retryMark(mark.start); return }
                        sync.run(audio: false)
                    } catch { store.retryMark(mark.start) }
                }
            }
        } catch { _ = report(error) }
    }

    private static func queued(_ press: ShortPress, in capture: CaptureStore, success: Bool) {
        do { try capture.wakePresses.queued(press.id, success: success) } catch { _ = report(error) }
    }

    private func beginPress(_ press: ShortPress) {
        let screen = life.readScreenInFront()
        life.thread.showPress(id: press.id, at: press.at.date)
        sync.pressTriggered(press) { [capture] in Self.queued(press, in: capture, success: $0) }
        guard !press.isPausedAtPress, let pairing = pressPairing, let client = sync.client, let library else { return }
        let audio = capture.pressAudio
        Task {
            do {
                guard let clip = await audio.clip(at: press.at, previous: press.previous, held: {
                    try await library.isQuietOrDictating(overlapping: $0)
                }), pairing == pressPairing, audio.isCurrent(clip),
                    !library.isQuietOrDictatingNow(overlapping: CaptureInstant(clip.from)..<CaptureInstant(clip.to))
                else { return }
                let turns = try await client.pressTurns(clip.ogg, from: clip.from, to: clip.to)
                guard pairing == pressPairing, audio.isCurrent(clip),
                    !library.isQuietOrDictatingNow(overlapping: CaptureInstant(clip.from)..<CaptureInstant(clip.to)),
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
