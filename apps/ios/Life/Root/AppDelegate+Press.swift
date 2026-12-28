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

    func receivedButton(_ press: ShortPress) {
        if let ask = life.thread.heyLife.shown, ask.phase == .listening, ask.sent == nil,
            let wake = HeyLifeRun.activeWake(of: ask), wake.start <= press.at.date {
            guard let pairing = pressPairing else { return }
            do {
                try capture.wakePresses.hold(press, wake: wake.start, pairing: pairing)
                heyLifeRun.finishListening(at: press.at.date)
            } catch { _ = report(error) }
            return
        }
        beginPress(press, released: false)
    }

    func resolveButtons(liveOnly: Bool = false, decision: (Date) -> Bool?) {
        guard let pairing = pressPairing else { return }
        do {
            for press in try capture.wakePresses.resolve(pairing: pairing, liveOnly: liveOnly, decision: decision) {
                beginPress(press, released: true)
            }
        } catch { _ = report(error) }
    }

    private func beginPress(_ press: ShortPress, released: Bool) {
        let screen = life.readScreenInFront()
        life.thread.showPress(id: press.id, at: press.at.date)
        sync.pressTriggered(press) { [capture] success in
            guard released else { return }
            do { try capture.wakePresses.queued(press.id, success: success) } catch { _ = report(error) }
        }
        guard !press.isPausedAtPress, let pairing = pressPairing, let client = sync.client, let library else { return }
        let audio = capture.pressAudio
        Task {
            guard let clip = await audio.clip(at: press.at, previous: press.previous, held: {
                try await library.isQuietOrDictating(overlapping: $0)
            }), pairing == pressPairing, audio.isCurrent(clip),
                !library.isQuietOrDictatingNow(overlapping: CaptureInstant(clip.from)..<CaptureInstant(clip.to)),
                let turns = try? await client.pressTurns(clip.ogg, from: clip.from, to: clip.to),
                pairing == pressPairing, audio.isCurrent(clip),
                !library.isQuietOrDictatingNow(overlapping: CaptureInstant(clip.from)..<CaptureInstant(clip.to)),
                let request = MainSessionRequest.Press(id: press.id, at: press.at.date, turns: turns)
            else { return }
            await life.thread.sendPress(request, screen: screen)
        }
    }
}
