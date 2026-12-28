import LifeNavigation
import LifeUI
import SwiftUI

/// The Mac Settings right-hand pane: keeps `OverviewPane` mounted and paused behind pushed area/deeper pages
/// rendered through `MacShell.stack(from:)` (`PageRouter`), plus the 44 pt glass button when the column floats.
struct SettingsPane<StackView: View>: View {
    let hasPushedPages: Bool
    let topPageID: UUID?
    let isColumnFloating: Bool
    let isFloatingColumnOpen: Bool
    let closeOverlayTrigger: Int
    let onOpenFloatingColumn: () -> Void
    let onOverlayStateChanged: @MainActor (Bool) -> Void
    let onEscape: @MainActor () -> Void
    let onOpenDestination: @MainActor (OverviewBridge.Destination) -> Void
    let stack: () -> StackView

    private static var leadingButtonInsetX: CGFloat { 36 }
    private static var leadingButtonInsetY: CGFloat { 40 }

    var body: some View {
        let showsOverview = !hasPushedPages
        let showsLeadingButton = isColumnFloating && showsOverview
        ZStack(alignment: .topLeading) {
            OverviewPane(
                isVisible: showsOverview && !isFloatingColumnOpen,
                hasLeadingButton: showsLeadingButton,
                closeOverlayTrigger: closeOverlayTrigger,
                onOverlayStateChanged: onOverlayStateChanged,
                onEscape: onEscape,
                onOpenDestination: onOpenDestination
            )
            .opacity(showsOverview ? 1 : 0)
            .allowsHitTesting(showsOverview && !isFloatingColumnOpen)
            .accessibilityHidden(!showsOverview)

            if hasPushedPages {
                stack()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Palette.bg)
                    .id(topPageID)
                    .transition(.opacity)
            }

            if showsLeadingButton {
                Button(action: onOpenFloatingColumn) {
                    Glyph(.sidebar, size: 18)
                        .foregroundStyle(Palette.fg)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .padding(.leading, Self.leadingButtonInsetX)
                .padding(.top, Self.leadingButtonInsetY)
                .help("Show settings list")
                .accessibilityLabel("Show settings list")
                .accessibilityIdentifier("settings.column.toggle")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(.easeInOut(duration: 0.2), value: hasPushedPages)
    }
}
