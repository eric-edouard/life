import LifeThreadState
import LifeUI
import SwiftUI

/// The Pendant and Settings, on every tab (the owner, 23 Dec 2026): side by side, never merged, in the iPhone Duo's vertical
/// rail wherever the system has one, pages included; on other poses at a tab's root alone, Settings at the top left and the
/// Pendant at the top right. The system draws their glass and their gap.
struct PhoneControls: ViewModifier {
    /// The page they are on: the zoom's source is unique to it, since every tab stays mounted.
    let scope: String
    /// Life's thread and pushed pages, which have no bar for them off the rail.
    var isRailOnly = false
    var centerY: Binding<CGFloat?>? = nil

    @Environment(\.systemRailEdge) private var rail
    @Environment(\.windowSizeClass) private var windowSizeClass
    @Environment(\.pageZoom) private var zoom
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding

    private var isShown: Bool { rail != nil || !isRailOnly }
    /// Unfolded Duo portrait: no vertical rail, regular width — Pendant sits cleanly to the left of Settings.
    private var isDuoPortrait: Bool { rail == nil && windowSizeClass == .regular }

    func body(content: Content) -> some View {
        let pendantPlacement: ToolbarItemPlacement = isDuoPortrait ? .topBarLeading : .topBarTrailing
        let settingsPlacement: ToolbarItemPlacement = rail == nil ? .topBarLeading : .topBarTrailing
        return content.toolbar {
            if isShown, let zoom {
                if !onboarding.hasOnlyPhone(hasKnownPendant: capture.hasKnownPendant) {
                    ToolbarItem(placement: pendantPlacement) { PendantButton(scope: scope) }
                        .matchedTransitionSource(id: PendantButton.zoomID(scope), in: zoom)
                        .prefersVerticalRail()
                    if rail != nil || isDuoPortrait { ToolbarSpacer(.fixed, placement: pendantPlacement) }
                }
                ToolbarItem(placement: settingsPlacement) {
                    SettingsButton(scope: scope)
                        .onGeometryChange(for: CGFloat.self) {
                            $0.frame(in: .global).midY
                        } action: { y in
                            if rail == nil, y > 0 { centerY?.wrappedValue = y }
                        }
                }
                .matchedTransitionSource(id: SettingsButton.zoomID(scope), in: zoom)
                .prefersVerticalRail()
                if rail != nil {
                    ToolbarSpacer(.fixed, placement: .topBarTrailing)
                    ToolbarItem(placement: .topBarTrailing) {
                        RailSearchButton(scope: scope)
                    }
                    .matchedTransitionSource(id: RailSearchButton.zoomID(scope), in: zoom)
                    .prefersVerticalRail()
                }
            }
        }
    }
}

/// Opens the Pendant's page; its mark says whether it records.
struct PendantButton: View {
    let scope: String
    static func zoomID(_ scope: String) -> String { "toolbar.pendant.\(scope)" }

    @Environment(OutsideThreadDoor.self) private var door
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeThread.self) private var thread

    private var isListening: Bool { thread.heyLifeBeforeEntry != nil }

    var body: some View {
        Button {
            door.open(.pendant, zoom: .from(Self.zoomID(scope)))
        } label: {
            mark.frame(width: Metrics.Spacing.xl, height: Metrics.Spacing.xl).contentShape(.circle)
        }
        .accessibilityLabel(
            isListening
                ? "Pendant, listening to Hey Life"
                : capture.isRecording ? "Pendant, recording" : "Pendant, not recording")
    }

    @ViewBuilder private var mark: some View {
        if isListening {
            StateDot(color: Palette.ai, isLit: true)
        } else if capture.isRecording {
            StateDot(color: Palette.fg, isLit: true)
        } else {
            Circle().strokeBorder(Palette.muted, lineWidth: 1.6).frame(width: Metrics.dot, height: Metrics.dot)
        }
    }
}

struct SettingsButton: View {
    let scope: String
    static func zoomID(_ scope: String) -> String { "toolbar.settings.\(scope)" }

    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Button {
            door.open(.settings(nil), zoom: .from(Self.zoomID(scope)))
        } label: {
            Glyph(.settings, size: 24).foregroundStyle(Palette.fg).contentShape(.circle)
        }
        .accessibilityLabel(GlanceCopy.settings)
        .accessibilityIdentifier("thread.settings")
    }
}

/// iPhone Duo vertical rail Search control (sits below Settings, never merged with Pendant or Settings).
private struct RailSearchButton: View {
    let scope: String
    static func zoomID(_ scope: String) -> String { "toolbar.search.\(scope)" }

    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Button {
            Haptics.play(.selection)
            door.open(.search(SearchPresentation(origin: door.selectedTab)), zoom: .from(Self.zoomID(scope)))
        } label: {
            Glyph(.search, size: 22).foregroundStyle(Palette.fg).contentShape(.circle)
        }
        .accessibilityLabel("Search Life")
        .accessibilityIdentifier("thread.search")
    }
}
