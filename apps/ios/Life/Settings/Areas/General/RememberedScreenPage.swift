import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeSettingsCore
import LifeSettingsUI
import LifeUI
import LifeWire
import SwiftUI

/// Remember the screen on Computer's page: its switch, what it read today, and the way to its page.
struct RememberedScreenRow: View {
    let setting: Setting
    let screen: RememberedScreen
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeReachability.self) private var reachability
    @Environment(\.dynamicTypeSize) private var size
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, SettingsMap.remembersScreen)
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        LiveSwitch(setting: setting) { isOn, failure, set in
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                layout {
                    Button {
                        door.openSettings(.rememberedScreen, zoom: .from(source))
                    } label: {
                        HStack(spacing: Metrics.Spacing.s) {
                            SettingsRowWords(
                                title: "Remember the screen", detail: screen.line, isFlagged: screen.needsHim)
                            RowValue()
                            Spacer(minLength: Metrics.Spacing.zero)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                    .accessibilityIdentifier(AID.settingsRow(SettingsMap.remembersScreen))
                    .pageZoomSource(source)
                    if screen.needsHim {
                        GlassKey(title: screen.fix, isDisabled: reachability.isOutOfReach) {
                            door.open(.settings(.finishAtComputer(.screen)), zoom: .system)
                        }
                    }
                    RowSwitch(title: "Remember the screen", isOn: isOn, set: set)
                }
                .padding(.vertical, Metrics.Spacing.s)
                .frame(minHeight: Metrics.Settings.row)
                SettingsFailure(text: failure)
            }
        }
    }
}

/// One level down: today as marks on his day, a time to forget, and the apps he excludes. The computer's own panel draws
/// the same (`ScreenTodayView`).
struct RememberedScreenPage: View {
    /// How this phone reads and changes it, and what is already held.
    let way: ScreenTodayStore.Way
    let held: ScreenToday?
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var size
    @State private var store: ScreenTodayStore?

    private var look: ScreenTodayLook {
        ScreenTodayLook(
            line: TypeStep.line.font(at: size), strong: TypeStep.lineStrong.font(at: size),
            caption: TypeStep.meta.font(at: size), tight: Metrics.Spacing.xs, small: Metrics.Spacing.s,
            medium: Metrics.Spacing.m, large: Metrics.Spacing.xl, control: Metrics.tapTarget,
            icon: Metrics.Settings.rowTile, titleIcon: Metrics.Settings.nameMark,
            spinner: Spinner(size: .small))
    }

    var body: some View {
        let view = settings.value
        let screen = RememberedScreen(
            view, windows: store?.today?.count, system: ComputerSystem(hostUpdates.platform))
        SettingsPageScaffold(
            title: "Remember the screen", question: "Find anything you saw on your computer.", ask: .computer
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                if let remembers = view?.setting(SettingsMap.remembersScreen) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        SettingsLiveSwitch(
                            setting: remembers, title: "Remember what I see",
                            detail: screen.isOn ? screen.line : "Off. What’s already there stays.",
                            isFlagged: screen.needsHim)
                        if screen.needsHim || screen.isWaiting {
                            Text("Nothing new is remembered until then. What’s there stays.")
                                .font(.line).foregroundStyle(Palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            ComputerStepButton(
                                step: FinishStep.screen.rawValue, title: screen.fix, isWaiting: screen.isWaiting)
                        }
                    }
                }
                if let store {
                    ScreenTodayView(
                        store: store, look: look,
                        computer: "computer", isWindows: hostUpdates.status?.platform == .windows,
                        isQuiet: !screen.isOn || screen.needsHim || screen.isWaiting, isOff: reachability.isOutOfReach,
                        excludeOther: { door.openSettings(.value(SettingsMap.excludedApps), zoom: .system) },
                        icon: { ScreenAppIcon(app: $0, name: $1, size: $2) }
                    )
                    .environment(\.settingsTheme, .phone)
                }
            }
        }
        .task { await follow() }
    }

    /// Once a minute while this page is in front: the day moves no faster than that.
    private func follow() async {
        let store = store ?? ScreenTodayStore(way: way, today: held)
        self.store = store
        while !Task.isCancelled {
            await store.read()
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }
}

/// An app of his computer: its mark where Life knows the product, else its first letter.
private struct ScreenAppIcon: View {
    let app, name: String
    let size: CGFloat

    var body: some View {
        ProductTile(product: KnownProduct(appName: name) ?? Self.apple[app], name: name, size: size)
            .accessibilityHidden(true)
    }

    private static let apple: [String: KnownProduct] = [
        "com.apple.mail": .mail, "com.apple.Notes": .notes, "com.apple.Photos": .photos,
        "com.apple.MobileSMS": .imessage,
    ]
}
