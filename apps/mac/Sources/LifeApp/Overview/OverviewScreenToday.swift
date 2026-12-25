import AppKit
import LifeAppWire
import LifeSettingsCore
import LifeSettingsUI
import LifeWire
import SwiftUI

/// One level under "Remember the screen" on this Mac's panel: today as marks, a time to forget, and the apps Life reads.
struct OverviewScreenToday: View {
    /// The one control with a level under it.
    static let control = "screen-words"

    let store: ScreenTodayStore
    let control: OverviewState.Control
    let chosen: OverviewState.Action?
    let problem: String?
    let act: (OverviewState.Press) -> Void
    let choose: (OverviewState.Control.Choice) -> Void
    let back: () -> Void
    let close: () -> Void
    @State private var isNaming = false
    @State private var name = ""

    private static let look = ScreenTodayLook(
        line: Brand.sans(Brand.TextSize.line), strong: Brand.sans(Brand.TextSize.line, Brand.Weight.semibold),
        caption: Brand.sans(Brand.FontSize.caption), tight: Brand.Spacing.xs, small: Brand.Spacing.s,
        medium: Brand.Spacing.m, large: Brand.Spacing.xl, control: Brand.Size.controlHeight,
        icon: Brand.Size.tapTarget, titleIcon: Brand.Size.compactIntegrationIcon,
        spinner: Spinner())

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                HStack {
                    round("chevron.left", "Back", act: back)
                    Spacer()
                    round("xmark", "Close", act: close).keyboardShortcut(.cancelAction)
                }
                Text(control.label).font(Brand.sans(26, Brand.Weight.semibold)).tracking(-0.4)
                    .accessibilityAddTraits(.isHeader)
                OverviewControl(control: control, chosen: chosen, act: act, choose: choose, isUnderItsName: true)
                if let problem {
                    Text(problem).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if control.fix != nil {
                    Text("Nothing new is remembered until then. What’s there stays.")
                        .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ScreenTodayView(
                    store: store, look: Self.look, computer: "Mac", isQuiet: control.now != "on" || control.fix != nil,
                    excludeOther: {
                        name = ""
                        isNaming = true
                    }
                ) { app, name, size in MacAppIcon(app: app, name: name, size: size) }
            }
            .padding(Brand.Spacing.xl)
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.panel, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: Brand.panel, style: .continuous))
        .environment(\.settingsTheme, MacSettingsView.theme)
        .alert("Exclude an app", isPresented: $isNaming) {
            TextField("Its name", text: $name)
            Button("Exclude", action: exclude)
            Button("Cancel", role: .cancel) { name = "" }
        } message: {
            Text("From now on. What’s already there stays.")
        }
    }

    private func exclude() {
        Task { [name] in await store.exclude(name) }
    }

    private func round(_ symbol: String, _ label: String, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Image(systemName: symbol).font(Brand.system(size: 12, weight: .bold)).foregroundStyle(Brand.muted)
                .frame(width: OverviewLayout.closeButton, height: OverviewLayout.closeButton).floatingGlass(
                    in: Circle()
                )
                .contentShape(Circle())
        }
        .buttonStyle(.plain).accessibilityLabel(label)
    }
}

/// An app of this Mac by its bundle id, as its own icon; one it doesn't have, by its first letter.
private struct MacAppIcon: View {
    let app, name: String
    let size: CGFloat

    var body: some View {
        if let place = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: place.path)).resizable().scaledToFit()
                .frame(width: size, height: size).accessibilityHidden(true)
        } else {
            Integration.icon(name, size: size)
        }
    }
}
