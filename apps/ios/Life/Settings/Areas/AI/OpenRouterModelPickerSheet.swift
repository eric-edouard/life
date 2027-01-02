import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Searchable OpenRouter model picker presented via `OutsideThread` (`AISheet.openRouterModel`).
/// Models that report no routine storage come first in each group; models that may keep a copy are marked clearly
/// and show a calm retention picture plus one gentle zero-retention alternative.
struct OpenRouterModelPickerSheet: View {
    enum Job {
        case agents
        case memory

        var title: String {
            switch self {
            case .agents: "Agent model"
            case .memory: "Memory model"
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
    /// Explicit model list for agents (T3's `pi` choices); nil reads memory's catalog from settings.
    let explicitModels: [OpenRouterPickerModel]?
    /// Model id currently paused for retention, so "Use <model>" stays active to accept it.
    let pausedModelId: String?
    /// Pre-pushed model for standalone previews and demos (`OpenRouterPickerDemo`).
    let initialInspected: OpenRouterPickerModel?
    let onPick: (OpenRouterPickerModel, String?) -> Void
    let close: () -> Void

    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var query = ""
    @State private var sort: Sort = .strongest
    @State private var path: [String]

    init(
        currentId: String?,
        job: Job,
        models: [OpenRouterPickerModel]? = nil,
        pausedModelId: String? = nil,
        initialInspected: OpenRouterPickerModel? = nil,
        onPick: @escaping (OpenRouterPickerModel, String?) -> Void,
        close: @escaping () -> Void
    ) {
        self.currentId = currentId
        self.job = job
        self.explicitModels = models
        self.pausedModelId = pausedModelId
        self.initialInspected = initialInspected
        self.onPick = onPick
        self.close = close
        _path = State(initialValue: initialInspected.map { [$0.id] } ?? [])
    }

    private var models: [OpenRouterPickerModel] {
        if let explicitModels { return explicitModels }
        return OpenRouterPickerCatalog.memoryModels(
            from: settings.value?.openRouterModels ?? [], currentId: currentId)
    }

    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        PageRouter(path: $path) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Text("What you send isn’t normally stored. Some models are marked “May keep a copy”.")
                    .font(.body15).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                searchField
                if trimmedQuery.isEmpty {
                    browsedList
                } else {
                    searchedList
                }
            }
            .sheetScroll { SheetHeader(title: job.title, close: close) }
            .navigationDestination(for: String.self) { id in
                if let detail = models.first(where: { $0.id == id })
                    ?? (initialInspected?.id == id ? initialInspected : nil)
                {
                    OpenRouterModelDetailView(
                        model: detail,
                        isCurrent: isCurrent(detail),
                        isPausedForRetention: pausedModelId != nil
                            && (detail.catalogId == pausedModelId || detail.savedId == pausedModelId),
                        alternative: OpenRouterPickerCatalog.alternative(for: detail, in: models),
                        job: job,
                        onSelectAlternative: { alt in
                            if !path.isEmpty {
                                path[path.count - 1] = alt.id
                            } else {
                                path.append(alt.id)
                            }
                        },
                        onUse: {
                            onPick(detail, detail.acceptsRetentionId)
                            close()
                        },
                        onClose: close
                    )
                }
            }
        }
        .fittedSheet()
    }

    private func isCurrent(_ model: OpenRouterPickerModel) -> Bool {
        if let currentId, !currentId.isEmpty { return model.savedId == currentId || model.catalogId == currentId }
        return model.isRecommended
    }

