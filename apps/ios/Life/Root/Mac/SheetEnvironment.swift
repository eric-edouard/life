import Library
import LifeUI
import LifeWire
import SwiftUI

/// Captures the presenting view's stores and custom environment values so a Mac Catalyst `.sheet` or
/// `.fullScreenCover` already holds them when `PresentationHostingController.init` evaluates
/// `bridgedPresentation` before `SheetBridge` attaches the parent graph.
struct ModalSheetEnvironment: DynamicProperty {
    @Environment(CaptureStore.self) private var capture: CaptureStore?
    @Environment(\.library) private var library
    @Environment(SyncStore.self) private var sync: SyncStore?
    @Environment(PlaybackStore.self) private var playback: PlaybackStore?
    @Environment(AppleHealthReader.self) private var appleHealth: AppleHealthReader?
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(ReportedPendantStore.self) private var reportedPendant: ReportedPendantStore?
    @Environment(\.facePictures) private var facePictures
    @Environment(\.designCatalog) private var designCatalog
    @Environment(\.draftFileOpening) private var draftFileOpening
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.softwareKeyboardUp) private var softwareKeyboardUp
    @Environment(\.openURL) private var openURL

    @ViewBuilder
    func apply<V: View>(
        to content: V, life: LifeStore, door: OutsideThreadDoor, pageZoom: Namespace.ID?
    ) -> some View {
        content
            .environment(capture)
            .environment(\.library, library)
            .environment(sync)
            .environment(life)
            .environment(playback)
            .environment(appleHealth)
            .environment(onboarding)
            .environment(reportedPendant)
            .environment(\.facePictures, facePictures)
            .stores(in: life)
            .environment(door)
            .environment(\.designCatalog, designCatalog)
            .environment(\.draftFileOpening, draftFileOpening)
            .environment(\.pageZoom, pageZoom)
            .environment(\.hasTrailingSideBar, hasTrailingSideBar)
            .environment(\.phoneLayout, phoneLayout)
            .environment(\.softwareKeyboardUp, softwareKeyboardUp)
            .environment(\.openURL, openURL)
            .foregroundStyle(Palette.fg)
            .tint(Palette.fg)
            .menuStyle(LabelMenuStyle())
            .menuIndicator(.hidden)
    }
}

/// On Mac Catalyst (Mac idiom), SwiftUI's default menu style draws a pop-up button bezel that drops or replaces
/// custom `Menu` labels. Render menus as plain buttons without a system disclosure chevron so every `Menu` keeps
/// its own label as on iPhone.
private struct LabelMenuStyle: MenuStyle {
    func makeBody(configuration: Configuration) -> some View {
        Menu(configuration)
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
    }
}

extension View {
    /// Mirrors root-only environment values outside `ModalLevel(level: 0)` on Mac Catalyst so sheets
    /// (including nested sheets) inherit the live values instead of defaults.
    @ViewBuilder
    func catalystModalEnvironment(
        designCatalog: DesignCatalog,
        draftFileOpening: DraftFileOpening,
        pageZoom: Namespace.ID
    ) -> some View {
        environment(\.designCatalog, designCatalog)
            .environment(\.draftFileOpening, draftFileOpening)
            .environment(\.pageZoom, pageZoom)
            .foregroundStyle(Palette.fg)
            .tint(Palette.fg)
            .menuStyle(LabelMenuStyle())
            .menuIndicator(.hidden)
    }
}
