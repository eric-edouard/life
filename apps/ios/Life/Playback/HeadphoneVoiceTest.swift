import AVFoundation
import AudioPipeline
import Glance
import UIKit

/// Try-out build only, never on main: can Life speak in his headphones from a locked phone after a "Hey Life"? Says a
/// fixed line when the wake is heard and another when the answer is in, with an on-device voice. Logs how each went
/// (`headphone_voice.*`): port types, times and codes, never words or device names.
@MainActor
final class HeadphoneVoiceTest: NSObject, AVSpeechSynthesizerDelegate {
    static let shared = HeadphoneVoiceTest()

    private let synthesizer = AVSpeechSynthesizer()
    private var lease: AudioSessionOwner.Lease?
    private var said: Set<String> = []
    private var speaking: (kind: String, asked: Date)?

    override private init() {
        super.init()
        synthesizer.delegate = self
    }

    func follow(_ ask: SpokenAskState?) {
        guard let ask, let kind = HeyLifeCueRouter.kind(for: ask) else { return }
        let line: String
        switch kind {
        case .wake: line = "I'm on it."
        case .answered: line = "Your answer is ready."
        case .sent, .failure: return
        }
        guard said.insert("\(ask.id) \(kind.rawValue)").inserted else { return }
        Task { await say(line, kind: kind.rawValue) }
    }

    private func say(_ line: String, kind: String) async {
        let asked = Date.now
        let session = AVAudioSession.sharedInstance()
        var fields = [
            "kind": kind,
            "app_state": "\(UIApplication.shared.applicationState.rawValue)",
            "locked": "\(!UIApplication.shared.isProtectedDataAvailable)",
            "other_audio": "\(session.isOtherAudioPlaying)",
            "route_before": Self.ports(session),
        ]
        guard !AudioSessionOwner.shared.isRecording else {
            fields["why"] = "recording"
            return appEvent("headphone_voice.skipped", fields)
        }
        guard Self.isHeadphones(session) else {
            fields["why"] = "no_headphones"
            return appEvent("headphone_voice.skipped", fields)
        }
        do {
            lease = try await AudioSessionOwner.shared.takeAsync(.speaking) { [weak self] in
                self?.synthesizer.stopSpeaking(at: .immediate)
            }
        } catch {
            fields["code"] = "\((error as NSError).code)"
            return appEvent("headphone_voice.refused", fields)
        }
        fields["route"] = Self.ports(session)
        fields["session_ms"] = "\(Int(Date.now.timeIntervalSince(asked) * 1000))"
        appEvent("headphone_voice.session", fields)
        // The headphones may have gone while the session opened: never speak into the room.
        guard Self.isHeadphones(session) else { return await finish("route_changed") }
        speaking = (kind, asked)
        let utterance = AVSpeechUtterance(string: line)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        synthesizer.speak(utterance)
    }

    private func finish(_ how: String) async {
        if let speaking {
            appEvent(
                "headphone_voice.ended",
                [
                    "kind": speaking.kind, "how": how,
                    "ms": "\(Int(Date.now.timeIntervalSince(speaking.asked) * 1000))",
                ])
        }
        speaking = nil
        guard let lease else { return }
        self.lease = nil
        await AudioSessionOwner.shared.releaseAsync(lease)
    }

    nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, didStart _: AVSpeechUtterance) {
        Task { @MainActor in
            guard let speaking = self.speaking else { return }
            appEvent(
                "headphone_voice.started",
                [
                    "kind": speaking.kind,
                    "ms": "\(Int(Date.now.timeIntervalSince(speaking.asked) * 1000))",
                ])
        }
    }

    nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) {
        Task { @MainActor in await self.finish("finished") }
    }

    nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) {
        Task { @MainActor in await self.finish("cancelled") }
    }

    private static func ports(_ session: AVAudioSession) -> String {
        session.currentRoute.outputs.map(\.portType.rawValue).joined(separator: ",")
    }

    private static func isHeadphones(_ session: AVAudioSession) -> Bool {
        let outputs = session.currentRoute.outputs.map { (type: $0.portType.rawValue, name: $0.portName) }
        let worn = ["Headphones", "BluetoothA2DPOutput", "BluetoothLE", "BluetoothHFP"]
        return !outputs.isEmpty && outputs.allSatisfy { worn.contains($0.type) } && !PlaybackQuiet.isOutLoud(outputs)
    }
}
