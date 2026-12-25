import LifeAppCore
import LifeSettingsCore
import LifeSettingsUI
import LifeWire
import SwiftUI

/// Universal Life settings on macOS: borderless two-column layout driven by `SettingsView` and `LifeSettingsUI`.
struct MacSettingsView: View {
    let store: SettingsStore

    private enum Selection: Hashable {
        case section(String)
        case changed
        case developer
    }

    private static let sidebarWidth: CGFloat = 230
    static let theme = SettingsTheme(
        bg: Brand.bg,
        fg: Brand.fg,
        tile: Brand.tile,
        muted: Brand.muted,
        flag: Brand.flag,
        ok: Brand.ok,
        tint: Brand.tint,
        on: Brand.ok
    )

    @State private var selection: Selection?
    @State private var searchText = ""
    @State private var detailSettingKey: String?
    @State private var detailFallback: Setting?

    var body: some View {
        Group {
            if let view = store.view {
                content(view)
            } else if store.isLoading {
                loadingState
            } else if let error = store.loadError {
                errorState(error)
            } else {
                loadingState
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .environment(\.settingsTheme, Self.theme)
        .task {
            if store.view == nil && !store.isLoading {
                await store.load()
            }
        }
        .onChange(of: searchText) {
            detailSettingKey = nil
            detailFallback = nil
        }
    }

    private var loadingState: some View {
        VStack {
            Spinner()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func errorState(_ message: String) -> some View {
        VStack(spacing: Brand.Spacing.m) {
            Text(message)
                .font(Brand.sans(Brand.TextSize.body))
                .foregroundStyle(Brand.muted)
                .multilineTextAlignment(.center)
            Button {
                UiFailureReporter.shared.record("settings", action: "retry") { _ = await Helper.run($0) }
                Task { await store.load() }
            } label: {
                Text("Try again")
                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                    .padding(.horizontal, Brand.Spacing.l)
                    .frame(height: Brand.Size.controlHeight)
                    .floatingGlass(in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            UiFailureReporter.shared.record("settings", action: "shown") { _ = await Helper.run($0) }
        }
    }

    private func content(_ view: SettingsView) -> some View {
        let sections = SettingsFilter.sections(in: view, scope: .universal)
        let changed = SettingsFilter.changedSettings(in: view, scope: .universal)
        let developer = SettingsFilter.developerSettings(in: view, scope: .universal)
        let trimmedSearch = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let isSearching = !trimmedSearch.isEmpty
        let current = resolvedSelection(sections: sections, changed: changed, developer: developer)

        return HStack(alignment: .top, spacing: Brand.Spacing.xl) {
            sidebar(
                sections: sections,
                changedCount: changed.count,
                hasDeveloper: !developer.isEmpty,
                active: isSearching ? nil : current
            )
            .frame(width: Self.sidebarWidth)

            detailPane(
                view: view,
                sections: sections,
                changed: changed,
                developer: developer,
                selection: current,
                searchQuery: trimmedSearch
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func resolvedSelection(
        sections: [(section: SettingsView.Section, settings: [Setting])],
        changed: [Setting],
        developer: [Setting]
    ) -> Selection? {
        if let selection {
            switch selection {
            case .section(let id) where sections.contains(where: { $0.section.id == id }):
                return selection
            case .changed where !changed.isEmpty:
                return selection
            case .developer where !developer.isEmpty:
                return selection
            default:
                break
            }
        }
        if let first = sections.first { return .section(first.section.id) }
        if !changed.isEmpty { return .changed }
        if !developer.isEmpty { return .developer }
        return nil
    }

    private func sidebar(
        sections: [(section: SettingsView.Section, settings: [Setting])],
        changedCount: Int,
        hasDeveloper: Bool,
        active: Selection?
    ) -> some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.m) {
            HStack(spacing: Brand.Spacing.s) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: Brand.FontSize.caption))
                    .foregroundStyle(Brand.muted)
                TextField("Search settings", text: $searchText)
                    .textFieldStyle(.plain)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.fg)
                if !searchText.isEmpty {
                    Button {
                        searchText = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: Brand.FontSize.caption))
                            .foregroundStyle(Brand.muted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, Brand.Spacing.m)
            .frame(height: Brand.Size.controlHeight)
            .background(Brand.tile, in: Capsule())

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    ForEach(sections, id: \.section.id) { entry in
                        sidebarItem(
                            title: entry.section.title,
                            badge: nil,
                            isSelected: active == .section(entry.section.id)
                        ) {
                            select(.section(entry.section.id))
                        }
                    }

                    if changedCount > 0 {
                        sidebarItem(
                            title: "Changed by you",
                            badge: changedCount,
                            isSelected: active == .changed
                        ) {
                            select(.changed)
                        }
                    }

                    if hasDeveloper {
                        sidebarItem(
                            title: "Developer",
                            badge: nil,
                            isSelected: active == .developer
                        ) {
                            select(.developer)
                        }
                    }
                }
                .padding(.bottom, Brand.Spacing.l)
            }
        }
    }

    private func sidebarItem(
        title: String,
        badge: Int?,
        isSelected: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: Brand.Spacing.s) {
                Text(title)
                    .font(Brand.sans(Brand.TextSize.line, isSelected ? Brand.Weight.semibold : Brand.Weight.regular))
                    .foregroundStyle(isSelected ? Brand.fg : Brand.muted)
                Spacer(minLength: 0)
                if let badge {
                    Text("\(badge)")
                        .font(Brand.sans(Brand.FontSize.caption, Brand.Weight.semibold))
                        .monospacedDigit()
                        .foregroundStyle(isSelected ? Brand.fg : Brand.muted)
                        .padding(.horizontal, Brand.Spacing.s)
                        .padding(.vertical, Brand.Spacing.optical)
                        .background(Brand.tile, in: Capsule())
                }
            }
            .padding(.horizontal, Brand.Spacing.m)
            .frame(minHeight: Brand.Size.controlHeight)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(isSelected ? Brand.tint : .clear, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private func select(_ next: Selection) {
        searchText = ""
        detailSettingKey = nil
        detailFallback = nil
        selection = next
    }

    private func detailPane(
        view: SettingsView,
        sections: [(section: SettingsView.Section, settings: [Setting])],
        changed: [Setting],
        developer: [Setting],
        selection: Selection?,
        searchQuery: String
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                if let error = store.loadError {
                    HStack(spacing: Brand.Spacing.m) {
                        Text(error)
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.muted)
                        Button("Try again") {
                            UiFailureReporter.shared.record("settings", action: "retry") { _ = await Helper.run($0) }
                            Task { await store.refresh() }
                        }
                        .buttonStyle(.plain)
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                        .foregroundStyle(Brand.fg)
                    }
                    .onAppear {
                        UiFailureReporter.shared.record("settings", action: "shown") { _ = await Helper.run($0) }
                    }
                } else {
                    EmptyView().onAppear { UiFailureReporter.shared.clear("settings") }
                }

                if let key = detailSettingKey, let setting = view.setting(key) ?? detailFallback {
                    VStack(alignment: .leading, spacing: Brand.Spacing.l) {
                        Button {
                            detailSettingKey = nil
                            detailFallback = nil
                        } label: {
                            HStack(spacing: Brand.Spacing.xs) {
                                Image(systemName: "chevron.left")
                                    .font(.system(size: Brand.FontSize.caption, weight: .semibold))
                                Text("Back")
                                    .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                            }
                            .foregroundStyle(Brand.fg)
                            .padding(.horizontal, Brand.Spacing.m)
                            .frame(height: Brand.Size.compactControlHeight)
                            .background(Brand.tint, in: Capsule())
                        }
                        .buttonStyle(.plain)

                        SharedSettingDetailView(setting: setting, store: store)
                    }
                    .settingsConfirmationAlert(store: store)
                } else {
                    let (heading, items, emptyMessage) = listContent(
                        view: view,
                        sections: sections,
                        changed: changed,
                        developer: developer,
                        selection: selection,
                        searchQuery: searchQuery
                    )
                    if let heading {
                        Text(heading)
                            .font(Brand.sans(Brand.TextSize.header, Brand.Weight.semibold))
                            .foregroundStyle(Brand.fg)
                    }
                    SharedSettingsListView(
                        settings: items,
                        store: store,
                        emptyMessage: emptyMessage,
                        onOpenDetail: { setting in
                            detailSettingKey = setting.key
                            detailFallback = setting
                        }
                    )
                }
            }
            .padding(.bottom, Brand.Spacing.xxl)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func listContent(
        view: SettingsView,
        sections: [(section: SettingsView.Section, settings: [Setting])],
        changed: [Setting],
        developer: [Setting],
        selection: Selection?,
        searchQuery: String
    ) -> (heading: String?, items: [Setting], emptyMessage: String) {
        if !searchQuery.isEmpty {
            let matches = SettingsFilter.search(searchQuery, in: view, scope: .universal)
            return (nil, matches, "No matching settings.")
        }
        switch selection {
        case .section(let id):
            let entry = sections.first { $0.section.id == id }
            return (entry?.section.title, entry?.settings ?? [], "No settings here.")
        case .changed:
            return ("Changed by you", changed, "No changed settings.")
        case .developer:
            return ("Developer", developer, "No developer settings.")
        case nil:
            return (nil, [], "No settings available.")
        }
    }
}
