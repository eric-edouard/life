import Incidents
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The Pendant and Settings, on every tab (the owner, 23 Dec 2026): side by side, never merged, in the iPhone Duo's vertical
/// rail wherever the system has one, pages included; on other poses at a tab's root alone, Settings at the top left and the
/// Pendant at the top right. No pendant paired: no Pendant button, pairing is in Settings (the owner, 27 Dec 2026).
/// The system draws their glass and their gap.
struct PhoneControls: ViewModifier {
    /// The page they are on: the zoom's source is unique to it, since every tab stays mounted.
    let scope: String
    /// Life's thread and pushed pages, which have no bar for them off the rail.
    var isRailOnly = false
    var centerY: Binding<CGFloat?>? = nil

    @Environment(\.systemRailEdge) private var rail
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.pageZoom) private var zoom
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door

    @State private var places = BarButtonPlaces()

    private var isShown: Bool { !RootView.showsDetailBesideRoot && (rail != nil || !isRailOnly) }
    /// Unfolded Duo portrait: no vertical rail, regular width — Pendant sits cleanly to the left of Settings.
    private var isDuoPortrait: Bool { phoneLayout == .openUpright }

    func body(content: Content) -> some View {
        let pendantPlacement: ToolbarItemPlacement = isDuoPortrait ? .topBarLeading : .topBarTrailing
        let settingsPlacement: ToolbarItemPlacement = rail == nil ? .topBarLeading : .topBarTrailing
        return content.overlay {
            if isShown, let zoom { BarZoomSources(places: places, zoom: zoom) }
        }
        .toolbar {
            if isShown {
                if onboarding.pendantState == .paired {
                    ToolbarItem(placement: pendantPlacement) {
                        measured(PendantButton(scope: scope), PendantButton.zoomID(scope))
                    }
                    .prefersVerticalRail()
                    if rail != nil || isDuoPortrait { ToolbarSpacer(.fixed, placement: pendantPlacement) }
                }
                ToolbarItem(placement: settingsPlacement) {
                    measured(SettingsButton(scope: scope), SettingsButton.zoomID(scope))
                        .onGeometryChange(for: CGFloat.self) {
                            $0.frame(in: .global).midY
                        } action: { y in
                            if rail == nil, y > 0, door.isFrontLayer(scope),
                                abs((centerY?.wrappedValue ?? -1) - y) > 0.5
                            {
                                centerY?.wrappedValue = y
                            }
                        }
                }
                .prefersVerticalRail()
            }
        }
    }

    private func measured(_ button: some View, _ id: String) -> some View {
        button.zoomPlace(id, in: places) { door.isFrontLayer(scope) }
    }
}

/// Opens the paired Pendant's page; its dot says how it is doing.
struct PendantButton: View {
    let scope: String
    var title: String? = nil
    var isRailButton: Bool = false
    var action: (() -> Void)? = nil
    static func zoomID(_ scope: String) -> String { "toolbar.pendant.\(scope)" }

    @Environment(OutsideThreadDoor.self) private var door
    private var values = PendantButtonValues()

    var body: some View {
        Button {
            if let action {
                action()
            } else {
                door.open(.pendant, zoom: .from(Self.zoomID(scope)))
            }
        } label: {
            if let title {
                HStack(spacing: 6) {
                    mark
                        .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                        .glassEffect(.bar.interactive(), in: .circle)
                    Text(title).foregroundStyle(Palette.fg)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 6)
                .padding(.trailing, Metrics.Spacing.m)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                .contentShape(.capsule)
            } else if isRailButton {
                mark.frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.circle)
            } else {
                mark.frame(width: Metrics.Spacing.xl, height: Metrics.Spacing.xl).contentShape(.circle)
            }
        }
        .accessibilityLabel(values.status.accessibilityLabel)
    }

    @ViewBuilder private var mark: some View {
        if let color = values.status.dotColor {
            StateDot(color: color, isLit: true)
        } else {
            Circle().strokeBorder(Palette.muted, lineWidth: 1.6).frame(width: Metrics.dot, height: Metrics.dot)
        }
    }
}

struct SettingsButton: View {
    let scope: String
    var title: String? = nil
    var isRailButton: Bool = false
    var action: (() -> Void)? = nil
    static func zoomID(_ scope: String) -> String { "toolbar.settings.\(scope)" }

    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Button {
            if let action {
                action()
            } else {
                door.open(.settings(nil), zoom: .from(Self.zoomID(scope)))
            }
        } label: {
            if let title {
                HStack(spacing: 6) {
                    Glyph(.settings, size: Metrics.CompactTab.icon).foregroundStyle(Palette.fg)
                        .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                        .glassEffect(.bar.interactive(), in: .circle)
                    Text(title).foregroundStyle(Palette.fg)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 6)
                .padding(.trailing, Metrics.Spacing.m)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                .contentShape(.capsule)
            } else if isRailButton {
                Glyph(.settings, size: 24).foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .contentShape(.circle)
            } else {
                Glyph(.settings, size: 24).foregroundStyle(Palette.fg).contentShape(.circle)
            }
        }
        .accessibilityLabel(GlanceCopy.settings)
        .accessibilityIdentifier("thread.settings")
    }
}

private extension PendantButtonStatus {
    var dotColor: Color? {
        switch self {
        case .listening: Palette.ai
        case .recording: Palette.fg
        case .idle, .unknown: nil
        }
    }
}
