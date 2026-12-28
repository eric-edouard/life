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
                ReportedPendantView()
            } else if case .settings(nil) = page.what {
                SettingsHome()
                    .toolbarBackground(.hidden, for: .navigationBar)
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

private enum MacSidebarLayout {
    static let scope = "mac.sidebar"
    static let compactWidthThreshold: CGFloat = 1120
    static let railWidth: CGFloat = 72
    static let expandedWidth: CGFloat = 238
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
    @State private var hiddenContext: UUID?
    @State private var pendant = DesktopPendant()
    @State private var isFullScreen = false
    @Environment(\.dynamicTypeSize) private var typeSize
    private var pendantStatus = PendantButtonValues()

    private var showsPendant: Bool {
        phase != .background && (pendantStatus.isAvailable || door.isPendantInFront)
    }

    private var tab: AppTab { door.selectedTab }
    private var path: [Page] { door.path(of: tab) }
    private var settingsIndex: Int? { door.settingsHomeIndex }
    private var selectedSidebarTab: AppTab? { door.coverIndex == nil ? tab : nil }

    var body: some View {
        GeometryReader { proxy in
            let forcesCompact = proxy.size.width < MacSidebarLayout.compactWidthThreshold || typeSize > .xLarge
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
                        let visible = item == tab && door.coverIndex == nil
                        root(item)
                            .overlay(alignment: .top) {
                                if item == .life {
                                    TopScrollBlurOverlay(screen: .chatList, minBarFoot: 28)
                                }
                            }
                            .frame(width: rootWidth(for: item, available: available))
                            .opacity(visible ? 1 : 0)
                            .allowsHitTesting(visible)
                            .accessibilityHidden(!visible)
                    }

                    if door.coverIndex == nil, detailWidth > 0 {
                        detailArea(available: available)
                            .frame(width: detailWidth)
                            .frame(maxHeight: .infinity)
                            .padding(.leading, activeRootWidth)
                    }

                    if let index = door.coverIndex {
                        coverStack(from: index)
                            .frame(width: available)
                            .frame(maxHeight: .infinity)
                            .background(Palette.bg)
                    }
                }
                .frame(width: available, alignment: .leading)
                .frame(maxHeight: .infinity)
                .clipped()
            }
            .motion(Motion.rise, value: !door.path(of: .search).isEmpty)
            .motion(Motion.rise, value: compact)
            .background(Palette.bg)
            .background(WindowLimits { isFullScreen = $0 })
            .preference(key: ToastLeadingInsetKey.self, value: width)
        }
        .ignoresSafeArea(.container, edges: .top)
        .environment(pendant)
        .environment(\.macHeaderTopInset, Metrics.Spacing.s)
        .task(id: showsPendant ? pairing : nil) {
            await pendant.follow(pairing, visible: showsPendant)
        }
        .environment(\.readingWidth, Metrics.desktopReadingWidth)
        .task(id: phase != .background ? pairing : nil) { await refreshPendantStatus() }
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
        } else if tab == .messaging {
            Text("Choose a conversation")
                .foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func refreshPendantStatus() async {
        guard phase != .background else { return }
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func rootWidth(for item: AppTab, available: CGFloat) -> CGFloat {
        switch item {
        case .life:
            return door.path(of: .life).first.map { $0.what.coversRoot ? available : available * 0.52 } ?? available
        case .search:
            return door.path(of: .search).first.map { $0.what.coversRoot ? available : min(460, available * 0.44) }
                ?? available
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

    @ViewBuilder private func coverStack(from index: Int) -> some View {
        stack(from: index)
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
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg)
            .toolbarBackground(.hidden, for: .navigationBar)
            .safeAreaPadding(.top, Metrics.Spacing.s)
            .toolbar { CloseItem { hiddenContext = id } }
        }
        .id(id)
    }

    private func settings() {
        if let index = settingsIndex {
            door.keepPages(index + 1, in: tab)
        } else {
            if let index = door.coverIndex { door.keepPages(index, in: tab) }
            door.open(.settings(nil), zoom: .system)
        }
    }

    private func sidebar(compact: Bool, forcesCompact: Bool, hasContext: Bool) -> some View {
        let showsLights = !isFullScreen
        let topPad: CGFloat =
            if forcesCompact {
                showsLights ? 44 : Metrics.Spacing.m
            } else if compact {
                showsLights ? 40 : Metrics.Spacing.s
            } else {
                4
            }
        let toggleLeading: CGFloat = compact ? 0 : (showsLights ? 68 : Metrics.Spacing.xs)
        return VStack(spacing: Metrics.Spacing.zero) {
            if !forcesCompact {
                HStack(spacing: Metrics.Spacing.zero) {
                    collapseToggle(compact: compact)
                    if !compact { Spacer(minLength: 0) }
                }
                .padding(.leading, toggleLeading)
                .padding(.bottom, Metrics.Spacing.m)
            }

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
            .background(alignment: .top) {
                if !reduceMotion, let selectedSidebarTab {
                    // Catalyst composites a glass container above its contents. Keep the labels outside it.
                    GlassEffectContainer {
                        SidebarTabPill(tab: selectedSidebarTab)
                    }
                }
            }
            .animation(reduceMotion ? Motion.standard : Motion.rise, value: selectedSidebarTab)

            Spacer(minLength: 0)

            VStack(spacing: Metrics.Spacing.s) {
                if pendantStatus.isAvailable {
                    PendantButton(
                        scope: MacSidebarLayout.scope, title: compact ? nil : "Pendant", isRailButton: compact
                    ) {
                        if !door.isPendantInFront { door.open(.pendant, zoom: .system) }
                    }
                    .buttonStyle(SidebarControl(compact: compact, selected: door.isPendantInFront))
                    .help(pendant.status.accessibilityLabel)
                    .accessibilityAddTraits(door.isPendantInFront ? .isSelected : [])
                }
                let inSettings = settingsIndex != nil && !door.isPendantInFront
                SettingsButton(
                    scope: MacSidebarLayout.scope, title: compact ? nil : GlanceCopy.settings,
                    isRailButton: compact, action: settings
                )
                .buttonStyle(SidebarControl(compact: compact, selected: inSettings))
                .keyboardShortcut("4")
                .help(GlanceCopy.settings)
                .accessibilityAddTraits(inSettings ? .isSelected : [])
            }
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .padding(.top, topPad)
        .padding(.bottom, Metrics.Spacing.s)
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
                                .fixedSize()
                                .dynamicTypeSize(...DynamicTypeSize.large)
                                .offset(x: Metrics.Spacing.l, y: -10)
                                .appears(.scale.combined(with: .opacity))
                        }
                    }
                if !compact {
                    Text(title)
                        .fixedSize(horizontal: true, vertical: false)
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
                if reduceMotion && isSelected {
                    Capsule().fill(Palette.fg.opacity(Metrics.CompactTab.pillFill)).transition(Motion.fade)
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

    /// One lens behind all three labels. Its presentation position also tells us when it has come to rest.
    private struct SidebarTabPill: View, Animatable {
        private let destination: CGFloat
        var animatableData: CGFloat

        init(tab: AppTab) {
            destination =
                switch tab {
                case .life: 0
                case .messaging: 1
                case .search: 2
                }
            animatableData = destination
        }

        var body: some View {
            let moving = animatableData != destination
            Capsule()
                .fill(Palette.fg.opacity(moving ? Metrics.CompactTab.lensFill : Metrics.CompactTab.pillFill))
                .frame(height: Metrics.tapTarget)
                .glassEffect(moving ? .clear : .identity, in: .capsule)
                .offset(y: animatableData * (Metrics.tapTarget + Metrics.Spacing.xs))
                .transaction { $0.animation = nil }
                .allowsHitTesting(false)
        }
    }

    private struct SidebarControl: ButtonStyle {
        let compact: Bool
        let selected: Bool

        func makeBody(configuration: Configuration) -> some View {
            if compact {
                configuration.label
                    .background(selected ? Palette.fg.opacity(Metrics.CompactTab.pillFill) : Color.clear, in: .circle)
                    .glassEffect(.bar.interactive(), in: .circle)
                    .contentShape(.circle)
            } else {
                configuration.label
                    .font(selected ? .lineStrong : .line)
                    .background(selected ? Palette.fg.opacity(Metrics.CompactTab.pillFill) : Color.clear, in: .capsule)
                    .contentShape(.capsule)
            }
        }
    }
}

private struct WindowLimits: UIViewRepresentable {
    let onFullScreen: (Bool) -> Void

    final class Probe: UIView {
        var onFullScreen: (Bool) -> Void
        private var lastFullScreen: Bool?

        init(onFullScreen: @escaping (Bool) -> Void) {
            self.onFullScreen = onFullScreen
            super.init(frame: .zero)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            configure()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            reportFullScreen()
        }

        private func configure() {
            guard let scene = window?.windowScene else { return }
            window?.tintColor = UIColor(Palette.fg)
            scene.titlebar?.titleVisibility = .hidden
            scene.titlebar?.toolbar = nil
            scene.sizeRestrictions?.minimumSize = CGSize(width: 900, height: 620)
            reportFullScreen()
        }

        private func reportFullScreen() {
            let full = window?.windowScene?.isFullScreen ?? false
            guard full != lastFullScreen else { return }
            lastFullScreen = full
            let callback = onFullScreen
            Task { @MainActor in callback(full) }
        }
    }

    func makeUIView(context: Context) -> Probe { Probe(onFullScreen: onFullScreen) }
    func updateUIView(_ uiView: Probe, context: Context) { uiView.onFullScreen = onFullScreen }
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

extension View {
    func searchPageBackground() -> some View { background(Palette.bg.ignoresSafeArea()) }
}
