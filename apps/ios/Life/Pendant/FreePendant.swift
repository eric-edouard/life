import Incidents
import LifeUI
import PendantProtocol
import ServerAPI
import SwiftUI

/// Freeing a pendant another phone holds, before pairing it here (Kit's `PendantFreeing` holds every word): in the
/// pairing sheet and in the phone's setup alike. Nothing is sent to the pendant: he frees it himself.
struct FreePendant: View {
    /// Its model; nil: he picks it.
    let kind: DeviceKind?
    /// Shown where he came to move it here: he may have another one.
    var canPairAnother = false
    /// It is free: pairing starts, for that model.
    let done: (DeviceKind) -> Void
    @Environment(ReportedPendantStore.self) private var reported: ReportedPendantStore?
    @State private var page = PendantFreeing.save
    @State private var picked = DeviceKind.limitless

    private var model: DeviceKind { kind ?? picked }

    private var holder: String {
        reported?.reported.map { ReportedPendant.holderName(for: .iphone, platform: $0.linkedPlatform) }
            ?? "your other phone"
    }

    var body: some View {
        SetupStage(
            title: page.title, lead: page.lead(holder: holder), button: page.button, id: "pendant.free.act", act: next,
            others: others,
            picture: {
                PendantPicture(light: 0, isSquare: model == .limitless, led: page.light?.led)
                    .frame(height: Metrics.Settings.pairLamp)
            },
            extra: {
                if page == .save, kind == nil {
                    ChoiceSelector(
                        label: "Which pendant?", choices: DeviceKind.allCases.map { ($0, $0.pickerName) },
                        selection: picked
                    ) { picked = $0 }
                }
            }
        )
        .motion(Motion.standard, value: page)
    }

    private var others: [SetupChoice] {
        switch page {
        case .save:
            [SetupChoice(words: PendantFreeing.lostPhone, act: next)]
                + (canPairAnother ? [SetupChoice(words: PendantFreeing.anotherPendant) { done(model) }] : [])
        case .warn: [SetupChoice(words: "I still have that phone") { page = .save }]
        case .press: [SetupChoice(words: PendantFreeing.staysRed.title) { page = .staysRed }]
        case .staysRed: []
        }
    }

    private func next() {
        if let next = page.next(kind: model) { page = next } else { done(model) }
    }
}

#if DEBUG
    #Preview("Free: save") { ScrollView { FreePendant(kind: nil) { _ in /* made up */ }.padding(Metrics.gutter) } }
#endif
