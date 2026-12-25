import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Searchable zero-retention OpenRouter model picker presented via `OutsideThread` (`AISheet.openRouterModel`).
/// Shows Recommended, Stronger (costs more), and All models grouped by tier or sorted by price/maker.
/// Tapping a model opens its inline detail view before applying.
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

    let currentId: String?
    let job: Job
    let onPick: (OpenRouterCatalogModel) -> Void
    let close: () -> Void

    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var query = ""
    @State private var sort: Sort = .strongest
    @State private var inspected: OpenRouterCatalogModel?

    private var models: [OpenRouterCatalogModel] { settings.value?.openRouterModels ?? [] }
    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var currentModel: OpenRouterCatalogModel? {
        models.first { $0.id == currentId } ?? models.first(where: \.isRecommended)
    }

    var body: some View {
        Group {
            if let detail = inspected {
                OpenRouterModelDetailView(
                    model: detail,
                    currentName: currentModel?.name ?? "DeepSeek V4.1 Flash",
                    job: job,
                    onBack: { inspected = nil },
                    onUse: {
                        onPick(detail)
                        close()
                    },
                    onKeepCurrent: close
                )
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text(job.subtitle).font(.titleLight).foregroundStyle(Palette.muted)
                    searchField
                    if trimmedQuery.isEmpty {
                        browsedList
                    } else {
                        searchedList
                    }
                }
                .sheetScroll { SheetHeader(title: "Model", close: close) }
            }
        }
        .fittedSheet()
    }

    private var searchField: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Image(systemName: "magnifyingglass").font(.line).foregroundStyle(Palette.muted)
            TextField("Search models", text: $query)
                .font(.rowTitle)
                .foregroundStyle(Palette.fg)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").font(.line).foregroundStyle(Palette.muted)
                        .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .frame(minHeight: Metrics.tapTarget)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
    }

    @ViewBuilder private var browsedList: some View {
        if let recommended = models.first(where: \.isRecommended) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingsGroupTitle(title: "Recommended", isFirst: true)
                modelButton(recommended, subtitle: "Tested with Life. Best value.")
            }
        }
        let stronger = Array(models.filter { $0.tier == "strong" && !$0.isRecommended }.prefix(3))
        if !stronger.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingsGroupTitle(title: "Stronger, costs more", isFirst: true)
                ForEach(stronger) { model in
                    modelButton(model, subtitle: Self.priceLine(model))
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
                tierSection("Tested with Life", models.filter { $0.tier == "tested" })
                tierSection("Strong", models.filter { $0.tier == "strong" })
                tierSection("Good", models.filter { $0.tier == "good" })
                tierSection("Light", models.filter { $0.tier == "light" })
                tierSection("Not rated yet", models.filter { $0.tier == "unrated" })
            } else {
                ForEach(sortedModels) { model in
                    modelButton(model, subtitle: Self.compactSubtitle(model, sort: sort))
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
                    modelButton(model, subtitle: Self.compactSubtitle(model, sort: .maker))
                }
            }
        }
    }

    @ViewBuilder private func tierSection(_ title: String, _ items: [OpenRouterCatalogModel]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(title).font(.lineStrong).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.s)
                ForEach(items) { model in
                    modelButton(model, subtitle: Self.priceLine(model) ?? model.maker)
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

    private func modelButton(_ model: OpenRouterCatalogModel, subtitle: String?) -> some View {
        Button {
            inspected = model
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
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
    }

    static func priceLine(_ model: OpenRouterCatalogModel) -> String? {
        guard let mult = model.priceMultiple else { return nil }
        if model.isRecommended { return "Recommended value" }
        if mult < 0.95 { return "cheaper than recommended" }
        if mult <= 1.05 { return "same price as recommended" }
        if mult >= 10 { return "about \(Int(mult.rounded()))× the price" }
        return String(format: "about %.1f× the price", mult)
    }

    static func detailPriceSentence(_ model: OpenRouterCatalogModel) -> String? {
        if model.isRecommended { return "Tested with Life. Best value." }
        guard let mult = model.priceMultiple else { return nil }
        if mult < 0.95 { return "Costs less than the recommended model." }
        if mult <= 1.05 { return "About the same price as the recommended model." }
        if mult >= 10 { return "About \(Int(mult.rounded()))× the price of the recommended model." }
        return String(format: "About %.1f× the price of the recommended model.", mult)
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
    let onBack: () -> Void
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
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Button(action: onBack) {
                HStack(spacing: Metrics.Spacing.xs) {
                    Image(systemName: "chevron.left").font(.lineStrong)
                    Text("All models").font(.lineStrong)
                }
                .foregroundStyle(Palette.fg)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(model.name).font(.title2).foregroundStyle(Palette.fg)
                Text("by \(model.maker)").font(.titleLight).foregroundStyle(Palette.muted)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(tierLabel).font(.rowTitle).foregroundStyle(Palette.fg)
                if let sentence = OpenRouterModelPickerSheet.detailPriceSentence(model) {
                    Text(sentence).font(.line).foregroundStyle(Palette.muted)
                }
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                factRow("Data kept", "None")
                Button {
                    withAnimation { showHosts.toggle() }
                } label: {
                    factRow(
                        "Runs on",
                        "\(model.hostCount) \(model.hostCount == 1 ? "company" : "companies")"
                    )
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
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
            .frame(minHeight: Metrics.tapTarget)
        }
        .sheetScroll { SheetHeader(title: model.name, close: onKeepCurrent) }
    }

    private func factRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).font(.line).foregroundStyle(Palette.muted)
            Spacer(minLength: Metrics.Spacing.m)
            Text(value).font(.lineStrong).foregroundStyle(Palette.fg).multilineTextAlignment(.trailing)
        }
        .frame(minHeight: Metrics.tapTarget)
    }
}
