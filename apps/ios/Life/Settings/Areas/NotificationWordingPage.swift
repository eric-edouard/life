import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How each kind of notification reads, rewritten on the lock screen itself.
struct NotificationWordingPage: View {
    @Environment(LifeStore.self) private var life

    var body: some View {
        NotificationWordingContent().task { await life.refreshSettings() }
    }
}

/// The notification he is rewriting and its words so far.
private struct WordingEdit: Equatable {
    let kind: WordingKind
    var title: String
    var text: String

    init(_ kind: WordingKind, in value: SettingValue?) {
        self.kind = kind
        (title, text) = (kind.own(.title, in: value), kind.own(.text, in: value))
    }
}

private struct NotificationWordingContent: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(Toasts.self) private var toasts
    @State private var edit: WordingEdit?
    @State private var failure: String?
    @State private var isSaving = false
    /// A save can still be refused after he has left the page.
    @State private var hasLeft = false
    /// The open notification's height: another line in a field brings it back into view.
    @State private var height: CGFloat = 0
    /// The kind opened as the page appears: a preview's.
    var opens: String?

    private var setting: Setting? { settings.value?.setting(SettingsMap.notificationWording) }

    var body: some View {
        let setting = setting
        let isKnown = setting?.isUnavailable == false
        ScrollViewReader { page in
            PicturePage(title: "Notification wording", subtitle: isKnown ? "Tap one to rewrite it." : nil) {
                if settings.value == nil {
                    ReadWait(state: settings[""])
                } else if !isKnown {
                    Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
                } else {
                    lockScreen(WordingKind.all(in: setting), value: setting?.value)
                    Text("Default: Usual wording").font(.line).foregroundStyle(Palette.muted)
                        .padding(.top, Metrics.Spacing.l)
                }
            } choices: {
                EmptyView()
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: edit?.kind.id) { show(in: page) }
            .onChange(of: height) { show(in: page) }
            // The room over the keyboard is known only once it is up.
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                show(in: page)
            }
        }
        .onDisappear(perform: keepOnLeaving)
        .onAppear {
            hasLeft = false
            if let opens, let kind = WordingKind.all(in: setting).first(where: { $0.id == opens }) { start(kind) }
        }
    }

    private func lockScreen(_ kinds: [WordingKind], value: SettingValue?) -> some View {
        PhoneTopPicture(top: Metrics.Settings.lockTop + Metrics.Spacing.compact) {
            VStack(spacing: Metrics.Spacing.s) {
                ForEach(kinds) { kind in
                    ZStack(alignment: .top) {
                        if let edit, edit.kind.id == kind.id {
                            WordingCard(
                                edit: words(over: edit), failure: failure,
                                isSaving: isSaving, hasOwn: kind.hasOwn(in: value),
                                useUsual: { save(title: "", text: "", of: kind) { close() } },
                                done: { keep { close() } }
                            )
                            .onGeometryChange(for: CGFloat.self) {
                                $0.size.height
                            } action: {
                                height = $0
                            }
                            .appears(Motion.fade)
                        } else {
                            WordingNotice(kind: kind, value: value) { open(kind) }
                                .opacity(edit == nil ? 1 : Metrics.Opacity.faded)
                                .disabled(isSaving)
                                .appears(Motion.fade)
                        }
                    }
                    .id(kind.id)
                }
            }
            .padding(.horizontal, Metrics.Spacing.s)
        }
    }

    /// The open one's words. A late write from a card already closed never opens it again.
    private func words(over shown: WordingEdit) -> Binding<WordingEdit> {
        Binding(
            get: { edit?.kind.id == shown.kind.id ? edit ?? shown : shown },
            set: { if edit?.kind.id == shown.kind.id { edit = $0 } })
    }

    /// Clear of the bar and of the keyboard.
    private func show(in page: ScrollViewProxy) {
        guard let edit else { return }
        Motion.animate(Motion.keyboard) { page.scrollTo(edit.kind.id, anchor: .center) }
    }

    /// Another one while one is open: that one's words are kept first, and it stays open when they can't be.
    private func open(_ kind: WordingKind) {
        if edit == nil { start(kind) } else { keep { start(kind) } }
    }

    private func start(_ kind: WordingKind) {
        failure = nil
        Motion.animate(Motion.morph) { edit = WordingEdit(kind, in: setting?.value) }
    }

    private func close() { Motion.animate(Motion.morph) { edit = nil } }

    private func keep(then next: @escaping () -> Void) {
        guard let edit else { return }
        save(title: edit.title, text: edit.text, of: edit.kind, then: next)
    }

    /// Leaving the page keeps the open one's words, as a tap on another one does; the page gone, a toast says why not.
    private func keepOnLeaving() {
        hasLeft = true
        guard let edit, let setting, !isSaving else { return }
        let own = edit.kind.value(title: edit.title, text: edit.text)
        guard setting.value.with(part: edit.kind.id, own) != setting.value else { return }
        let isTooLong = WordingKind.isTooLong(edit.title) || WordingKind.isTooLong(edit.text)
        Task {
            let why =
                isTooLong
                ? Self.tooLong
                : await life.changeSetting(setting, confirmed: true) { $0.with(part: edit.kind.id, own) }.refusal
            if let why { tell(why, of: edit.kind) }
        }
    }

    private func tell(_ why: String, of kind: WordingKind) {
        toasts.post(
            Toast(mark: .alert, title: "\(kind.name) not saved", detail: why),
            about: .notice("notificationWording"), stay: .seconds(5))
    }

    private static let tooLong = "\(WordingKind.longest) letters is the most."

    /// Life keeps every kind's words as one value: only this kind's change here.
    private func save(title: String, text: String, of kind: WordingKind, then next: @escaping () -> Void) {
        guard let setting, !isSaving else { return }
        guard !WordingKind.isTooLong(title), !WordingKind.isTooLong(text) else {
            failure = Self.tooLong
            return
        }
        let own = kind.value(title: title, text: text)
        guard setting.value.with(part: kind.id, own) != setting.value else {
            next()
            return
        }
        (isSaving, failure) = (true, nil)
        Task {
            // Done, Usual or a tap on the next one is his yes.
            let save = await life.changeSetting(setting, confirmed: true) { $0.with(part: kind.id, own) }
            (failure, isSaving) = (save.refusal, false)
            // Refused once he had left: the card that would say so is gone.
            if hasLeft, let why = save.refusal { tell(why, of: kind) }
            if save == .saved { next() }
        }
    }
}

