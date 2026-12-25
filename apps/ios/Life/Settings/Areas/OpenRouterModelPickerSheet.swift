import LifeUI
import LifeWire
import SwiftUI

/// Searchable zero-retention OpenRouter model picker: Recommended, Stronger (costs more), and All models grouped by
/// tier or sorted by price/maker. Tapping a model opens its detail view before applying.
struct OpenRouterModelPickerSheet: View {
    enum Job {
        case agents
        case memory

        var subtitle: String {
            switch self {
            case .agents: "For Ask Life and agents"
            case .memory: "For memory and voice"
            }
        }

        var useButtonTitle: String {
            switch self {
            case .agents: "Use for Ask Life and agents"
            case .memory: "Use for memory"
            }
        }

        func warning(for tier: String) -> String? {
            switch (self, tier) {
            case (.agents, "light"): "It may stop early or get longer tasks wrong."
            case (.agents, "unrated"): "Life hasn’t tested this one for longer tasks."
            case (.memory, "light"): "It may miss details, and your memory keeps what it writes."
            case (.memory, "unrated"): "Life hasn’t tested this one for memory."
            default: nil
            }
        }
    }

    enum Sort: String, CaseIterable {
        case strongest = "Strongest"
        case lowestPrice = "Lowest price"
        case maker = "Maker"
    }

    let models: [OpenRouterCatalogModel]
    let currentId: String?
    let job: Job
    let onPick: (OpenRouterCatalogModel) -> Void
    let close: () -> Void

