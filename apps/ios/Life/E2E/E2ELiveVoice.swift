#if DEBUG
    import Foundation
    import LifeTransport
    import LifeWire

    @MainActor
    enum E2ELiveVoice {
        static let demoVoices: [LiveVoiceVoice] = [
            LiveVoiceVoice(
                id: "aoede", name: "Aoede", detail: "Soft, calm, and soothing",
                gender: .female, pitch: .high),
            LiveVoiceVoice(
                id: "charon", name: "Charon", detail: "Informative and steady",
                gender: .male, pitch: .low),
            LiveVoiceVoice(
                id: "puck", name: "Puck", detail: "Bright, upbeat, and clear",
                gender: .male, pitch: .high),
            LiveVoiceVoice(
                id: "leda", name: "Leda", detail: "Warm, relaxed, and easy-going",
                gender: .female, pitch: .medium),
            LiveVoiceVoice(
                id: "fenrir", name: "Fenrir", detail: "Deep, grounded, and direct",
                gender: .male, pitch: .low),
            LiveVoiceVoice(
                id: "kore", name: "Kore", detail: "Crisp, articulate, and poised",
                gender: .female, pitch: .medium),
            LiveVoiceVoice(
                id: "fr-ca-01", name: "Warm and engaging", language: "fr-CA",
                gender: .female, pitch: .medium, place: "Montreal", age: 53),
            LiveVoiceVoice(
                id: "fr-fr-01", name: "Confident and clear", language: "fr-FR",
                gender: .female, pitch: .low, place: "Paris", age: 38),
            LiveVoiceVoice(
                id: "fr-ch-01", name: "Calm and reassuring", language: "fr-CH",
                gender: .male, pitch: .low, place: "Geneva", age: 47),
            LiveVoiceVoice(
                id: "fr-be-01", name: "Light and conversational", language: "fr-BE",
                gender: .male, pitch: .medium, place: "Brussels", age: 31),
        ]

        /// 2,000+ generated made-up voices across languages for smooth-scroll and filter verification.
        static let demoVoicesLarge: [LiveVoiceVoice] = {
            var list = demoVoices
            let languages: [(tag: String, places: [String])] = [
                ("fr-FR", ["Paris", "Lyon", "Montreal", "Brussels"]),
                ("en-US", ["Boston", "Chicago", "London", "Dublin", "Sydney", "Toronto"]),
                ("es-ES", ["Madrid", "Mexico City", "Buenos Aires"]),
                ("de-DE", ["Berlin", "Munich", "Zurich"]),
                ("it-IT", ["Milan", "Rome"]),
                ("ja-JP", ["Tokyo", "Osaka"]),
                ("pt-BR", ["Lisbon", "Sao Paulo"]),
                ("nl-NL", ["Amsterdam", "Antwerp"]),
                ("ko-KR", ["Seoul"]),
                ("sv-SE", ["Stockholm"]),
            ]
            let tones = [
                "Warm and engaging",
                "Confident and clear",
                "Calm and reassuring",
                "Textured, resonant, and soothing",
                "Light, airy, and precise",
                "Friendly and approachable",
                "Crisp and articulate",
                "Deep, velvety, and unhurried",
                "Bright and conversational",
                "Steady and thoughtful",
            ]
            let genders: [LiveVoiceVoice.Gender] = [.female, .male, .female, .male, .neutral]
            let pitches: [LiveVoiceVoice.Pitch] = [.low, .medium, .high]

            list.reserveCapacity(demoVoices.count + 2000)
            for i in 0..<2000 {
                let lang = languages[i % languages.count]
                let place = lang.places[(i / languages.count) % lang.places.count]
                let tone = tones[(i * 7 + 3) % tones.count]
                let gender = genders[i % genders.count]
                let pitch = pitches[(i / 2) % pitches.count]
                let age = 22 + ((i * 11) % 48)
                list.append(
                    LiveVoiceVoice(
                        id: "demo-voice-\(i)",
                        name: tone,
                        language: lang.tag,
                        gender: gender,
                        pitch: pitch,
                        place: place,
                        age: age
                    ))
            }
            return list
        }()

        /// `E2E_LIVE_VOICE_NEEDS`: every conversation ends at once for want of it (`ended.setup`).
        private static var events: [LiveVoiceEvent] {
            guard
                let need = ProcessInfo.processInfo.environment["E2E_LIVE_VOICE_NEEDS"]
                    .flatMap(LiveVoiceSetup.Need.init(rawValue:))
            else { return ScriptedLiveVoiceNetwork.defaultScript }
            return [
                .ended(
                    reason: .failed, message: "Live voice can’t start yet.",
                    setup: LiveVoiceSetup(need, provider: "openai"))
            ]
        }

        /// `E2E_LIVE_VOICE`: the voice he talks with, `openai` or `gemini`.
        static func configureIfRequested(_ life: LifeStore) {
            guard let provider = ProcessInfo.processInfo.environment["E2E_LIVE_VOICE"] else { return }
            life.liveVoice.info = LiveVoiceInfo(
                id: provider, name: "Live voice",
                appearance: IntegrationAppearance(accent: .solid("#8AB4F8"), symbol: "wave"))
            life.liveVoice.demoDriver = (ScriptedLiveVoiceNetwork(events: events), ScriptedLiveVoiceAudio())
            life.liveVoice.voices.demo = demoVoicesLarge
        }
    }
#endif