    private var searchField: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.search, size: Metrics.Spacing.l).foregroundStyle(Palette.muted)
            TextField("Search models", text: $query)
                .font(.rowTitle)
                .foregroundStyle(Palette.fg)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Glyph(.close, size: Metrics.Spacing.l).foregroundStyle(Palette.muted)
                        .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, Metrics.Spacing.content)
        .frame(minHeight: Metrics.tapTarget)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
    }

    @ViewBuilder private var browsedList: some View {
        if let recommended = models.first(where: \.isRecommended) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                SettingsGroupTitle(title: OpenRouterPickerCatalog.defaultHeading(recommended.retention), isFirst: true)
                modelButton(recommended, subtitle: "Best value")
            }
        }
        let stronger = Array(
            OpenRouterPickerCatalog.orderedForGroup(models.filter { $0.tier == "strong" && !$0.isRecommended })
                .prefix(3))
        if !stronger.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                SettingsGroupTitle(title: "Stronger, costs more", isFirst: false)
                ForEach(stronger) { model in
                    modelButton(model, subtitle: OpenRouterPickerCatalog.priceLine(model))
                }
            }
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(alignment: .center) {
                SettingsGroupTitle(title: "All \(models.count) models", isFirst: true)
                Spacer()
                Menu {
                    Picker("Sort", selection: $sort) {
                        ForEach(Sort.allCases, id: \.self) { option in
                            Text(option.rawValue).tag(option)
                        }
                    }
                    .pickerStyle(.inline)
                } label: {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text(sort.rawValue).font(.lineStrong).foregroundStyle(Palette.fg)
                        Glyph(.fold, size: Metrics.Spacing.l).foregroundStyle(Palette.muted).rotationEffect(
                            .degrees(180))
                    }
                    .frame(minHeight: Metrics.tapTarget)
                }
            }
            .padding(.top, Metrics.Spacing.s)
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
        let hits = OpenRouterPickerCatalog.orderedForGroup(
            models.filter {
                $0.name.localizedCaseInsensitiveContains(trimmedQuery)
                    || $0.maker.localizedCaseInsensitiveContains(trimmedQuery)
                    || $0.savedId.localizedCaseInsensitiveContains(trimmedQuery)
                    || $0.catalogId.localizedCaseInsensitiveContains(trimmedQuery)
            }
        )
        if hits.isEmpty {
            Text("No model has that name.").font(.rowTitle).foregroundStyle(Palette.muted)
                .padding(.top, Metrics.Spacing.m)
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                ForEach(hits) { model in
                    modelButton(model, subtitle: Self.compactSubtitle(model, sort: .maker))
                }
            }
        }
    }

    @ViewBuilder private func tierSection(_ title: String, _ items: [OpenRouterPickerModel]) -> some View {
        let ordered = OpenRouterPickerCatalog.orderedForGroup(items)
        if !ordered.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                Text(title).font(.lineStrong).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.s)
                ForEach(ordered) { model in
                    modelButton(
                        model,
                        subtitle: OpenRouterPickerCatalog.priceLine(model)
                            ?? (model.maker.isEmpty ? nil : model.maker))
                }
            }
        }
    }

    private var sortedModels: [OpenRouterPickerModel] {
        switch sort {
        case .strongest:
            OpenRouterPickerCatalog.orderedForGroup(models)
        case .lowestPrice:
            models.sorted {
                ($0.priceMultiple ?? .greatestFiniteMagnitude) < ($1.priceMultiple ?? .greatestFiniteMagnitude)
            }
        case .maker:
            models.sorted {
                if $0.maker != $1.maker {
                    return $0.maker.localizedCaseInsensitiveCompare($1.maker) == .orderedAscending
                }
                if $0.retention.keepsNothing != $1.retention.keepsNothing {
                    return $0.retention.keepsNothing
                }
                return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
            }
        }
    }

    private func modelButton(_ model: OpenRouterPickerModel, subtitle: String?) -> some View {
        let current = isCurrent(model)
        return Button {
            path.append(model.id)
        } label: {
            OpenRouterModelRow(model: model, subtitle: subtitle, isCurrent: current)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
    }

    private static func compactSubtitle(_ model: OpenRouterPickerModel, sort: Sort) -> String? {
        let maker = model.maker.isEmpty ? nil : model.maker
        let parts = [
            sort == .maker ? maker : nil,
            OpenRouterPickerCatalog.priceLine(model),
            sort != .maker ? maker : nil,
        ].compactMap(\.self)
        var seen: Set<String> = []
        let joined = parts.filter { seen.insert($0).inserted }.joined(separator: " · ")
        return joined.isEmpty ? nil : joined
    }
}

/// One model row in the list or in "Also strong, not normally stored".
private struct OpenRouterModelRow: View {
    let model: OpenRouterPickerModel
    let subtitle: String?
    let isCurrent: Bool

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(model.name).font(.rowTitle).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle {
                    Text(subtitle).font(.line).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if model.retention.mayKeepCopy {
                    HStack(spacing: Metrics.Spacing.compact) {
                        Glyph(.copy, size: 15)
                        Text("May keep a copy")
                    }
                    .font(.line)
                    .foregroundStyle(Palette.fg)
                    .padding(.top, Metrics.Spacing.optical)
                } else if model.retention == .unknown {
                    Text("Couldn’t check")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .padding(.top, Metrics.Spacing.optical)
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: Metrics.Spacing.s)
            if isCurrent {
                Glyph(.tick, size: Metrics.Spacing.l).foregroundStyle(Palette.ok)
            } else {
                Glyph(.fold, size: Metrics.Spacing.l).foregroundStyle(Palette.muted).rotationEffect(.degrees(90))
            }
        }
        .padding(.vertical, Metrics.Spacing.m)
        .padding(.horizontal, Metrics.Spacing.content)
        .frame(minHeight: Metrics.listRow)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isButton)
    }

    private var spoken: String {
        let retentionMark: String? =
            model.retention.mayKeepCopy
            ? "May keep a copy"
            : model.retention == .unknown ? "Couldn’t check" : nil
        return [model.name, subtitle, retentionMark, isCurrent ? "In use" : nil]
            .compactMap(\.self)
            .joined(separator: ", ") + "."
    }
}