    @State private var query = ""
    @State private var sort: Sort = .strongest

    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var currentModel: OpenRouterCatalogModel? {
        models.first { $0.id == currentId } ?? models.first(where: \.isRecommended)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text(job.subtitle).font(.titleLight).foregroundStyle(Palette.muted)
                    if trimmedQuery.isEmpty {
                        browsedList
                    } else {
                        searchedList
                    }
                }
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.bottom, Metrics.Spacing.xl)
            }
            .background(Palette.bg)
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: "Search models")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", action: close)
                }
            }
        }
    }

    @ViewBuilder private var browsedList: some View {
        if let recommended = models.first(where: \.isRecommended) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingsGroupTitle(title: "Recommended", isFirst: true)
                modelLink(recommended, subtitle: "Tested with Life. Best value.")
            }
        }
        let stronger = Array(models.filter { $0.tier == "strong" && !$0.isRecommended }.prefix(3))
        if !stronger.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingsGroupTitle(title: "Stronger, costs more", isFirst: true)
                ForEach(stronger) { model in
                    modelLink(model, subtitle: Self.priceLine(model))
                }
            }
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack {
                SettingsGroupTitle(title: "All \(models.count) models", isFirst: true)
                Spacer()
                Menu {
                    ForEach(Sort.allCases, id: \.self) { option in
                        Button {
                            sort = option
                        } label: {
                            if sort == option {
                                Label(option.rawValue, systemImage: "checkmark")
                            } else {
                                Text(option.rawValue)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text(sort.rawValue).font(.lineStrong).foregroundStyle(Palette.fg)
                        Image(systemName: "chevron.up.chevron.down").font(.caption2).foregroundStyle(Palette.muted)
                    }
                    .frame(minHeight: Metrics.tapTarget)
                }
            }
            if sort == .strongest {
                tierSection("Strong", models.filter { $0.tier == "strong" })
                tierSection("Good", models.filter { $0.tier == "good" })
                tierSection("Light", models.filter { $0.tier == "light" })
                tierSection("Not rated yet", models.filter { $0.tier == "unrated" })
            } else {
                ForEach(sortedModels) { model in
                    modelLink(model, subtitle: Self.compactSubtitle(model, sort: sort))
                }
            }
        }
    }

    @ViewBuilder private var searchedList: some View {
        let hits = models.filter {
            $0.name.localizedCaseInsensitiveContains(trimmedQuery)
                || $0.maker.localizedCaseInsensitiveContains(trimmedQuery)
                || $0.id.localizedCaseInsensitiveContains(trimmedQuery)
        }
        if hits.isEmpty {
            Text("No model has that name.").font(.rowTitle).foregroundStyle(Palette.muted)
                .padding(.top, Metrics.Spacing.m)
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(hits) { model in
                    modelLink(model, subtitle: Self.compactSubtitle(model, sort: .maker))
                }
            }
        }
    }

    @ViewBuilder private func tierSection(_ title: String, _ items: [OpenRouterCatalogModel]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(title).font(.lineStrong).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.s)
                ForEach(items) { model in
                    modelLink(model, subtitle: Self.priceLine(model) ?? model.maker)
                }
            }
        }
    }

    private var sortedModels: [OpenRouterCatalogModel] {
        switch sort {
        case .strongest:
            models
        case .lowestPrice:
            models.sorted {
                ($0.priceMultiple ?? .greatestFiniteMagnitude) < ($1.priceMultiple ?? .greatestFiniteMagnitude)
            }
        case .maker:
            models.sorted {
                if $0.maker != $1.maker {
                    return $0.maker.localizedCaseInsensitiveCompare($1.maker) == .orderedAscending
                }
                return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
            }
        }
    }

    private func modelLink(_ model: OpenRouterCatalogModel, subtitle: String?) -> some View {
        NavigationLink {
            OpenRouterModelDetailView(
                model: model,
                currentName: currentModel?.name ?? "DeepSeek V4.1 Flash",
                job: job,
                onUse: {
                    onPick(model)
                    close()
                },
                onKeepCurrent: close
            )
        } label: {
            HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(model.name).font(.rowTitle).foregroundStyle(Palette.fg)
                    if let subtitle {
                        Text(subtitle).font(.line).foregroundStyle(Palette.muted)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: Metrics.Spacing.s)
                if model.id == currentId || (currentId == nil && model.isRecommended) {
                    Image(systemName: "checkmark").font(.lineStrong).foregroundStyle(Palette.ok)
                } else {
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
            .padding(.horizontal, Metrics.Spacing.m)
            .frame(minHeight: Metrics.tapTarget)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    static func priceLine(_ model: OpenRouterCatalogModel) -> String? {
        guard let mult = model.priceMultiple else { return nil }
        if model.isRecommended || mult <= 1.05 { return "Recommended value" }
        if mult >= 10 { return "about \(Int(mult.rounded()))× the price" }
        return String(format: "about %.1f× the price", mult)
    }

    private static func compactSubtitle(_ model: OpenRouterCatalogModel, sort: Sort) -> String {
        let parts = [sort == .maker ? model.maker : nil, priceLine(model), sort != .maker ? model.maker : nil]
            .compactMap(\.self)
        var seen: Set<String> = []
        return parts.filter { seen.insert($0).inserted }.joined(separator: " · ")
    }
}

private struct OpenRouterModelDetailView: View {
    let model: OpenRouterCatalogModel
    let currentName: String
    let job: OpenRouterModelPickerSheet.Job
    let onUse: () -> Void
    let onKeepCurrent: () -> Void

    @State private var showHosts = false
    @State private var showMore = false

    private var tierLabel: String {
        switch model.tier {
        case "tested": "Tested with Life"
        case "strong": "Strong"
        case "good": "Good"
        case "light": "Light"
        default: "Not rated yet"
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(model.name).font(.title2).foregroundStyle(Palette.fg)
                    Text("by \(model.maker)").font(.titleLight).foregroundStyle(Palette.muted)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(tierLabel).font(.rowTitle).foregroundStyle(Palette.fg)
                    if let price = OpenRouterModelPickerSheet.priceLine(model) {
                        Text(
                            model.isRecommended
                                ? "Tested with Life. Best value."
                                : "About \(price.replacingOccurrences(of: "about ", with: "")) of the recommended model."
                        )
                        .font(.line).foregroundStyle(Palette.muted)
                    }
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    factRow("Data kept", "None")
                    Button {
                        withAnimation { showHosts.toggle() }
                    } label: {
                        factRow(
                            "Runs on",
                            "\(model.hostCount) \(model.hostCount == 1 ? "company" : "companies")"
                        )
                    }
                    .buttonStyle(.plain)
                    if showHosts, !model.hosts.isEmpty {
                        Text(model.hosts.joined(separator: ", "))
                            .font(.line).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(Metrics.Spacing.m)
                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))

                if let warning = job.warning(for: model.tier) {
                    SettingsNoteLine(text: warning)
                }

                VStack(spacing: Metrics.Spacing.s) {
                    ActionPill(isCompact: false, title: job.useButtonTitle, isBusy: false, action: onUse)
                    if job.warning(for: model.tier) != nil {
                        Button("Keep \(currentName)", action: onKeepCurrent)
                            .buttonStyle(.pill(.quiet))
                    }
                }

                DisclosureGroup("More info", isExpanded: $showMore) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        factRow("Model ID", model.id)
                        factRow(
                            "List price",
                            String(format: "$%.2f in / $%.2f out per 1M", model.inputPerM, model.outputPerM)
                        )
                        factRow("Context", "\(model.contextLength / 1000)k tokens")
                    }
                    .padding(.top, Metrics.Spacing.s)
                }
                .font(.lineStrong)
                .foregroundStyle(Palette.muted)
            }
            .padding(Metrics.Spacing.l)
        }
        .background(Palette.bg)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func factRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).font(.line).foregroundStyle(Palette.muted)
            Spacer(minLength: Metrics.Spacing.m)
            Text(value).font(.lineStrong).foregroundStyle(Palette.fg).multilineTextAlignment(.trailing)
        }
        .frame(minHeight: 32)
    }
}
