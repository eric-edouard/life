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
    static func shellLayout(width _: UserInterfaceSizeClass?, rail _: HorizontalEdge?) -> PhoneLayout { .desktop }

    func authenticated<Phone: View>(@ViewBuilder phone: () -> Phone) -> some View {
        MacShell(
            pairing: life.pairedLife, refresh: life.refreshIntegrations,
            root: { tab(for: $0) },
            detail: { page in
                lifeEnvironment(DesktopPage(page: page, life: life, bottomBar: { bottomBar(under: $0) }))
            })
    }

    func lifeRoot<Content: View, Phone: View>(content: () -> Content, phone _: () -> Phone) -> some View {
        content()
            .safeAreaPadding(.top, MainSessionPillHost.desktopTop + MainSessionPill.height)
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
    }
}

extension Binding where Value == [OutsideThreadDoor.Shown] {
    var rootStack: Self { .constant([]) }
}

private struct DesktopPage<BottomBar: View>: View {
    let page: OutsideThreadDoor.Shown
    let life: LifeStore
    let bottomBar: (OutsideThreadDoor.Shown) -> BottomBar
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
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            if page.tab == .life, door.isLifeRootCovered, page.what.isFieldPage {
                bottomBar(page)
            }
        }
        .environment(\.pageID, page.id)
        .environment(\.isTopLayer, door.isTopLayer(page.id, in: page.tab))
        .toastsUnderHeader()
    }
}

private enum MacSidebarLayout {
    static let scope = "mac.sidebar"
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
    @AppStorage("mac.sidebar.width") private var savedSidebarWidth = MacColumnLayout.sidebarDefault
    @AppStorage("mac.messaging.listWidth") private var savedMessagingListWidth = MacColumnLayout.listDefault
    @AppStorage("mac.search.listWidth") private var savedSearchListWidth = MacColumnLayout.listDefault
    @State private var draggingSidebarWidth: Double?
    @State private var sidebarDragStartedCollapsed = false
    @State private var collapseState = MacColumnLayout.CollapseState()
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
    private var activeChatHasPushedPage: Bool {
        guard door.coverIndex == nil, let index = door.visibleChatIndex,
            case .chatPage = path[index].what
        else { return false }
        return path.count > index + 1
    }

    private var activeChatWantsContext: Bool {
        guard door.coverIndex == nil, let index = door.visibleChatIndex,
            case .chatPage = path[index].what
        else { return false }
        return path.count > index + 1 || hiddenContext != path[index].id
    }

    private func contentMode(for item: AppTab, isCover: Bool) -> MacColumnLayout.ContentMode {
        if isCover { return .single }
        switch item {
        case .life:
            guard let first = door.path(of: .life).first else { return .single }
            return first.what.coversRoot ? .single : .lifeSplit
        case .search:
            guard let first = door.path(of: .search).first, !first.what.coversRoot else { return .single }
            return .listAndDetail(chosenListWidth: savedSearchListWidth, wantsContext: false)
        case .messaging:
            return .listAndDetail(chosenListWidth: savedMessagingListWidth, wantsContext: activeChatWantsContext)
        }
    }

