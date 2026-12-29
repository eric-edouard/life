import LifeNavigation
import LifeUI
import SwiftUI

/// The Mac Settings right-hand pane: keeps `OverviewPane` mounted and paused behind pushed area/deeper pages
/// rendered through `MacShell.stack(from:)` (`PageRouter`), plus the 44 pt glass button when the column floats.
struct SettingsPane<StackView: View>: View {
    let pushedCount: Int
    let areaPageID: UUID?
    let isColumnFloating: Bool
    let isFloatingColumnOpen: Bool
    let closeOverlayTrigger: Int
    let onOpenFloatingColumn: () -> Void
    let onOverlayStateChanged: @MainActor (Bool) -> Void
    let onEscape: @MainActor () -> Void
    let onOpenDestination: @MainActor (OverviewBridge.Destination) -> Void
    let stack: () -> StackView

    private static var overviewButtonInsetX: CGFloat { 36 }
    private static var overviewButtonInsetY: CGFloat { 40 }
    private static var areaButtonInsetX: CGFloat { Metrics.gutter }
    private static var areaButtonInsetY: CGFloat { Metrics.Spacing.s }

    var body: some View {
        let hasPushedPages = pushedCount > 0
        let showsOverview = !hasPushedPages
        let showsLeadingButton = SettingsColumnRow.showsFloatingColumnButton(
            isColumnFloating: isColumnFloating, pushedCount: pushedCount)
        ZStack(alignment: .topLeading) {
            OverviewPane(
                isVisible: showsOverview && !isFloatingColumnOpen,
                hasLeadingButton: showsLeadingButton && showsOverview,
                closeOverlayTrigger: closeOverlayTrigger,
                onOverlayStateChanged: onOverlayStateChanged,
                onEscape: onEscape,
                onOpenDestination: onOpenDestination
            )
            .opacity(showsOverview ? 1 : 0)
            .allowsHitTesting(showsOverview && !isFloatingColumnOpen)
            .accessibilityHidden(!showsOverview)

            if showsOverview && !isFloatingColumnOpen {
                PageAgentsPill()
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.trailing, Self.overviewButtonInsetX)
                    .padding(.top, Self.overviewButtonInsetY)
            }

            if hasPushedPages {
                stack()
                    .padding(.top, showsLeadingButton ? Metrics.tapTarget + 2 * Self.areaButtonInsetY : 0)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Palette.bg)
                    .id(areaPageID)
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
                .padding(.leading, showsOverview ? Self.overviewButtonInsetX : Self.areaButtonInsetX)
                .padding(.top, showsOverview ? Self.overviewButtonInsetY : Self.areaButtonInsetY)
                .help("Show settings list")
                .accessibilityLabel("Show settings list")
                .accessibilityIdentifier("settings.column.toggle")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(.easeInOut(duration: 0.2), value: hasPushedPages)
    }
}
