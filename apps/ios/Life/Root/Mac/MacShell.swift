import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

extension RootView {
    static var showsDetailBesideRoot: Bool { true }

    func authenticated<Phone: View>(@ViewBuilder phone: () -> Phone) -> some View {
        MacShell(
            pairing: life.pairedLife, refresh: life.refreshIntegrations,
            root: { tab(for: $0) },
            detail: { page in
                lifeEnvironment(DesktopPage(page: page, life: life))
            })
    }
}

extension Binding where Value == [OutsideThreadDoor.Shown] {
    var rootStack: Self { .constant([]) }
}

private struct DesktopPage: View {
    let page: OutsideThreadDoor.Shown
    let life: LifeStore
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Group {
            if case .pendant = page.what {
                DesktopPendantPage()
            } else {
                RoutePageContent.view(for: page.what, life: life)
            }
        }
        .id(page.id)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.bg)
        .environment(\.pageID, page.id)
        .environment(\.isTopLayer, door.isTopLayer(page.id, in: page.tab))
        .toastsUnderHeader()
    }
}

private struct DesktopPendantPage: View {
    private var status = PendantButtonStatus()

    var body: some View {
        SettingsPageScaffold(title: "Pendant") {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                SettingsFactRow(title: "Status", detail: status.statusText, isFlagged: status.isBroken) {
                    mark
                }
                if let why = status.integration?.why, !why.isEmpty {
                    Text(why)
                        .font(.line)
                        .foregroundStyle(status.isBroken ? Palette.flag : Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let holds = status.integration?.holds, !holds.isEmpty {
                    SettingsFactRow(title: "Recordings", detail: holds)
                }
                Text("Pairing, recording, and firmware updates live in Life on your iPhone.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Metrics.Spacing.s)
            }
        }
    }

    @ViewBuilder private var mark: some View {
        if let color = status.dotColor {
            StateDot(color: color, isLit: true)
        } else {
            Circle().strokeBorder(Palette.muted, lineWidth: 1.6).frame(width: Metrics.dot, height: Metrics.dot)
        }
    }
}

private enum MacSidebarLayout {
    static let scope = "mac.sidebar"
    static let compactWidthThreshold: CGFloat = 1120
    static let railWidth: CGFloat = 72
    static let expandedWidth: CGFloat = 186
}

private struct MacShell<Root: View, Detail: View>: View {
    typealias Page = OutsideThreadDoor.Shown

    let pairing: PairedLife?
    let refresh: () async -> Void
    let root: (AppTab) -> Root
    let detail: (Page) -> Detail
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(MessagingStore.self) private var messaging
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage("mac.sidebar.collapsed") private var isSidebarCollapsed = false
    @Namespace private var tabPill
    @State private var hiddenContext: UUID?
    private var pendantStatus = PendantButtonStatus()

    private var tab: AppTab { door.selectedTab }
    private var path: [Page] { door.path(of: tab) }
    private var settingsIndex: Int? { door.settingsHomeIndex }
    private var selectedSidebarTab: AppTab? { settingsIndex == nil ? tab : nil }

    var body: some View {
        GeometryReader { proxy in
            let forcesCompact = proxy.size.width < MacSidebarLayout.compactWidthThreshold
            let compact = forcesCompact || isSidebarCollapsed
            let width = compact ? MacSidebarLayout.railWidth : MacSidebarLayout.expandedWidth
            let available = max(0, proxy.size.width - width)
            let activeRootWidth = rootWidth(for: tab, available: available)
            let detailWidth = max(0, available - activeRootWidth)

            HStack(spacing: Metrics.Spacing.zero) {
                sidebar(compact: compact, forcesCompact: forcesCompact, hasContext: available >= 1000)
                    .frame(width: width)
                    .background(Palette.bg)

                ZStack(alignment: .leading) {
                    // Each mounted tab keeps its own width so switching tabs or opening Settings never squeezes
                    // ThreadView (preventing re-wrapping and scroll resets).
                    ForEach(AppTab.allCases, id: \.self) { item in
                        let visible = item == tab && settingsIndex == nil
                        root(item)
                            .frame(width: rootWidth(for: item, available: available), alignment: .leading)
                            .opacity(visible ? 1 : 0)
                            .allowsHitTesting(visible)
                            .accessibilityHidden(!visible)
                    }

                    if settingsIndex == nil, detailWidth > 0 {
                        detailArea(available: available)
                            .frame(width: detailWidth)
                            .frame(maxHeight: .infinity)
                            .padding(.leading, activeRootWidth)
                    }

                    if let index = settingsIndex {
                        settingsStack(from: index)
                            .frame(width: available)
                            .frame(maxHeight: .infinity)
                            .background(Palette.bg)
                    }
                }
                .frame(width: available, alignment: .leading)
                .frame(maxHeight: .infinity)
                .clipped()
            }
            .motion(Motion.rise, value: compact)
            .background(Palette.bg)
            .background(WindowLimits())
        }
        .environment(\.readingWidth, Metrics.desktopReadingWidth)
        .task(id: phase == .active ? pairing : nil) { await refreshPendantStatus() }
    }

    @ViewBuilder private func detailArea(available: CGFloat) -> some View {
        if !path.isEmpty {
            if let index = door.visibleChatIndex,
                case .chatPage(let chat) = path[index].what
            {
                HStack(spacing: Metrics.Spacing.zero) {
                    stack(from: 0, through: index)
                    if path.count > index + 1 {
                        stack(from: index + 1).frame(width: contextWidth(available))
                    } else if available >= 1000, hiddenContext != path[index].id {
                        context(chat, id: path[index].id).frame(width: contextWidth(available))
                    }
                }
            } else {
                stack(from: 0)
            }
        } else if tab != .life {
            Text(tab == .search ? "Select a result to preview it" : "Choose a conversation")
                .foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func refreshPendantStatus() async {
        guard phase == .active else { return }
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func rootWidth(for item: AppTab, available: CGFloat) -> CGFloat {
        switch item {
        case .life:
            let nonSettingsPages = door.path(of: .life).prefix {
                if case .settings(nil) = $0.what { return false }
                return true
            }
            return nonSettingsPages.isEmpty ? available : available * 0.52
        case .search: return min(460, available * 0.44)
        case .messaging: return min(340, available * 0.30)
        }
    }

    private func contextWidth(_ width: CGFloat) -> CGFloat { min(360, width * 0.30) }
    private func isChat(_ page: Page) -> Bool { if case .chatPage = page.what { true } else { false } }

    // Keep native dismiss and back working. A pane can pop only its own suffix of the door's path.
    private func stack(from start: Int, through end: Int? = nil) -> some View {
        let pages = path
        let slice = Array(pages[start..<(end.map { $0 + 1 } ?? pages.count)])
        let selected = tab
        let binding = Binding(
            get: { slice },
            set: { shorter in
                guard shorter.count < slice.count, door.path(of: selected) == pages else { return }
                door.keepPages(start + shorter.count, in: selected)
            })
        return PageRouter(path: binding) {
            Color.clear.navigationDestination(for: Page.self) { page in detail(page) }
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .clipped()
    }

    private func settingsStack(from index: Int) -> some View {
        let pages = path
        let slice = Array(pages.dropFirst(index + 1))
        let selected = tab
        let binding = Binding(
            get: { slice },
            set: { shorter in
                guard shorter.count < slice.count, door.path(of: selected) == pages else { return }
                door.keepPages(index + 1 + shorter.count, in: selected)
            })
        return PageRouter(path: binding) {
            SettingsHome()
                .environment(\.isTopLayer, slice.isEmpty && door.modals.isEmpty)
                .navigationDestination(for: Page.self) { page in detail(page) }
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .clipped()
    }

    private func context(_ chat: ChatPagePresentation, id: UUID) -> some View {
        let route = messaging.chatHeaderDestination(for: chat.target, fallbackName: chat.name)
        return PageRouter(path: .constant([Page]())) {
            Group {
                if case .profile(let presentation) = route {
                    ProfileFullScreenView(presentation: presentation)
                } else {
                    ChatInfoSheet(target: chat.target)
                }
            }
            .toolbar { CloseItem { hiddenContext = id } }
        }
        .id(id)
    }

    private func settings() {
        if let index = settingsIndex {
            door.keepPages(index + 1, in: tab)
        } else {
            door.open(.settings(nil), zoom: .system)
        }
    }

    private func sidebar(compact: Bool, forcesCompact: Bool, hasContext: Bool) -> some View {
        VStack(spacing: Metrics.Spacing.xs) {
            if !forcesCompact {
                HStack(spacing: Metrics.Spacing.zero) {
                    collapseToggle(compact: compact)
                    if !compact { Spacer(minLength: 0) }
                }
                .padding(.horizontal, compact ? Metrics.Spacing.zero : Metrics.Spacing.xs)
                .padding(.bottom, Metrics.Spacing.s)
            }

            GlassEffectContainer(spacing: Metrics.Spacing.xs) {
                VStack(spacing: Metrics.Spacing.xs) {
                    tabRow(
                        .life, title: GlanceCopy.life, image: "tab.life", selectedImage: "tab.life",
                        compact: compact, accessibilityID: AID.lifeTab
                    )
                    .keyboardShortcut("1")
                    tabRow(
                        .messaging, title: GlanceCopy.messaging,
                        image: "tab.messaging.outline", selectedImage: "tab.messaging",
                        compact: compact, count: messaging.list.unreadChats ?? 0,
                        accessibilityID: AID.messagingTab
                    )
                    .keyboardShortcut("2")
                    tabRow(
                        .search, title: GlanceCopy.search,
                        image: "tab.search.outline", selectedImage: "tab.search",
                        compact: compact, accessibilityID: AID.searchTab
                    )
                    .keyboardShortcut("3")
                }
                .animation(reduceMotion ? Motion.standard : Motion.rise, value: selectedSidebarTab)
            }

            Spacer(minLength: 0)

            GlassEffectContainer(spacing: Metrics.Spacing.s) {
                VStack(spacing: Metrics.Spacing.s) {
                    if pendantStatus.isAvailable {
                        sidebarPendantButton(compact: compact)
                    }
                    sidebarSettingsButton(compact: compact)
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .padding(.top, Metrics.Spacing.xl)
        .padding(.bottom, Metrics.Spacing.l)
        .background {
            Group {
                Button("Search") {
                    door.selectSidebar(.search, focusSearch: true)
                }.keyboardShortcut("k")
                Button("Settings", action: settings).keyboardShortcut(",")
                Button("Back") {
                    guard let top = path.last else { return }
                    if hasContext, isChat(top), hiddenContext != top.id {
                        hiddenContext = top.id
                    } else {
                        door.keepPages(path.count - 1, in: tab)
                    }
                }.keyboardShortcut(.cancelAction).disabled(path.isEmpty)
            }
            .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    private func collapseToggle(compact: Bool) -> some View {
        let label = compact ? "Expand sidebar" : "Collapse sidebar"
        return Button {
            Motion.animate(Motion.rise) { isSidebarCollapsed.toggle() }
        } label: {
            Glyph(.sidebar, size: 18)
                .foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .keyboardShortcut("s", modifiers: [.command, .control])
        .help(label)
        .accessibilityLabel(label)
    }

    private func tabRow(
        _ item: AppTab, title: String, image: String, selectedImage: String,
        compact: Bool, count: Int = 0, accessibilityID: String
    ) -> some View {
        let isSelected = selectedSidebarTab == item
        return Button {
            door.selectSidebar(item)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                Image(isSelected ? selectedImage : image)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: Metrics.CompactTab.icon, height: Metrics.CompactTab.icon)
                    .foregroundStyle(isSelected ? Palette.fg : Palette.muted)
                    .overlay(alignment: .topTrailing) {
                        if compact, count > 0 {
                            CountBadge(count: count, color: Palette.unread)
                                .dynamicTypeSize(...DynamicTypeSize.large)
                                .offset(x: Metrics.countBadge / 2, y: -Metrics.Spacing.xs)
                                .appears(.scale.combined(with: .opacity))
                        }
                    }
                if !compact {
                    Text(title)
                        .font(isSelected ? .lineStrong : .line)
                        .foregroundStyle(isSelected ? Palette.fg : Palette.muted)
                    Spacer(minLength: 0)
                    if count > 0 {
                        CountBadge(count: count, color: Palette.unread)
                            .appears(.scale.combined(with: .opacity))
                    }
                }
            }
            .padding(.horizontal, compact ? Metrics.Spacing.zero : Metrics.Spacing.m)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
            .background {
                if isSelected {
                    if reduceMotion {
                        Capsule()
                            .fill(.clear)
                            .glassEffect(.control, in: .capsule)
                            .transition(Motion.fade)
                    } else {
                        Capsule()
                            .fill(.clear)
                            .glassEffect(.control, in: .capsule)
                            .matchedGeometryEffect(id: "mac.sidebar.tabPill", in: tabPill)
                    }
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .help(title)
        .accessibilityLabel(title)
        .accessibilityValue(count == 0 ? "" : "\(count) unread")
        .accessibilityIdentifier(accessibilityID)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    @ViewBuilder private func sidebarPendantButton(compact: Bool) -> some View {
        let glass: Glass = door.isPendantInFront ? .control.interactive() : .bar.interactive()
        let openPendant: () -> Void = {
            if !door.isPendantInFront { door.open(.pendant, zoom: .system) }
        }
        if compact {
            PendantButton(scope: MacSidebarLayout.scope, isRailButton: true, action: openPendant)
                .buttonStyle(.plain)
                .glassEffect(glass, in: .circle)
                .help(pendantStatus.accessibilityLabel)
                .accessibilityAddTraits(door.isPendantInFront ? .isSelected : [])
        } else {
            PendantButton(scope: MacSidebarLayout.scope, title: "Pendant", action: openPendant)
                .buttonStyle(.plain)
                .glassEffect(glass, in: .capsule)
                .help(pendantStatus.accessibilityLabel)
                .accessibilityAddTraits(door.isPendantInFront ? .isSelected : [])
        }
    }

    @ViewBuilder private func sidebarSettingsButton(compact: Bool) -> some View {
        let glass: Glass = settingsIndex != nil ? .control.interactive() : .bar.interactive()
        if compact {
            SettingsButton(scope: MacSidebarLayout.scope, isRailButton: true, action: settings)
                .buttonStyle(.plain)
                .glassEffect(glass, in: .circle)
                .keyboardShortcut("4")
                .help(GlanceCopy.settings)
                .accessibilityAddTraits(settingsIndex != nil ? .isSelected : [])
        } else {
            SettingsButton(scope: MacSidebarLayout.scope, title: GlanceCopy.settings, action: settings)
                .buttonStyle(.plain)
                .glassEffect(glass, in: .capsule)
                .keyboardShortcut("4")
                .help(GlanceCopy.settings)
                .accessibilityAddTraits(settingsIndex != nil ? .isSelected : [])
        }
    }
}

private struct WindowLimits: UIViewRepresentable {
    final class Probe: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            window?.windowScene?.sizeRestrictions?.minimumSize = CGSize(width: 900, height: 620)
        }
    }
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ uiView: Probe, context: Context) {}
}

extension View {
    @ViewBuilder func presentedPage(_ route: OutsideThread, close: @escaping () -> Void) -> some View {
        Group {
            switch route {
            case .computerUnlock, .computerScreen, .pendantPair, .pendantReplace, .camera:
                PhoneOnlyPage(message: "Open Life on your phone to do this.", close: close)
            default: self
            }
        }
        .background {
            Button("Close", action: close)
                .keyboardShortcut(.cancelAction)
                .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}