/// Life's mark on a notification.
private struct NoticeMark: View {
    var body: some View {
        Glyph(.life, size: Metrics.Settings.noticeMark * 0.54).foregroundStyle(Palette.on)
            .frame(width: Metrics.Settings.noticeMark, height: Metrics.Settings.noticeMark)
            .background(Palette.fg, in: .rect(cornerRadius: Metrics.Settings.noticeMarkRadius))
            .accessibilityHidden(true)
    }
}

extension View {
    /// A notification's own shape on the lock screen.
    fileprivate func notice(_ fill: Color) -> some View {
        padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.row)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
            .background(fill, in: .rect(cornerRadius: Metrics.Settings.noticeRadius))
    }
}

/// One notification as his lock screen shows it, its kind beside its title.
private struct WordingNotice: View {
    let kind: WordingKind
    let value: SettingValue?
    let open: () -> Void

    var body: some View {
        let title = kind.shown(.title, in: value)
        let text = kind.shown(.text, in: value)
        let name = Text(kind.name).font(.line).foregroundStyle(Palette.muted)
        let head = Text(title ?? "Usual title").font(.bodyStrong).foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, alignment: .leading)
        Button(action: open) {
            HStack(alignment: .top, spacing: Metrics.Spacing.row) {
                NoticeMark()
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    // Beside the title while both fit on one line, else over it.
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.row) {
                            head
                            name
                        }
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                            name
                            head
                        }
                    }
                    if kind.hasText { Text(text ?? "Usual text").font(.body15).foregroundStyle(Palette.fg) }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            }
            .notice(Palette.tint)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityLabel([kind.name, title, text].compactMap(\.self).joined(separator: ". "))
        .accessibilityHint("Rewrites it")
    }
}

