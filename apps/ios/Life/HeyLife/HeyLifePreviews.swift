#if DEBUG
    import Foundation
    import LifeReadState
    import LifeWire
    import ServerAPI
    import SwiftUI

    /// Every state of Hey Life's page over made-up facts: nothing is recorded, read or saved.
    private func hey(_ stage: HeyLifeFlow.Stage, _ setup: HeyLifeSetup = .preview(.unknown), isKnown: Bool = false)
        -> some View
    {
        HeyLifePage(
            pose: HeyLifePose(
                stage: stage, setup: setup,
                voice: OwnerVoiceStatus(state: isKnown ? .ready : .needed, exemplars: isKnown ? 4 : 0))
        )
        .areaPreview()
    }

    private func stands(_ change: (inout HeyLifeSetup) -> Void) -> some View {
        var setup = HeyLifeSetup.preview()
        change(&setup)
        return hey(.standing, setup, isKnown: true)
    }

    private let phoneOnly = HeyLifeSetup(voice: .unknown, hasPendant: false)

    // The voice
    #Preview("Hey Life: ask, with a pendant") { hey(.ask) }
    #Preview("Hey Life: ask, with this iPhone") { hey(.ask, phoneOnly) }
    #Preview("Hey Life: microphone off") { hey(.micOff, phoneOnly) }
    #Preview("Hey Life: pendant getting ready") { hey(.opening) }
    #Preview("Hey Life: reading aloud") { hey(.reading(since: .now)) }
    #Preview("Hey Life: finishing") { hey(.closing) }
    #Preview("Hey Life: too short") { hey(.tooShort) }
    #Preview("Hey Life: listen back") { hey(.listenBack(Data())) }
    #Preview("Hey Life: saving") { hey(.saving(Data())) }
    #Preview("Hey Life: not saved") { hey(.notSaved(Data(), isBusy: false)) }
    #Preview("Hey Life: refused") { hey(.refused(OwnerVoiceStatus(state: .unavailable).unavailableLine)) }
    #Preview("Hey Life: older computer") {
        hey(.needsUpdate("Update Life on your computer to set up your voice."))
    }
    #Preview("Hey Life: computer offline") { hey(.noAnswer(nil)) }
    #Preview("Hey Life: known, no pendant") { hey(.known, phoneOnly, isKnown: true) }

    // Trying it
    #Preview("Hey Life: try it") { hey(.trying, .preview(), isKnown: true) }
    #Preview("Hey Life: heard") { hey(.heard, .preview(), isKnown: true) }
    #Preview("Hey Life: not heard") { hey(.notHeard, .preview(), isKnown: true) }
    #Preview("Hey Life: ready") { hey(.ready(isHim: true), .preview(), isKnown: true) }
    #Preview("Hey Life: not sure it was them") { hey(.notSure, .preview(), isKnown: true) }

    // Where it stands
    #Preview("Hey Life: stands ready") { stands { _ in } }
    #Preview("Hey Life: off") { stands { $0.isOn = false } }
    #Preview("Hey Life: needs a pendant") { stands { $0.hasPendant = false } }
    #Preview("Hey Life: pendant out of reach") { stands { $0.isPendantAway = true } }
    #Preview("Hey Life: needs more voice") { stands { $0 = .preview(verified: 1, refused: 4) } }
    #Preview("Hey Life: AI signed out") { stands { $0.isAISignedOut = true } }
    #Preview("Hey Life: speech into words") { stands { $0.needsWords = true } }
    #Preview("Hey Life: unread") { stands { $0.voice = nil } }

    // Dark and large text
    #Preview("Hey Life: listen back, dark") { hey(.listenBack(Data())).preferredColorScheme(.dark) }
    #Preview("Hey Life: ready, dark") { hey(.ready(isHim: false), isKnown: true).preferredColorScheme(.dark) }
    #Preview("Hey Life: reading, large text") {
        hey(.reading(since: .now)).dynamicTypeSize(.accessibility2)
    }
    #Preview("Hey Life: listen back, large text") {
        hey(.listenBack(Data())).dynamicTypeSize(.accessibility2)
    }

    /// The same states on a phone, for screenshots: `-heyLifePose <name>`, or `reel` to watch one turn into the next.
    struct HeyLifeDemo: View {
        let pose: HeyLifePose

        var body: some View { HeyLifePage(pose: pose).sheetStack().preferredColorScheme(CatalogView.scheme) }

        static var selected: HeyLifePose? {
            CommandLine.arguments.drop { $0 != "-heyLifePose" }.dropFirst().first.flatMap(pose)
        }

        private static func pose(_ name: String) -> HeyLifePose? {
            let sample = Data()
            let stages: [String: HeyLifeFlow.Stage] = [
                "ask": .ask, "micOff": .micOff, "opening": .opening, "reading": .reading(since: .now),
                "closing": .closing, "tooShort": .tooShort, "listenBack": .listenBack(sample),
                "saving": .saving(sample), "notSaved": .notSaved(sample, isBusy: false), "noAnswer": .noAnswer(nil),
                "known": .known, "trying": .trying, "heard": .heard, "notHeard": .notHeard,
                "ready": .ready(isHim: false), "itsYou": .ready(isHim: true), "notSure": .notSure,
                "cannotAnswer": .cannotAnswer,
                "needsUpdate": .needsUpdate("Update Life on your computer to set up your voice."),
            ]
            if let stage = stages[name] { return HeyLifePose(stage: stage) }
            var setup = HeyLifeSetup.preview()
            switch name {
            case "stands": break
            case "untaught": setup.voice = .unknown
            case "off": setup.isOn = false
            case "needsPendant": setup.hasPendant = false
            case "pendantAway": setup.isPendantAway = true
            case "moreVoice": setup = .preview(verified: 1, refused: 4)
            case "signedOut": setup.isAISignedOut = true
            case "unread": setup.voice = nil
            case "reel":
                return HeyLifePose(
                    stage: .ask,
                    reel: [
                        .opening, .reading(since: .now.addingTimeInterval(5)), .closing, .listenBack(sample),
                        .saving(sample), .trying, .heard, .ready(isHim: false), .ready(isHim: true),
                    ])
            default: return nil
            }
            return HeyLifePose(setup: setup)
        }
    }
#endif
