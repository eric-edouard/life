import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Hosts the single expanding Liquid Glass session pill above the Life tab's `NavigationStack` so it stays centered
/// in the native header when collapsed and grows downward in place into one continuous glass shape when expanded,
/// without clipping in `UINavigationBar`, moving the thread, or disturbing top scroll-edge blur.
struct MainSessionPillHost: ViewModifier {
    let settingsCenterY: CGFloat?
    let isVisible: Bool
    @Binding var isExpanded: Bool

    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var containerFrame: CGRect = .zero
    @State private var safeAreaTop: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: { next in
                if abs(containerFrame.width - next.width) > 0.5 || abs(containerFrame.height - next.height) > 0.5 {
                    containerFrame = next
                }
            }
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.top
            } action: { next in
                if abs(safeAreaTop - next) > 0.5 { safeAreaTop = next }
            }
            .onChange(of: isVisible) { _, visible in
                if !visible && isExpanded { isExpanded = false }
            }
            .overlay(alignment: .top) {
                if isVisible {
                    ZStack(alignment: .top) {
                        OpeningPillDismissal(isExpanded: $isExpanded, label: "Dismiss session details")

                        MainSessionPill(
                            isExpanded: $isExpanded,
                            roomWidth: containerFrame.width,
                            openModelSettings: {
                                Motion.animate(Motion.toast) { isExpanded = false }
                                door.openSettings(.ai(.agents), zoom: .system)
                            }
                        )
                        .frame(minHeight: Metrics.tapTarget, alignment: .top)
                        .offset(y: topOffset)
                    }
                    .ignoresSafeArea(.container, edges: .top)
                }
            }
    }

    /// Between the safe top edge and the pill where there is a vertical rail (Duo folded / landscape).
    static let railTop = Metrics.Spacing.m
    /// Between the window's top edge and the pill on Mac desktop (centres the pill at y = 50, level with the sidebar
    /// toggle and Back).
    static let desktopTop: CGFloat = 32

    private var topOffset: CGFloat {
        if phoneLayout == .desktop { return Self.desktopTop }
        // Never allow the pill to ride above the safe area during fold/unfold or rotation transitions.
        let safeFloor = max(0, safeAreaTop)
        // A rail has no top buttons: rest cleanly below the top safe area.
        guard let settingsCenterY, containerFrame.height > 0 else { return safeFloor + Self.railTop }
        // The overlay ignores the top container safe area, so y = 0 aligns with the screen's top edge:
        // center vertically on `settingsCenterY` on both standard iPhones and unfolded Duo portrait.
        return max(0, settingsCenterY - OpeningPillMetrics.height / 2)
    }
}

/// Approved A: one continuous Liquid Glass pill centered in the native header that grows in place from top center,
/// enclosing the centered model row at top and the context meter, cache status and "Change model" action below.
struct MainSessionPill: View {
    @Binding var isExpanded: Bool
    let roomWidth: CGFloat
    let openModelSettings: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @State private var plugin: PluginChatSession?

