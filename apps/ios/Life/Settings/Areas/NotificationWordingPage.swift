import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One kind of notification he can reword: its name and its usual words, with made-up content where Life fills it in.
struct WordingKind: Identifiable {
    let id: String
    let name: String
    let usualTitle: String?
    let usualText: String?
    /// Life takes a text for it, not only a title.
    let hasText: Bool

    private static let usual: [String: (name: String, title: String, text: String?)] = [
        "answer": ("Answer ready", "Life", "Your train leaves at 14:10"),
        "calendar": ("Appointment", "Soon", "Dentist at 15:00"),
        "exactAlert": ("Reminder at a set time", "Reminder", "Take the bread out"),
        "failure": ("Something failed", "Life", "That didn’t work. Open Life to try again"),
        "heard": ("“Hey Life” heard you", "Life", "Working on it"),
        "requestPreviewUnavailable": ("Request without a preview", "Life", "Something needs your answer"),
        "voiceWaiting": ("Recordings waiting", "Pendant", "Open Life to upload your recordings"),
        "draftReady": ("Draft ready", "A reply is ready", nil),
    ]

    /// The kinds Life takes, in its order; one this app doesn't know keeps Life's name for it.
    static func all(in setting: Setting?) -> [WordingKind] {
        guard case .object(let fields) = setting?.editor else { return [] }
        return fields.map { field in
            let parts = if case .object(let parts) = field.editor { parts.map(\.key) } else { [String]() }
            let usual = Self.usual[field.key]
            return WordingKind(
                id: field.key, name: usual?.name ?? field.label, usualTitle: usual?.title, usualText: usual?.text,
                hasText: parts.contains("body"))
        }
    }

    /// His own words for one part of it, as he wrote them.
    func own(_ part: String, in value: SettingValue?) -> String {
        guard case .record(let kinds) = value, case .record(let parts) = kinds[id] else { return "" }
        return parts[part]?.text ?? ""
    }
}

/// `own` as the notification shows it: the usual words where he wrote none, or where he asked for them.
private func wording(_ own: String, usual: String?) -> String? {
    let said = own.trimmingCharacters(in: .whitespacesAndNewlines)
    return said.isEmpty ? usual : said.replacingOccurrences(of: "{original}", with: usual ?? "")
}

/// How each kind of notification reads.
struct NotificationWordingPage: View {
    @Environment(LifeStore.self) private var life

    var body: some View {
        NotificationWordingContent().task { await life.refreshSettings() }
    }
}

private struct NotificationWordingContent: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let setting = settings.value?.setting(SettingsMap.notificationWording)
        SettingsPageScaffold(
            title: "Notification wording", question: "How should notifications read?", ask: .interruptions
        ) {
            if settings.value == nil {
                ReadWait(state: settings[""])
            } else if setting?.isUnavailable != false {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ForEach(WordingKind.all(in: setting)) { kind in
                    SettingsRowButton(title: kind.name, detail: detail(kind, in: setting?.value)) {
                        door.open(.notificationWording(kind))
                    }
                }
                Text("Default: Usual wording").font(.line).foregroundStyle(Palette.muted)
                    .padding(.top, Metrics.Spacing.l)
            }
        }
    }

    private func detail(_ kind: WordingKind, in value: SettingValue?) -> String? {
        let parts = [
            wording(kind.own("title", in: value), usual: kind.usualTitle),
            kind.hasText ? wording(kind.own("body", in: value), usual: kind.usualText) : nil,
        ].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: ": ")
    }
}

/// One kind's words, over the page: how it reads with them, then the words.
struct NotificationWordingSheet: View {
    let kind: WordingKind
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var title: String?
    @State private var text: String?
    @State private var failure: String?
    @State private var isSaving = false

    private static let longest = 240

