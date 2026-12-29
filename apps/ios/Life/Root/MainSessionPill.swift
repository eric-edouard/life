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
            .onChange(of: isExpanded) { _, expanded in
                guard expanded else { return }
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            .overlay(alignment: .top) {
                if isVisible {
                    ZStack(alignment: .top) {
                        // Only while the thread shows, where Escape's Back has nothing to close.
                        OpeningPillDismissal(isExpanded: $isExpanded, label: "Dismiss session details")

                        MainSessionPill(
                            isExpanded: $isExpanded,
                            roomWidth: containerFrame.width,
                            openRoom: openRoom,
                            barButton: barButton,
                            openModelSettings: { door.openSettings(.ai(.agents), zoom: .system) }
                        )
                        // One slot, as tall as the buttons beside it: the pill, one row or two, is centred in it by itself.
                        .frame(minHeight: barButton)
                        .offset(y: topOffset)
                    }
                    .ignoresSafeArea(.container, edges: .top)
                }
            }
    }

    /// The most the open pill takes, the field below in sight: past it the agents scroll, between Life's row and a plugin's.
    private var openRoom: CGFloat {
        max(Metrics.tapTarget * 6, containerFrame.height - topOffset - Metrics.tapTarget * 3)
    }

    /// As tall as the system draws the round buttons beside it.
    private var barButton: CGFloat { phoneLayout == .openUpright ? Metrics.wideBarButton : Metrics.tapTarget }

    /// Between the safe top edge and the pill where there is a vertical rail (Duo folded / landscape).
    static let railTop = Metrics.Spacing.m
    /// Between the window's top edge and the pill's slot on Mac desktop (centres the pill at y = 50, level with the
    /// sidebar toggle and Back).
    static let desktopTop: CGFloat = 28

    private var topOffset: CGFloat {
        if phoneLayout == .desktop { return Self.desktopTop }
        // Never allow the pill to ride above the safe area during fold/unfold or rotation transitions.
        let safeFloor = max(0, safeAreaTop)
        // A rail has no top buttons: rest cleanly below the top safe area.
        guard let settingsCenterY, containerFrame.height > 0 else {
            return safeFloor + Self.railTop - (Metrics.tapTarget - MainSessionPill.height) / 2
        }
        // The overlay ignores the top container safe area, so y = 0 aligns with the screen's top edge:
        // center vertically on `settingsCenterY` on both standard iPhones and unfolded Duo portrait.
        return max(0, settingsCenterY - barButton / 2)
    }
}

/// One continuous Liquid Glass pill in the header (the owner's pick B, "One list", 29 Dec 2026). Closed: the model, and
/// while agents run a second, quiet row for them. Open, it grows in place into one list: Life with its warmth, how full
/// its context is and Change, then each agent (glossary, "agent work overview"), then a plugin's chat.
struct MainSessionPill: View {
    /// Closed with no agent running: less than the room it is laid out in, which it fills with a second row.
    static let height = Metrics.tapTarget - Metrics.Spacing.s

    @Binding var isExpanded: Bool
    let roomWidth: CGFloat
    let openRoom: CGFloat
    /// The height of the round buttons beside it, which two rows fill.
    var barButton = Metrics.tapTarget
    let openModelSettings: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @State private var plugin: PluginChatSession?