    @Environment(LifeStore.self) private var life
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        let expanded = isExpanded
        TimelineView(.periodic(from: .now, by: 30)) { timeline in
            let model = MainSessionPillPresentation(
                status: thread.mainSession,
                settings: settings.value,
                isCompacting: thread.isCompacting,
                isWorking: thread.canStop,
                isOutOfReach: life.isOutOfReach,
                now: timeline.date
            )
            pillSurface(model, isExpanded: expanded, plugin: plugin?.target == life.pairedTarget ? plugin : nil)
        }
        // T3 publishes its final projection after the answer, sometimes after
        // the phone's last thread refresh. Reuse the conditional conversation read.
        .task(id: expanded) { await pollWhileExpanded() }
        .task(id: expanded ? life.pairedTarget : nil) {
            plugin = nil
            guard expanded, let target = life.pairedTarget, let api = life.api as? MCPLifeAPI else { return }
            do {
                let state = try await api.pluginChat(for: target)
                guard !Task.isCancelled, life.pairedTarget == target else { return }
                plugin = state.map { PluginChatSession($0, target: target, api: api) }
            } catch {
                // No answer: the row stays hidden until the pill opens again.
            }
        }
    }

    private func pollWhileExpanded() async {
        guard isExpanded else { return }
        // Let the expand spring settle at 120fps before triggering a background refresh.
        do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
        while !Task.isCancelled {
            if !life.isOutOfReach {
                _ = await life.refreshItemsChecked(sparingResults: true, onlyNews: true)
            }
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    func pillSurface(_ model: MainSessionPillPresentation, isExpanded: Bool, plugin: PluginChatSession?) -> some View {
        OpeningPill(
            isExpanded: $isExpanded,
            roomWidth: roomWidth,
            voiceOverLabel: model.voiceOverLabel,
            hint: isExpanded ? "Collapses session details" : "Shows context and cache details",
            identifier: AID.sessionPill
        ) {
            headerRow(model)
        } details: {
            expandedDetails(model, plugin: plugin)
        }
        .motion(Motion.standard, value: model.isCompacting)
    }

    @ViewBuilder private func headerRow(_ model: MainSessionPillPresentation) -> some View {
        if model.isCompacting && !isExpanded {
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                    .foregroundStyle(Palette.fg)
                Text("Compacting…")
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
            }
        } else {
            ModelPillRow(driver: model.driver, title: model.modelTitle, detail: model.effort)
        }
    }

    private func expandedDetails(_ model: MainSessionPillPresentation, plugin: PluginChatSession?) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if model.isCompacting {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                        .foregroundStyle(Palette.fg)
                    Text("Compacting…")
                        .font(.lineStrong)
                        .foregroundStyle(Palette.fg)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            // Keep the row height stable while T3 refreshes its measurements.
            PillMeterRow(label: "Context", value: model.contextText, fraction: model.context?.fraction)
                .accessibilityElement(children: .combine)

            HStack(spacing: Metrics.Spacing.s) {
                Text("Cache")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                Spacer(minLength: Metrics.Spacing.s)
                Text(model.cacheText)
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.trailing)
            }
            .accessibilityElement(children: .combine)

            if let pendingSwitch = model.pendingSwitchText {
                Text(pendingSwitch)
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button {
                Haptics.play(.selection)
                openModelSettings()
            } label: {
                ChangeModelLabel()
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .accessibilityIdentifier(AID.sessionPillChangeModel)

            if let plugin {
                Button {
                    self.isExpanded = false
                    self.plugin = nil
                    door.open(.pluginChat(plugin), zoom: .system, closed: { plugin.clearLocal() })
                } label: {
                    Text(plugin.chat.name).font(.lineStrong).foregroundStyle(Palette.fg)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                        .pillFill(Palette.tint).contentShape(.capsule)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            }
        }
    }
}

/// Shared header row for a model's name and muted detail, used by `MainSessionPill` and `PluginChatPage`.
struct ModelPillRow: View {
    var driver: String? = nil
    let title: String
    var detail: String? = nil
    var hidesDetailAtAccessibilitySizes = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var showsDetail: Bool {
        !(hidesDetailAtAccessibilitySizes && dynamicTypeSize.isAccessibilitySize)
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if let driver {
                ProviderMark(driver: driver, size: 14)
            }
            Text(title)
                .font(.lineStrong)
                .foregroundStyle(Palette.fg)
                .accessibleLineLimit(1, accessibility: hidesDetailAtAccessibilitySizes ? 1 : nil)
            if showsDetail, let detail, !detail.isEmpty {
                Text(detail)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .accessibleLineLimit(1, accessibility: hidesDetailAtAccessibilitySizes ? 1 : nil)
                    .layoutPriority(1)
            }
        }
    }
}