/// The detail page for one OpenRouter model: name, maker, retention picture, explanation, price,
/// gentle zero-retention alternative (for marked models), and one-tap "Use <model>".
private struct OpenRouterModelDetailView: View {
    let model: OpenRouterPickerModel
    let isCurrent: Bool
    let isPausedForRetention: Bool
    let alternative: OpenRouterPickerModel?
    let job: OpenRouterModelPickerSheet.Job
    let onSelectAlternative: (OpenRouterPickerModel) -> Void
    let onUse: () -> Void
    let onClose: () -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let copy = OpenRouterPickerCatalog.retentionCopy(for: model.retention)
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(model.name).font(.settingsTitle).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                    if !model.maker.isEmpty {
                        Text("by \(model.maker)").font(.body15).foregroundStyle(Palette.muted)
                    }
                }

                if model.retention != .unknown {
                    OpenRouterRetentionPicture(retention: model.retention)
                        .id(model.id)
                }

                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(copy.title).font(.header).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(copy.body).font(.body15).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)

                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    if let price = OpenRouterPickerCatalog.detailPriceLine(model) {
                        factRow("Price", price)
                    }
                    factRow("Used for", "Memory and agents")
                }

                if let warning = job.warning(for: model.tier) {
                    SettingsNoteLine(text: warning)
                }

                if let alternative {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Text("Also strong, not normally stored").font(.lineStrong).foregroundStyle(Palette.muted)
                        Button {
                            onSelectAlternative(alternative)
                        } label: {
                            OpenRouterModelRow(
                                model: alternative,
                                subtitle: OpenRouterPickerCatalog.priceLine(alternative),
                                isCurrent: false)
                        }
                        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                    }
                    .padding(.top, Metrics.Spacing.xs)
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.bottom, Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar { CloseItem(close: onClose) }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            Group {
                if isCurrent && !isPausedForRetention {
                    Text("In use")
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.ok)
                        .frame(maxWidth: .infinity, minHeight: PillStyle.Size.large.rawValue)
                        .background(Palette.tint, in: .capsule)
                } else {
                    ActionPill(isCompact: false, title: "Use \(model.name)", isBusy: false, action: onUse)
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
        }
    }

    private func factRow(_ label: String, _ value: String) -> some View {
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.optical))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m))
        return layout {
            Text(label).font(.body15).foregroundStyle(Palette.muted)
            if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: Metrics.Spacing.m) }
            Text(value).font(.body15).foregroundStyle(Palette.fg)
                .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/// "While it works" vs "After it answers": the two made-up lines fade for the usual zero-retention case and stay when a copy may be kept.
struct OpenRouterRetentionPicture: View {
    let retention: OpenRouterRetention

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isGone = false

    private static let lines = ["Dinner with Nadia on Friday", "Rent is due"]
    private static let cardMinHeight: CGFloat = 124

    var body: some View {
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.row))
        layout {
            column("While it works", fades: false)
            column("After it answers", fades: retention.keepsNothing)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel(OpenRouterPickerCatalog.pictureSpoken(for: retention) ?? "")
        .task(id: retention) {
            await revealRetention()
        }
    }

    private func revealRetention() async {
        guard retention.keepsNothing else {
            isGone = false
            return
        }
        if reduceMotion {
            isGone = true
            return
        }
        isGone = false
        await Task.yield()
        if !Task.isCancelled {
            isGone = true
        }
    }

    private func column(_ title: String, fades: Bool) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(title).font(.line).foregroundStyle(Palette.muted)
                .padding(.leading, Metrics.Spacing.xs)
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(Array(Self.lines.enumerated()), id: \.offset) { index, line in
                    let dimmed = fades && isGone
                    Text(line)
                        .font(.line)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 7)
                        .padding(.horizontal, Metrics.Spacing.row)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
                        .opacity(dimmed ? 0.13 : 1)
                        .blur(radius: dimmed ? 3 : 0)
                        .animation(
                            reduceMotion
                                ? nil
                                : .easeInOut(duration: 0.5).delay(index == 1 ? 0.12 : 0),
                            value: dimmed
                        )
                }
            }
            .padding(Metrics.Spacing.content)
            .frame(maxWidth: .infinity, minHeight: Self.cardMinHeight, alignment: .center)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Paused banner on Memory AI and Agents' AI when OpenRouter stopped using a model.
struct OpenRouterPauseCard: View {
    let pause: OpenRouterPause
    let isBusy: Bool
    let isDisabled: Bool
    let onKeepUsing: () -> Void
    /// Nil when the paused model is another choice's (a project's): this page can't replace it.
    let onChooseAnother: (() -> Void)?

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(OpenRouterPickerCatalog.pauseMessage(for: pause))
                .font(.rowTitle)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            let buttonLayout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
            buttonLayout {
                if pause.reason == .retention {
                    ActionPill(isCompact: false, title: "Keep using it", isBusy: isBusy, action: onKeepUsing)
                        .disabled(isDisabled)
                }
                if let onChooseAnother {
                    Button("Choose another", action: onChooseAnother)
                        .buttonStyle(.pill(.quiet))
                        .disabled(isBusy || isDisabled)
                }
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
