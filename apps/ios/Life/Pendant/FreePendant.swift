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
    /// The phone that holds it, where his computer knows; nil: "your other phone".
    let elsewhere: ReportedPendant?
    /// Shown where he came to move it here: he may have another one.
    var canPairAnother = false
    /// Out of the guide, where the page around it has no close button.
    var cancel: (() -> Void)?
    /// It is free: pairing starts, for that model.
    let done: (DeviceKind) -> Void
    @State private var page = PendantFreeing.save
    @State private var picked = DeviceKind.limitless

    private var model: DeviceKind { kind ?? picked }

    private var holder: String {
        elsewhere.map { ReportedPendant.holderName(for: .iphone, platform: $0.linkedPlatform) } ?? "your other phone"
    }

    var body: some View {
        SetupStage(
            title: page.title, lead: page.lead(holder: holder), button: page.button, id: "pendant.free.act", act: next,
            others: others + (cancel.map { [SetupChoice(words: "Cancel", act: $0)] } ?? []),
            picture: {
                PendantPicture(light: 0, isSquare: model == .limitless, led: page.light?.led)
                    .frame(height: Metrics.Settings.pairLamp)
            },
            extra: {
                if page == .save, model == .limitless {
                    Text(PendantFreeing.forgetWarning).font(.line).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                }
                if page == .save, kind == nil {
                    ChoiceSelector(
                        label: "Which pendant?", choices: DeviceKind.allCases.map { ($0, $0.pickerName) },
                        selection: picked
                    ) { picked = $0 }
                }
            }
        )
        .motion(Motion.standard, value: page)
        // The cost is in the lead: it is read out, not only the title.
        .onChange(of: page) { _, page in
            AccessibilityNotification.Announcement("\(page.title). \(page.lead(holder: holder))").post()
        }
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
    #Preview("Free: save") {
        ScrollView { FreePendant(kind: nil, elsewhere: nil) { _ in /* made up */ }.padding(Metrics.gutter) }
    }
#endif