    var body: some View {
        let setting = settings.value?.setting(SettingsMap.notificationWording)
        let ownTitle = title ?? kind.own("title", in: setting?.value)
        let ownText = text ?? kind.own("body", in: setting?.value)
        let hasOwn = !(kind.own("title", in: setting?.value) + kind.own("body", in: setting?.value)).isEmpty
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            let shownTitle = wording(ownTitle, usual: kind.usualTitle)
            let shownText = kind.hasText ? wording(ownText, usual: kind.usualText) : nil
            if shownTitle != nil || shownText != nil {
                ExampleFigure(
                    caption: "Example", spoken: [shownTitle, shownText].compactMap(\.self).joined(separator: ". ")
                ) {
                    NotificationPicture(title: shownTitle, text: shownText)
                }
            }
            field("Title", usual: kind.usualTitle, words: Binding(get: { ownTitle }, set: { title = $0 }), lines: 1)
            if kind.hasText {
                field("Text", usual: kind.usualText, words: Binding(get: { ownText }, set: { text = $0 }), lines: 2)
            }
            Text("Write {original} where the usual text should go. Empty means the usual text.")
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        .disabled(isSaving)
        .sheetScroll {
            SheetHeader(title: kind.name, close: close)
        } buttons: {
            VStack(spacing: Metrics.Spacing.s) {
                Button("Save") { save(title: ownTitle, text: ownText, to: setting) }
                    .buttonStyle(.pill(.filled, isBusy: isSaving))
                    .accessibilityIdentifier(AID.wordsSave)
                if hasOwn {
                    Button("Use usual text") { save(title: "", text: "", to: setting) }
                        .buttonStyle(.pill(.quiet)).disabled(isSaving)
                        .accessibilityIdentifier(AID.wordsRemove)
                }
            }
            .disabled(life.isOutOfReach || setting?.isUnavailable != false)
        }
        .fittedSheet()
    }

    private func field(_ label: String, usual: String?, words: Binding<String>, lines: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(label).font(.line).foregroundStyle(Palette.muted)
            DictationField(
                prompt: usual.map { "Usual: \($0)" } ?? "Usual text", label: label, text: words, axis: .vertical
            )
            .font(.titleLight).foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.askPill + (lines - 1) * Metrics.Spacing.xl, alignment: .topLeading)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
        }
    }

    /// Life keeps every kind's words as one value: only this kind's change here.
    private func save(title: String, text: String, to setting: Setting?) {
        guard let setting, !isSaving else { return }
        let parts = [("title", title), ("body", kind.hasText ? text : "")].compactMap {
            part, words -> (String, SettingValue)? in
            let said = words.trimmingCharacters(in: .whitespacesAndNewlines)
            return said.isEmpty ? nil : (part, .string(said))
        }
        guard !parts.contains(where: { ($0.1.text?.utf16.count ?? 0) > Self.longest }) else {
            failure = "\(Self.longest) letters is the most."
            return
        }
        var kinds = if case .record(let kinds) = setting.value { kinds } else { [String: SettingValue]() }
        kinds[kind.id] = parts.isEmpty ? nil : .record(Dictionary(uniqueKeysWithValues: parts))
        guard .record(kinds) != setting.value else {
            close()
            return
        }
        (isSaving, failure) = (true, nil)
        Task {
            // Save, or Use usual text, is his yes.
            failure = await life.changeSetting(setting, to: .record(kinds), confirmed: true)
            isSaving = false
            if failure == nil { close() }
        }
    }
}

/// A notification as his lock screen shows it.
private struct NotificationPicture: View {
    let title: String?
    let text: String?

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.life, size: Metrics.Settings.bannerMark * 0.62).foregroundStyle(Palette.on)
                .frame(width: Metrics.Settings.bannerMark, height: Metrics.Settings.bannerMark)
                .background(Palette.fg, in: .rect(cornerRadius: Metrics.Settings.bannerMarkRadius))
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if let title { Text(title).font(.lineStrong).foregroundStyle(Palette.fg) }
                if let text { Text(text).font(.line).foregroundStyle(Palette.muted) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
        .frame(minHeight: Metrics.Settings.banner)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Settings.bannerRadius))
    }
}

#if DEBUG
    #Preview("Notification wording") { NotificationWordingContent().areaPreview() }
    #Preview("Notification wording, his own, dark") {
        NotificationWordingContent().areaPreview([
            "phone.notificationWording":
                #"{"answer":{"title":"Here you go","body":"{original}, and take an umbrella because the forecast says rain all afternoon"}}"#
        ]).preferredColorScheme(.dark)
    }
    #Preview("Notification wording, unknown") {
        NotificationWordingContent().areaPreview(unknown: ["phone.notificationWording"])
    }
    #Preview("Answer ready") {
        NotificationWordingSheet(
            kind: WordingKind(
                id: "answer", name: "Answer ready", usualTitle: "Life", usualText: "Your train leaves at 14:10",
                hasText: true)
        ) { /* made up */  }
        .areaPreview()
    }
    #Preview("Draft ready, his own, dark") {
        NotificationWordingSheet(
            kind: WordingKind(
                id: "draftReady", name: "Draft ready", usualTitle: "A reply is ready", usualText: nil, hasText: false)
        ) { /* made up */  }
        .areaPreview(["phone.notificationWording": #"{"draftReady":{"title":"{original} for you"}}"#])
        .preferredColorScheme(.dark)
    }
#endif
