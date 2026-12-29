import LifeNavigation
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// What this page's "Ask for any change" is about (`SettingsPageView` sets it); nil: Settings as a whole.
    @Entry var settingsAsk: SettingsAsk?
}

/// A Settings page led by a picture: the page's one selector (`lead`), the picture it changes, then the choices, in one
/// column on every phone. A part with nothing in it leaves no gap.
struct PicturePage<Lead: View, Picture: View, Choices: View>: View {
    let title: String
    let subtitle: String?
    /// Area pages opt in to the two-column desktop layout; deeper pages stay one column (max 560 pt).
    let isWide: Bool
    /// The area whose named place may stand under the columns (`namedPlaceBelow`).
    private let place: SettingsArea?
    private let lead: Lead
    private let picture: Picture
    private let choices: Choices
    @Environment(\.settingsAsk) private var ask

    init(
        title: String, subtitle: String? = nil, isWide: Bool = false, place: SettingsArea? = nil,
        @ViewBuilder lead: () -> Lead, @ViewBuilder picture: () -> Picture, @ViewBuilder choices: () -> Choices
    ) {
        (self.title, self.subtitle, self.isWide, self.place) = (title, subtitle, isWide, place)
        (self.lead, self.picture, self.choices) = (lead(), picture(), choices())
    }

    init(
        title: String, subtitle: String? = nil, isWide: Bool = false, place: SettingsArea? = nil,
        @ViewBuilder picture: () -> Picture, @ViewBuilder choices: () -> Choices
    ) where Lead == EmptyView {
        self.init(
            title: title, subtitle: subtitle, isWide: isWide, place: place, lead: { EmptyView() }, picture: picture,
            choices: choices)
    }

    var body: some View {
        SettingsPageScaffold(title: title, question: subtitle, ask: ask ?? .home, isWide: isWide) {
            part(lead, gap: Metrics.Spacing.xl)
            if isWide {
                settingsColumns(firstGap: Metrics.Spacing.l) {
                    picture
                } second: {
                    choices
                }
                if let place { namedPlaceBelow(place) }
            } else {
                part(picture, gap: Metrics.Spacing.l)
                choices
            }
        }
    }

    private func part(_ content: some View, gap: CGFloat) -> some View {
        Group(subviews: content) { views in
            if !views.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { views }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, gap)
            }
        }
    }
}

#if DEBUG
    /// Plain blocks where the selector, the picture and the choices go.
    private struct PicturePageSample: View {
        @State private var picked = 1

        var body: some View {
            PicturePage(title: "Picture page", subtitle: "What does it look like?") {
                ChoiceSelector(label: "Example", choices: [(1, "One"), (2, "Two")], selection: picked) { picked = $0 }
            } picture: {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius).fill(Palette.tint)
                    .aspectRatio(CGFloat(picked), contentMode: .fit)
            } choices: {
                ForEach(1...6, id: \.self) { SettingsRowButton(title: "Choice \($0)", detail: "What it is now") {} }
            }
            .inPreviewStack()
            .environment(OutsideThreadDoor())
        }
    }

    #Preview("Picture page") { PicturePageSample() }
    #Preview("Picture page, dark") { PicturePageSample().preferredColorScheme(.dark) }
    #Preview("Picture page, largest text") { PicturePageSample().dynamicTypeSize(.accessibility5) }
#endif