    @Environment(LifeStore.self) private var life
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
            pillSurface(
                model, work: life.isOutOfReach ? nil : agentWork.value, isExpanded: expanded,
                isOutOfReach: life.isOutOfReach, plugin: plugin?.target == life.pairedTarget ? plugin : nil,
                now: timeline.date)
        }
        // T3 publishes its final projection after the answer, sometimes after
        // the phone's last thread refresh. Reuse the conditional conversation read.
        .task(id: expanded) { await pollWhileExpanded() }
        .task(id: expanded) { if expanded { await life.refreshAgentWork() } }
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

    func pillSurface(
        _ model: MainSessionPillPresentation, work: AgentWorkNow?, isExpanded: Bool, isOutOfReach: Bool,
        plugin: PluginChatSession?, now: Date
    ) -> some View {
        let appears = reduceMotion ? Motion.fade : .opacity.combined(with: .scale(scale: 0.96, anchor: .top))
        return Group {
            if isExpanded {
                AtMost(height: openRoom) {
                    list(model, work: work, isOutOfReach: isOutOfReach, plugin: plugin, now: now)
                }
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.vertical, Metrics.Spacing.s)
                .appears(appears)
            } else {
                Button(action: toggle) {
                    closedRows(model, work: work)
                        .frame(minHeight: work?.label == nil ? Self.height : barButton)
                        .padding(.horizontal, Metrics.Spacing.l)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel([model.voiceOverLabel, work?.label].compactMap { $0 }.joined(separator: ", "))
                .accessibilityHint("Shows Life’s model and what your agents are working on")
                .accessibilityIdentifier(AID.sessionPill)
                .appears(Motion.fade)
            }
        }
        .openingPillGlass(isExpanded: isExpanded, roomWidth: roomWidth, barButton: barButton)
        .motion(Motion.toast, value: work)
        .motion(Motion.standard, value: model.isCompacting)
        .haptic(.impact(weight: .light), trigger: work?.running.count ?? 0)
    }

    private func toggle() {
        Haptics.play(.selection)
        Motion.animate(Motion.toast) { isExpanded.toggle() }
    }

    /// Opens a page, then closes. Closing in the same change brings the top buttons back as the page comes in, and the
    /// pill could stay drawn over it. Beside the page, in a wide window, nothing else closes it.
    private func leave(for page: () -> Void) {
        page()
        Task { isExpanded = false }
    }

    private func closedRows(_ model: MainSessionPillPresentation, work: AgentWorkNow?) -> some View {
        VStack(spacing: Metrics.Spacing.hairlineGap) {
            if model.isCompacting {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    Text("Compacting…").font(.lineStrong)
                }
                .foregroundStyle(Palette.fg)
            } else {
                ModelPillRow(
                    driver: model.driver, title: model.modelTitle, detail: model.effort,
                    hidesDetailAtAccessibilitySizes: true)
            }
            if let work, let label = work.label {
                RunningAgentsRow(work: work, label: label)
                    .appears()
            }
        }
        .lineLimit(1)
    }

    private func list(
        _ model: MainSessionPillPresentation, work: AgentWorkNow?, isOutOfReach: Bool, plugin: PluginChatSession?,
        now: Date
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            lifeRow(model)
            if let pendingSwitch = model.pendingSwitchText {
                Text(pendingSwitch)
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, Spinner.Size.workPage.rawValue + Metrics.Spacing.m)
                    .padding(.bottom, Metrics.Spacing.s)
            }
            let blocks = work?.pillBlocks ?? []
            AgentWorkList(work: work, isOutOfReach: isOutOfReach, now: now) { matter in
                leave { door.open(.matter(matter), zoom: .system) }
            } footer: {
                if !blocks.isEmpty {
                    if let plugin { chatRow(plugin) }
                    ForEach(blocks) { block in
                        if let plugin, block.opensChat(plugin.chat.pluginId) {
                            Button {
                                openChat(plugin)
                            } label: {
                                blockView(block)
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Opens chat")
                        } else {
                            blockView(block)
                        }
                    }
                }
            }
            .layoutPriority(-1)
            if blocks.isEmpty, let plugin { chatRow(plugin) }
        }
    }

    private func openChat(_ plugin: PluginChatSession) {
        leave {
            self.plugin = nil
            door.open(.pluginChat(plugin), zoom: .system, closed: { plugin.clearLocal() })
        }
    }

    private func chatRow(_ plugin: PluginChatSession) -> some View {
        Button {
            openChat(plugin)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                disc { Glyph(.chat, size: 16).foregroundStyle(Palette.fg) }
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(plugin.chat.name).font(.lineStrong).foregroundStyle(Palette.fg)
                    if plugin.chat.switches.isApart {
                        Text("Kept apart from Life").font(.meta).foregroundStyle(Palette.muted)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: Metrics.tapTarget + Metrics.Spacing.s)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.top, Metrics.Spacing.m)
    }

    private func blockView(_ block: PluginPillBlock) -> some View {
        let color =
            switch block.accent {
            case "ok": Palette.ok
            case "ai": Palette.ai
            case "flag": Palette.flag
            default: Palette.fg
            }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(verbatim: block.headline).font(.settingsFigure).foregroundStyle(color)
            if let detail = block.detail {
                Text(verbatim: detail).font(.meta).foregroundStyle(Palette.muted)
            }
            if let progress = block.progress {
                ProgressView(value: progress).progressViewStyle(.linear).tint(color)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .background(Palette.wash, in: RoundedRectangle(cornerRadius: 18))
        .accessibilityElement(children: .combine)
        .padding(.top, Metrics.Spacing.s)
    }

    private func lifeRow(_ model: MainSessionPillPresentation) -> some View {
        AtTextSize { textSize in lifeRow(model, isStacked: textSize.isAccessibilitySize) }
            // Its own height first: the list below is what scrolls.
            .fixedSize(horizontal: false, vertical: true)
    }

    /// In the largest text Change stands under Life's words, which then wrap whole.
    private func lifeRow(_ model: MainSessionPillPresentation, isStacked: Bool) -> some View {
        let row =
            isStacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        let name =
            isStacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.zero))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.xs))
        return row {
            Button(action: toggle) {
                HStack(spacing: Metrics.Spacing.m) {
                    disc { ProviderMark(driver: model.driver, size: 15) }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        name {
                            Text(model.modelTitle).font(.rowTitle).foregroundStyle(Palette.fg)
                            if let effort = model.effort {
                                Text(effort).font(.body15).foregroundStyle(Palette.muted).layoutPriority(1)
                            }
                        }
                        if model.isCompacting {
                            HStack(spacing: Metrics.Spacing.xs) {
                                Spinner(size: .small)
                                Text("Compacting…")
                            }
                        } else {
                            Text(model.standing).contentTransition(.numericText())
                        }
                    }
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Metrics.tapTarget + Metrics.Spacing.s)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(model.voiceOverLabel), context \(model.contextText), cache \(model.cacheText)")
            .accessibilityHint("Closes these details")
            .accessibilityIdentifier(AID.sessionPill)

            Button {
                Haptics.play(.selection)
                leave(for: openModelSettings)
            } label: {
                Text("Change")
                    .font(.lineStrong)
                    .fixedSize()
                    .foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.m)
                    .frame(minHeight: Metrics.chip)
                    .pillFill(Palette.tint)
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .accessibilityLabel("Change model")
            .accessibilityIdentifier(AID.sessionPillChangeModel)
        }
    }

    private func disc(@ViewBuilder _ mark: () -> some View) -> some View {
        mark()
            .frame(width: Spinner.Size.workPage.rawValue, height: Spinner.Size.workPage.rawValue)
            .background(Palette.tint, in: .circle)
            .accessibilityHidden(true)
    }
}

/// Reads the text size where it is drawn, so `pillSurface` holds outside a pill's own body too (`SessionPillStates`).
private struct AtTextSize<Content: View>: View {
    @ViewBuilder let content: (DynamicTypeSize) -> Content
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View { content(textSize) }
}

/// Its content's own height, offered no more than `height`.
private struct AtMost: Layout {
    let height: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: height))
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

struct RunningAgentsRow: View {
    let work: AgentWorkNow
    let label: String
    var ringLimit = 3

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.tight) {
                ForEach(work.running.prefix(ringLimit)) { turn in
                    WorkRing(work: turn, diameter: .pillRow)
                        .appears(.scale(scale: 0.4).combined(with: .opacity))
                }
            }
            .opacity(Metrics.Opacity.callTint)
            Text(label).font(.meta).foregroundStyle(Palette.muted).contentTransition(.interpolate)
        }
        .accessibleLineLimit(1, accessibility: 1)
    }
}
