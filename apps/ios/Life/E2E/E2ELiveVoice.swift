#if DEBUG
    import Foundation
    import LifeTransport
    import LifeWire

    @MainActor
    enum E2ELiveVoice {
        static let demoInfo = LiveVoiceInfo(
            id: "gemini-live",
            name: "Gemini Live",
            appearance: IntegrationAppearance(accent: .solid("#8AB4F8"), symbol: "wave")
        )

        static let demoVoices: [LiveVoiceVoice] = [
            LiveVoiceVoice(id: "aoede", name: "Aoede", detail: "Light and relaxed"),
            LiveVoiceVoice(id: "charon", name: "Charon", detail: "Steady and low"),
            LiveVoiceVoice(id: "puck", name: "Puck", detail: "Upbeat"),
        ]

        static func configureIfRequested(_ life: LifeStore) {
            guard ProcessInfo.processInfo.environment["E2E_LIVE_VOICE"] == "1" else { return }
            life.liveVoiceInfo = demoInfo
            life.liveVoiceDemoDriver = (ScriptedLiveVoiceNetwork(), ScriptedLiveVoiceAudio())
            life.liveVoiceVoices.demo = demoVoices
        }
    }
#endif