    var body: some View {
        GeometryReader { proxy in
            let windowWidth = Double(proxy.size.width)
            let forcesCompactForTypeSize = typeSize > .xLarge
            let activeMode = contentMode(for: tab, isCover: door.coverIndex != nil)
            let layout = MacColumnLayout.resolve(
                windowWidth: windowWidth,
                chosenSidebarWidth: draggingSidebarWidth ?? savedSidebarWidth,
                userCollapsedSidebar: isSidebarCollapsed,
                forcesCompactForTypeSize: forcesCompactForTypeSize,
                mode: activeMode,
                previous: collapseState)
            let isListMode: Bool = if case .listAndDetail = activeMode { true } else { false }
            let detailLeading = layout.lifePageCoversThread ? 0 : layout.rootWidth
            let chatCovered = activeChatHasPushedPage && !layout.showsContext

            ZStack(alignment: .leading) {
                HStack(spacing: Metrics.Spacing.zero) {
                    sidebar(
                        compact: layout.isSidebarCompact,
                        forcesCompact: !layout.canExpandSidebar,
                        hasContext: layout.showsContext
                    )
                    .frame(width: layout.sidebarWidth)
                    .background(Palette.bg)

                    ZStack(alignment: .leading) {
                        // Each mounted tab keeps its own width so switching tabs or opening Settings never squeezes
                        // ThreadView (preventing re-wrapping and scroll resets).
                        ForEach(AppTab.allCases, id: \.self) { item in
                            let visible =
                                item == tab && door.coverIndex == nil
                                && !(item == .life && layout.lifePageCoversThread)
                            let itemRootWidth =
                                item == tab && door.coverIndex == nil
                                ? layout.rootWidth
                                : MacColumnLayout.rootWidth(
                                    for: contentMode(for: item, isCover: false),
                                    availableWidth: layout.availableWidth)
                            root(item)
                                .ignoresSafeArea(.container, edges: item == .life ? .top : [])
                                .frame(width: itemRootWidth)
                                .opacity(visible ? 1 : 0)
                                .allowsHitTesting(visible)
                                .accessibilityHidden(!visible)
                        }

                        if door.coverIndex == nil, layout.detailWidth > 0 {
                            detailArea(layout: layout, besideList: isListMode)
                                .frame(width: layout.detailWidth)
                                .frame(maxHeight: .infinity)
                                .background(layout.lifePageCoversThread ? Palette.bg : .clear)
                                .padding(.leading, detailLeading)
                        }

                        if let index = door.coverIndex {
                            stack(from: index)
                                .frame(width: layout.availableWidth)
                                .frame(maxHeight: .infinity)
                                .background(Palette.bg)
                        }

                        if isListMode {
                            listResizeEdge(
                                label: tab == .messaging ? "Resize conversations list" : "Resize search results",
                                currentWidth: layout.rootWidth,
                                maxFit: layout.listMaxFit,
                                savedWidth: tab == .messaging ? $savedMessagingListWidth : $savedSearchListWidth
                            )
                            .id(tab)
                        }
                    }
                    .frame(width: layout.availableWidth, alignment: .leading)
                    .frame(maxHeight: .infinity)
                    .coordinateSpace(name: "macContent")
                    .clipped()
                }

                if layout.canExpandSidebar {
                    sidebarResizeEdge(layout: layout)
                }
            }
            .coordinateSpace(name: "macShell")
            .onChange(of: layout.collapseState) { _, newState in
                collapseState = newState
            }
            .onChange(of: layout.lifePageCoversThread, initial: true) { _, covered in
                door.isLifeRootCovered = covered
                if covered {
                    UIApplication.shared.sendAction(
                        #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
            }
            .onChange(of: chatCovered, initial: true) { _, covered in
                door.isChatCovered = covered
                if covered {
                    UIApplication.shared.sendAction(
                        #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
            }
            .onDisappear {
                door.isLifeRootCovered = false
                door.isChatCovered = false
            }
            .motion(Motion.rise, value: isListMode && tab == .search)
            .motion(Motion.rise, value: layout.isSidebarCompact)
            .motion(Motion.rise, value: layout.showsContext)
            .motion(Motion.rise, value: layout.lifePageCoversThread)
            .background(Palette.bg)
            .background(
                WindowLimits(
                    dividerXs: MacTitlebarDoubleClick.dividerPositions(
                        canExpandSidebar: layout.canExpandSidebar,
                        sidebarWidth: layout.sidebarWidth,
                        isListMode: isListMode,
                        rootWidth: layout.rootWidth),
                    onFullScreen: { isFullScreen = $0 }
                )
            )
            .preference(key: ToastLeadingInsetKey.self, value: layout.sidebarWidth)
        }
        .ignoresSafeArea(.container, edges: .top)
        .environment(pendant)
        .task(id: showsPendant ? pairing : nil) {
            await pendant.follow(pairing, visible: showsPendant)
        }
        .environment(\.readingWidth, Metrics.desktopReadingWidth)
        .task(id: phase != .background ? pairing : nil) { await refreshPendantStatus() }
    }

    private func sidebarResizeEdge(layout: MacColumnLayout.Result) -> some View {
        let value = layout.isSidebarCompact ? UICopy.collapsed : "\(Int(layout.sidebarWidth.rounded())) points"
        return ColumnResizeEdge(
            label: "Resize sidebar",
            accessibilityValue: value,
            currentWidth: layout.sidebarWidth,
            coordinateSpace: "macShell",
            onDragStart: {
                sidebarDragStartedCollapsed = layout.isSidebarCompact
            },
            onDragChanged: { raw in
                let next = MacColumnLayout.sidebarDrag(
                    rawWidth: raw,
                    startedCollapsed: sidebarDragStartedCollapsed,
                    isEnded: false,
                    maxFitWidth: layout.sidebarMaxFit)
                if let next {
                    sidebarDragStartedCollapsed = false
                    if isSidebarCollapsed || collapseState.sidebarAutoCollapsed {
                        Motion.animate(Motion.rise) {
                            isSidebarCollapsed = false
                            collapseState.sidebarAutoCollapsed = false
                        }
                    }
                    draggingSidebarWidth = next
                } else {
                    draggingSidebarWidth = nil
                }
            },
            onDragEnded: { raw in
                let next = MacColumnLayout.sidebarDrag(
                    rawWidth: raw,
                    startedCollapsed: sidebarDragStartedCollapsed,
                    isEnded: true,
                    maxFitWidth: layout.sidebarMaxFit)
                if let next {
                    savedSidebarWidth = next
                    draggingSidebarWidth = nil
                    if isSidebarCollapsed || collapseState.sidebarAutoCollapsed {
                        Motion.animate(Motion.rise) {
                            isSidebarCollapsed = false
                            collapseState.sidebarAutoCollapsed = false
                        }
                    }
                } else {
                    draggingSidebarWidth = nil
                    if !sidebarDragStartedCollapsed {
                        Motion.animate(Motion.rise) { isSidebarCollapsed = true }
                    }
                }
            },
            onDragCancelled: {
                if let live = draggingSidebarWidth {
                    savedSidebarWidth = live
                    draggingSidebarWidth = nil
                }
            },
            onReset: {
                Motion.animate(Motion.rise) {
                    savedSidebarWidth = MacColumnLayout.sidebarDefault
                    draggingSidebarWidth = nil
                    isSidebarCollapsed = false
                    collapseState.sidebarAutoCollapsed = false
                }
            },
            onAdjust: { delta in
                Motion.animate(Motion.rise) {
                    if layout.isSidebarCompact {
                        if delta > 0 {
                            isSidebarCollapsed = false
                            collapseState.sidebarAutoCollapsed = false
                            savedSidebarWidth = MacColumnLayout.sidebarMin
                        }
                    } else {
                        let next = layout.sidebarWidth + delta
                        if next < MacColumnLayout.sidebarMin {
                            isSidebarCollapsed = true
                        } else {
                            savedSidebarWidth = min(layout.sidebarMaxFit, MacColumnLayout.clampSidebar(next))
                        }
                    }
                }
            }
        )
        .padding(.leading, max(0, layout.sidebarWidth - ColumnResizeEdge.hitWidth / 2))
    }

    private func listResizeEdge(
        label: String,
        currentWidth: Double,
        maxFit: Double,
        savedWidth: Binding<Double>
    ) -> some View {
        ColumnResizeEdge(
            label: label,
            accessibilityValue: "\(Int(currentWidth.rounded())) points",
            currentWidth: currentWidth,
            coordinateSpace: "macContent",
            onDragStart: {},
            onDragChanged: { raw in
                savedWidth.wrappedValue = min(maxFit, MacColumnLayout.clampList(raw))
            },
            onDragEnded: { raw in
                savedWidth.wrappedValue = min(maxFit, MacColumnLayout.clampList(raw))
            },
            onDragCancelled: {},
            onReset: {
                Motion.animate(Motion.rise) {
                    savedWidth.wrappedValue = MacColumnLayout.listDefault
                }
            },
            onAdjust: { delta in
                Motion.animate(Motion.rise) {
                    savedWidth.wrappedValue = min(maxFit, MacColumnLayout.clampList(currentWidth + delta))
                }
            }
        )
        .padding(.leading, max(0, currentWidth - ColumnResizeEdge.hitWidth / 2))
    }

    @ViewBuilder private func detailArea(layout: MacColumnLayout.Result, besideList: Bool) -> some View {
        let listGap = besideList ? MacColumnLayout.listGap : 0
        if !path.isEmpty {
            if let index = door.visibleChatIndex,
                case .chatPage(let chat) = path[index].what
            {
                let hasPushed = path.count > index + 1
                let showsPushedBeside = hasPushed && layout.showsContext
                let coversChat = hasPushed && !layout.showsContext
                let showsAutoContext = !hasPushed && layout.showsContext && hiddenContext != path[index].id
                let trailingPanelWidth: CGFloat = (showsPushedBeside || showsAutoContext) ? layout.contextWidth : 0

                ZStack(alignment: .trailing) {
                    stack(from: 0, through: index)
                        .padding(.leading, listGap)
                        .padding(.trailing, trailingPanelWidth)
                        .allowsHitTesting(!coversChat)
                        .accessibilityHidden(coversChat)

                    if hasPushed {
                        stack(from: index + 1)
                            .padding(.leading, coversChat ? listGap : 0)
                            .frame(maxWidth: coversChat ? .infinity : layout.contextWidth, maxHeight: .infinity)
                            .background(coversChat ? Palette.bg : .clear)
                    } else if showsAutoContext {
                        context(chat, id: path[index].id)
                            .frame(width: layout.contextWidth)
                    }
                }
            } else {
                stack(from: 0)
                    .padding(.leading, listGap)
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
                showsLights ? 28 : Metrics.Spacing.s
            }
        let toggleLeading: CGFloat = compact ? 0 : Metrics.Spacing.xs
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
            Motion.animate(Motion.rise) {
                if compact {
                    isSidebarCollapsed = false
                    collapseState.sidebarAutoCollapsed = false
                } else {
                    isSidebarCollapsed = true
                }
            }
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
                        .frame(maxWidth: .infinity, alignment: .leading)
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
    let dividerXs: [Double]
    let onFullScreen: (Bool) -> Void

    final class Probe: UIView, UIGestureRecognizerDelegate {
        private static let interactiveTraits: UIAccessibilityTraits = [
            .button, .link, .searchField, .adjustable, .keyboardKey,
        ]

        var dividerXs: [Double]
        var onFullScreen: (Bool) -> Void
        private var lastFullScreen: Bool?
        private weak var attachedWindow: UIWindow?
        private lazy var titlebarDoubleTap: UITapGestureRecognizer = {
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleTitlebarDoubleTap(_:)))
            tap.numberOfTapsRequired = 2
            tap.cancelsTouchesInView = false
            tap.delaysTouchesBegan = false
            tap.delaysTouchesEnded = false
            tap.delegate = self
            return tap
        }()

        init(dividerXs: [Double], onFullScreen: @escaping (Bool) -> Void) {
            self.dividerXs = dividerXs
            self.onFullScreen = onFullScreen
            super.init(frame: .zero)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            attachDoubleTapIfNeeded()
            configure()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            reportFullScreen()
        }

        private func attachDoubleTapIfNeeded() {
            guard attachedWindow !== window else { return }
            attachedWindow?.removeGestureRecognizer(titlebarDoubleTap)
            attachedWindow = window
            window?.addGestureRecognizer(titlebarDoubleTap)
        }

        private func configure() {
            guard let scene = window?.windowScene else { return }
            window?.tintColor = UIColor(Palette.fg)
            scene.titlebar?.titleVisibility = .hidden
            scene.titlebar?.toolbar = nil
            scene.sizeRestrictions?.minimumSize = CGSize(
                width: MacColumnLayout.windowMinWidth, height: MacColumnLayout.windowMinHeight)
            reportFullScreen()
        }

        private func reportFullScreen() {
            let full = window?.windowScene?.isFullScreen ?? false
            guard full != lastFullScreen else { return }
            lastFullScreen = full
            let callback = onFullScreen
            Task { @MainActor in callback(full) }
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let window = attachedWindow,
                let scene = window.windowScene
            else { return false }
            let point = touch.location(in: window)
            guard
                MacTitlebarDoubleClick.shouldHandle(
                    x: point.x,
                    y: point.y,
                    topSafeArea: window.safeAreaInsets.top,
                    isFullScreen: scene.isFullScreen,
                    dividerXs: dividerXs)
            else { return false }
            return !Self.isInteractive(touch.view, at: point, in: window)
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            if let otherTap = otherGestureRecognizer as? UITapGestureRecognizer,
                otherTap.numberOfTapsRequired >= 2
            {
                return false
            }
            return true
        }

        @objc private func handleTitlebarDoubleTap(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended,
                let window = attachedWindow,
                window.isKeyWindow,
                let scene = window.windowScene,
                !scene.isFullScreen
            else { return }
            let point = recognizer.location(in: window)
            guard
                MacTitlebarDoubleClick.shouldHandle(
                    x: point.x,
                    y: point.y,
                    topSafeArea: window.safeAreaInsets.top,
                    isFullScreen: scene.isFullScreen,
                    dividerXs: dividerXs)
            else { return }
            guard !Self.isInteractive(window.hitTest(point, with: nil), at: point, in: window) else { return }
            let action = MacTitlebarDoubleClick.action(
                for: UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick"))
            Self.perform(action)
        }

        private static func isInteractive(_ view: UIView?, at point: CGPoint, in window: UIWindow) -> Bool {
            let screenPoint = UIAccessibility.convertToScreenCoordinates(CGRect(origin: point, size: .zero), in: window)
                .origin
            var current = view
            while let candidate = current, candidate !== window {
                if candidate is UIControl || candidate is UITextInput || candidate is UISearchBar {
                    return true
                }
                if candidate.isAccessibilityElement,
                    !candidate.accessibilityTraits.isDisjoint(with: interactiveTraits)
                {
                    return true
                }
                if hasInteractiveAccessibilityElement(in: candidate.accessibilityElements, at: screenPoint, depth: 0) {
                    return true
                }
                current = candidate.superview
            }
            return false
        }

        private static func hasInteractiveAccessibilityElement(
            in elements: [Any]?, at screenPoint: CGPoint, depth: Int
        ) -> Bool {
            guard let elements, depth < 6 else { return false }
            for item in elements {
                guard let object = item as? NSObject else { continue }
                if object.isAccessibilityElement {
                    if !object.accessibilityTraits.isDisjoint(with: interactiveTraits),
                        object.accessibilityFrame.contains(screenPoint)
                    {
                        return true
                    }
                } else if let children = object.accessibilityElements,
                    hasInteractiveAccessibilityElement(in: children, at: screenPoint, depth: depth + 1)
                {
                    return true
                }
            }
            return false
        }

        /// Dispatches public AppKit window zoom/miniaturize on the active Mac Catalyst window without private APIs.
        private static func perform(_ action: MacTitlebarDoubleClick.Action) {
            let selectorName: String
            switch action {
            case .zoom: selectorName = "performZoom:"
            case .minimize: selectorName = "performMiniaturize:"
            case .none: return
            }
            guard let appClass = NSClassFromString("NSApplication") as? NSObject.Type else { return }
            let sharedSelector = NSSelectorFromString("sharedApplication")
            guard appClass.responds(to: sharedSelector),
                let app = appClass.perform(sharedSelector)?.takeUnretainedValue() as? NSObject
            else { return }
            let keyWindowSelector = NSSelectorFromString("keyWindow")
            guard app.responds(to: keyWindowSelector),
                let nsWindow = app.perform(keyWindowSelector)?.takeUnretainedValue() as? NSObject
            else { return }
            let actionSelector = NSSelectorFromString(selectorName)
            guard nsWindow.responds(to: actionSelector) else { return }
            nsWindow.perform(actionSelector, with: nil)
        }
    }

    func makeUIView(context: Context) -> Probe { Probe(dividerXs: dividerXs, onFullScreen: onFullScreen) }
    func updateUIView(_ uiView: Probe, context: Context) {
        uiView.dividerXs = dividerXs
        uiView.onFullScreen = onFullScreen
    }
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
