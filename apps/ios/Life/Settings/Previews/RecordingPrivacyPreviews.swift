#if DEBUG
    import LifeUI
    import LifeWire
    import ServerAPI
    import SwiftUI

    enum RecordingPrivacyPreview: String, CaseIterable {
        case everyone, conversations, words, conversationsWords, localSpeech, ownerVoice, unknown, picking
        case waiting, opened, empty, unheard, setup, notKept

        @MainActor @ViewBuilder var screen: some View {
            switch self {
            case .setup:
                DayRecordingPrivacy { _ in }.background(Palette.bg).areaPreview()
            case .notKept:
                AudioNotKept().padding().card(Palette.tint).padding().frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Palette.bg)
            case .waiting, .opened, .empty, .unheard:
                let list = voices
                SettingsPageScaffold(title: "New voices") {
                    NewVoicesList(voices: list, opened: self == .opened ? list.first?.id : nil, sample: sample) { _ in }
                }.areaPreview()
            default:
                let mine = self == .conversations || self == .conversationsWords
                let audio = self != .words && self != .conversationsWords
                RecordingPrivacyPage(picked: self == .picking ? .init(myConversations: true, keepsAudio: false) : nil)
                    .areaPreview(
                        [
                            RecordingPrivacy.voices: mine ? #""my_conversations""# : #""everyone""#,
                            RecordingPrivacy.audio: audio ? #""audio_and_words""# : #""words""#,
                        ], unknown: self == .unknown ? [RecordingPrivacy.audio] : [],
                        needs: self == .ownerVoice ? "owner_voice" : self == .localSpeech ? "local_speech" : "nothing")
            }
        }

        @MainActor private var voices: [NewVoice] {
            if self == .empty { return [] }
            return (0..<(self == .unheard ? 1 : 3)).map { index in
                let start = Date.now.timeIntervalSince1970 - Double(index * 3600 + (self == .unheard ? 90000 : 600))
                let json = """
                    {"id":"00000000-0000-4000-8000-00000000000\(index)","startedAt":\(start),"endedAt":\(start + 60),"deletedAt":\(start + (self == .unheard ? 604800 : 86400)),"isUnheard":\(self == .unheard)}
                    """
                let decoder = JSONDecoder()
                decoder.dateDecodingStrategy = .secondsSince1970
                return madeUp { try decoder.decode(NewVoice.self, from: Data(json.utf8)) }
            }
        }

        @MainActor private var sample: NewVoice.Clip {
            madeUp {
                try JSONDecoder().decode(
                    NewVoice.Clip.self, from: Data(#"{"audio":"","words":"Is this seat taken?"}"#.utf8))
            }
        }
    }

    struct RecordingPrivacyPreviews: PreviewProvider {
        static var previews: some View {
            ForEach(RecordingPrivacyPreview.allCases, id: \.self) { state in
                ForEach([ColorScheme.light, .dark], id: \.self) { scheme in
                    state.screen.preferredColorScheme(scheme).previewDisplayName(state.rawValue)
                }
            }
        }
    }
#endif
