import LifeSettingsMeta
import Foundation
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The names and unusual words Life spells his way: what is heard, and the newest one it becomes; every word to take
/// out, and a field for the next.
struct CustomWordsSheet: View {
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var added = ""
    @State private var failure: String?
    /// One change at a time: the next waits for Life's word on this one.
    @State private var isSaving = false
    @State private var zoomScope = UUID()

    var body: some View {
        let setting = settings.value?.setting(SettingsMap.customWords)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let setting {
                let words = setting.isUnavailable ? [] : setting.value.items
                HeardWord(word: words.last.flatMap { Setting.words($0) })
                Text("Names and unusual words Life should spell correctly.").font(.titleLight)
                    .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                if setting.isUnavailable {
                    Text("Unknown").font(.line).foregroundStyle(Palette.muted)
                } else {
                    editor(setting, words: words)
                }
            } else {
                ReadWait(state: settings[""])
            }
            let askSource = zoomID(zoomScope, "askPendant")
            Button {
                door.open(.settings(.ask(.pendant)), zoom: .from(askSource))
            } label: {
                Text("Or just ask Life").font(.line).underline().foregroundStyle(Palette.muted)
                    .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .pageZoomSource(askSource)
            .frame(maxWidth: .infinity)
        }
        .sheetScroll { SheetHeader(title: setting?.label ?? "Custom words", close: close) }
        .fittedSheet()
    }

    @ViewBuilder private func editor(_ setting: Setting, words: [SettingValue]) -> some View {
        let isOff = reachability.isOutOfReach || isSaving
        if !words.isEmpty {
            FlowLayout(spacing: Metrics.Spacing.s) {
                ForEach(words, id: \.self) { word in
                    WordChip(word: Setting.words(word) ?? "") {
                        edit(setting) { $0.with(word, isIn: false) }
                    }
                }
            }
            .disabled(isOff)
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Field(prompt: "New word", text: $added) { add(to: setting) }
            SettingsFailure(text: failure)
            Button("Add") { add(to: setting) }
                .buttonStyle(.pill(.filled, isBusy: isSaving))
                .disabled(isOff || typed.isEmpty)
        }
        if setting.isChanged {
            HStack(spacing: Metrics.Spacing.m) {
                Text("Default: None").font(.line).foregroundStyle(Palette.muted)
                GlassKey(title: "Use default", isDisabled: isOff) {
                    Optional(door).change(setting, to: .null) { confirmed in
                        save { await settingsActions.changeSetting(setting, to: .null, confirmed: confirmed) }
                    }
                }
            }
        }
    }

    private var typed: String { added.trimmingCharacters(in: .whitespaces) }

    private func add(to setting: Setting) {
        let word = typed
        guard !word.isEmpty, !isSaving, !reachability.isOutOfReach else { return }
        // The word stays in the field until Life keeps it, so a refused save loses nothing.
        edit(setting, kept: { if typed == word { added = "" } }) { $0.with(.string(word), isIn: true) }
    }

    /// Made to the list Life holds when it is sent.
    private func edit(
        _ setting: Setting, kept: @escaping () -> Void = { /* nothing to clear */  },
        by change: @escaping (SettingValue) -> SettingValue
    ) {
        Optional(door).change(setting, to: change(setting.value)) { confirmed in
            save(kept: kept) { await settingsActions.changeSetting(setting, confirmed: confirmed, by: change) }
        }
    }

    private func save(
        kept: @escaping () -> Void = { /* nothing to clear */  }, _ write: @escaping () async -> SettingSave
    ) {
        guard !isSaving else { return }
        (isSaving, failure) = (true, nil)
        Task {
            let end = await write()
            (isSaving, failure) = (false, end.refusal)
            if end == .saved { kept() }
        }
    }
}

/// What Life hears, and the word it writes.
private struct HeardWord: View {
    /// Nil: none to show.
    let word: String?
    @Environment(\.dynamicTypeSize) private var size

    private static let heights: [CGFloat] = [8, 15, 22, 11, 25, 17, 9, 19, 13, 24, 7, 16]

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.content))
        layout {
            Canvas { context, size in
                context.scaleBy(x: size.width / 156, y: size.height / 52)
                for bar in 0..<20 {
                    let half = Self.heights[bar * 5 % 12]
                    context.block(
                        CGRect(x: CGFloat(bar) * 8, y: 26 - half, width: 4, height: half * 2), radius: 2, Palette.fg)
                }
            }
            .frame(width: Metrics.Settings.wordWave.width, height: Metrics.Settings.wordWave.height)
            Glyph(.fold, size: Metrics.Spacing.l).foregroundStyle(Palette.faint).rotationEffect(.degrees(90))
            Text(word ?? "…").font(.settingsFigure).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(word.map { "Life hears it, and writes \($0)." } ?? "Life hears it, and writes your word.")
    }
}

private struct WordChip: View {
    let word: String
    let remove: () -> Void

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            Text(word).font(.titleLight).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
                .padding(.leading, Metrics.Spacing.l)
            Button(action: remove) {
                Glyph(.close, size: Metrics.Spacing.l).foregroundStyle(Palette.muted)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove: \(word)")
        }
        .pillFill(Palette.tint)
    }
}

#if DEBUG
    #Preview("Custom words") {
        CustomWordsSheet { /* made up */  }.areaPreview(["vocabulary": #"["Oakridge","Nok","Bellweather"]"#])
    }
    #Preview("Custom words, none, dark") {
        CustomWordsSheet { /* made up */  }.areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Custom words, unknown") { CustomWordsSheet { /* made up */  }.areaPreview(unknown: ["vocabulary"]) }
    #Preview("Custom words, nothing read") { CustomWordsSheet { /* made up */  }.areaPreview(isRead: false) }
    #Preview("Custom words, largest text") {
        CustomWordsSheet { /* made up */  }.areaPreview(["vocabulary": #"["Oakridge","Bellweather Primary"]"#])
            .dynamicTypeSize(.accessibility5)
    }
#endif
