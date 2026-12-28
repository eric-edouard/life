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
            read: { target in
                guard let api = life.api as? MCPLifeAPI else { return nil }
                return try? await api.readLiveFlow(for: target)
            },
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
                DesktopPendant(compact: false).padding()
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

private struct MacShell<Root: View, Detail: View>: View {
    typealias Page = OutsideThreadDoor.Shown
    let pairing: PairedLife?
    let refresh: () async -> Void
    let read: (PairingTarget) async -> LiveFlow?
    let root: (AppTab) -> Root
    let detail: (Page) -> Detail
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(MessagingStore.self) private var messaging
    @Environment(\.scenePhase) private var phase
    @State private var hiddenContext: UUID?

    private var tab: AppTab { door.selectedTab }
    private var path: [Page] { door.path(of: tab) }
    private var settingsIndex: Int? { door.settingsHomeIndex }

    var body: some View {
        GeometryReader { proxy in
            let compact = proxy.size.width < 1120
            let width: CGFloat = compact ? 72 : 186
            let available = max(0, proxy.size.width - width)
            HStack(spacing: 0) {
                sidebar(compact: compact, hasContext: available >= 1000).frame(width: width).background(Palette.paper)
                ZStack {
                    ForEach(AppTab.allCases, id: \.self) { item in
                        let visible = item == tab && settingsIndex == nil
                        root(item)
                            .opacity(visible ? 1 : 0)
                            .allowsHitTesting(visible)
                            .accessibilityHidden(!visible)
                    }
                }
                .frame(width: settingsIndex == nil ? rootWidth(available) : 0)
                .clipped()
                if let index = settingsIndex {
                    PageRouter(path: .constant([Page]())) { DesktopSettings(pairing: pairing, read: read) }
                        .frame(width: path.count == index + 1 ? available : available * 0.46)
                    if path.count > index + 1 { stack(from: index + 1) }
                } else {
                    if !path.isEmpty {
                        if let index = door.visibleChatIndex,
                            case .chatPage(let chat) = path[index].what
                        {
                            stack(from: 0, through: index)
                            if path.count > index + 1 {
                                stack(from: index + 1).frame(width: contextWidth(available))
                            } else if available >= 1000, hiddenContext != path[index].id {
                                context(chat, id: path[index].id).frame(width: contextWidth(available))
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
            }
            .background(Palette.bg)
            .background(WindowLimits())
        }
        .environment(\.readingWidth, Metrics.desktopReadingWidth)
        .task(id: phase == .active ? pairing : nil) { await refreshPendantStatus() }
    }

    private func refreshPendantStatus() async {
        guard phase == .active else { return }
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func rootWidth(_ width: CGFloat) -> CGFloat {
        switch tab {
        case .life: path.isEmpty ? width : width * 0.52
        case .search: min(460, width * 0.44)
        case .messaging: min(340, width * 0.30)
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

    private func context(_ chat: ChatPagePresentation, id: UUID) -> some View {
        let read = messaging.page(chat.target).read.value?.chat
        return PageRouter(path: .constant([Page]())) {
            Group {
                if let ref = read?.personNotify?.person ?? chat.target.person {
                    ProfileFullScreenView(
                        presentation: ProfilePresentation(ref: ref, name: read?.name ?? chat.name, chat: chat.target))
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

    private func sidebar(compact: Bool, hasContext: Bool) -> some View {
        VStack(spacing: Metrics.Spacing.xs) {
            row("Life", .life, compact, selected: tab == .life && settingsIndex == nil) { door.selectSidebar(.life) }
                .keyboardShortcut("1")
            row(
                "Messaging", .bubble, compact, selected: tab == .messaging && settingsIndex == nil,
                count: messaging.list.unreadChats ?? 0
            ) { door.selectSidebar(.messaging) }
            .keyboardShortcut("2")
            row("Search", .search, compact, selected: tab == .search && settingsIndex == nil) {
                door.selectSidebar(.search)
            }
            .keyboardShortcut("3")
            Spacer()
            DesktopPendant(compact: compact)
            row("Settings", .settings, compact, selected: settingsIndex != nil, action: settings)
                .keyboardShortcut("4")
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .padding(.vertical, Metrics.Spacing.l)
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

    private func row(
        _ title: String, _ mark: Glyph.Mark, _ compact: Bool, selected: Bool,
        count: Int = 0, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack {
                Glyph(mark, size: 20)
                if !compact { Text(title); Spacer(minLength: 0) }
                if count > 0 {
                    Text(count.formatted()).font(.caption2).padding(4).background(Palette.tint, in: .capsule)
                }
            }
            .padding(.horizontal, compact ? 0 : Metrics.Spacing.s)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
            .background(selected ? Palette.tint : .clear, in: .rect(cornerRadius: 12))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .help(title)
        .accessibilityLabel(title)
        .accessibilityValue(count == 0 ? "" : "\(count) unread")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct DesktopPendant: View {
    let compact: Bool
    @Environment(ReadStore<IntegrationList>.self) private var integrations

    var body: some View {
        let state = integrations.value?.all.first { $0.id == "pendant" }?.state
        let status: String =
            switch state {
            case .working: "Working"
            case .broken: "Needs attention"
            case .connecting: "Connecting"
            case .waitingOnUser: "Waiting for setup"
            case .off: "Off"
            default: "Unknown"
            }
        HStack {
            Glyph(.pendant, size: 18)
            if !compact { Text("Pendant"); Spacer() }
            Circle().fill(state == .working ? Palette.ok : state == .broken ? Palette.flag : Palette.muted)
                .frame(width: Metrics.dot, height: Metrics.dot)
        }
        .foregroundStyle(Palette.muted)
        .padding(Metrics.Spacing.s)
        .help(status)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Pendant, \(status)")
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
                VStack {
                    Text("Open Life on your phone to do this.")
                    Button("Close", action: close)
                }.padding()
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