/// The notification he is rewriting, in its place: its words as fields, the usual ones showing where he wrote none.
private struct WordingCard: View {
    @Binding var edit: WordingEdit
    let failure: String?
    let isSaving: Bool
    let hasOwn: Bool
    let useUsual: () -> Void
    let done: () -> Void

    @State private var titleRun = FieldDictationRun()
    @State private var textRun = FieldDictationRun()
    /// The field he was in last: where the usual text goes.
    @State private var part: WordingKind.Part?
    @FocusState private var isInTitle: Bool
    @FocusState private var isInText: Bool

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.row) {
            NoticeMark()
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                field("Title", .title, words: $edit.title, focused: $isInTitle, run: titleRun).font(.bodyStrong)
                if edit.kind.hasText {
                    field("Text", .text, words: $edit.text, focused: $isInText, run: textRun).font(.body15)
                }
                if let failure {
                    Text(failure).font(.line).foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                }
                keys
                Text("\(WordingKind.original) stands for the usual text, so new details still come through.")
                    .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
        .notice(Palette.raised)
        .disabled(isSaving)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(edit.kind.name)
        .onChange(of: isInTitle) { if isInTitle { part = .title } }
        .onChange(of: isInText) { if isInText { part = .text } }
        .onAppear { focus(on: edit.kind.hasText ? .text : .title) }
    }

    private func field(
        _ label: String, _ part: WordingKind.Part, words: Binding<String>, focused: FocusState<Bool>.Binding,
        run: FieldDictationRun
    ) -> some View {
        DictationField(
            prompt: edit.kind.usual(part) ?? "Usual \(label.lowercased())", label: label, text: words, axis: .vertical,
            focused: focused, heldRun: run
        )
        .foregroundStyle(Palette.fg)
        .padding(.leading, Metrics.Spacing.row).padding(.trailing, Metrics.Spacing.xs)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Settings.noticeField))
    }

    /// On one line while they fit: his large text, or Usual beside the others, takes two, then one each.
    private var keys: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.compact) {
                insertKey
                usualKey
                Spacer(minLength: Metrics.Spacing.zero)
                doneKey
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                insertKey
                HStack(spacing: Metrics.Spacing.compact) {
                    usualKey
                    Spacer(minLength: Metrics.Spacing.zero)
                    doneKey
                }
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                insertKey
                usualKey
                doneKey
            }
        }
    }

    private var insertKey: some View {
        Button("Insert usual text", action: insert)
            .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
    }

    @ViewBuilder private var usualKey: some View {
        if hasOwn {
            Button("Usual", action: useUsual)
                .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                .accessibilityLabel("Use usual text")
                .accessibilityIdentifier(AID.wordsRemove)
        }
    }

    private var doneKey: some View {
        Button("Done", action: done)
            .buttonStyle(.pill(.filled, size: .compact, isBusy: isSaving, isCompactWidth: true))
            .accessibilityIdentifier(AID.wordsSave)
    }

    private func insert() {
        let part = part ?? (edit.kind.hasText ? .text : .title)
        switch part {
        case .title: titleRun.insert(WordingKind.original, in: $edit.title)
        case .text: textRun.insert(WordingKind.original, in: $edit.text)
        }
        focus(on: part)
    }

    private func focus(on part: WordingKind.Part) {
        switch part {
        case .title: isInTitle = true
        case .text: isInText = true
        }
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
    #Preview("Notification wording, not read yet") { NotificationWordingContent().areaPreview(isRead: false) }
    #Preview("Rewriting an appointment") { NotificationWordingContent(opens: "calendar").areaPreview() }
    #Preview("Rewriting his own title, dark") {
        NotificationWordingContent(opens: "draftReady")
            .areaPreview(["phone.notificationWording": #"{"draftReady":{"title":"{original} for you"}}"#])
            .preferredColorScheme(.dark)
    }
    #Preview("Rewriting, largest text") {
        NotificationWordingContent(opens: "calendar").areaPreview().dynamicTypeSize(.accessibility5)
    }
#endif
