import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Search's page over its field: before he types, what he opened and searched last; then what was found, by kind, three
/// rows each. A late answer only adds: under its kind's rows, or as a kind under those shown.
struct SearchList: View {
    let words: String
    /// Words are in the field: what stands before a search is for an empty one.
    let isTyping: Bool
    /// The one kind he keeps on screen; nil: all of them.
    @Binding var kept: SearchKind?
    let search: SearchStore
    /// What he opened and searched last, without what he hid since.
    let opened: [SearchRecents.Opened]
    let searched: [String]
    let note: (String, SearchFind?) -> Void
    let clearHistory: () -> Void
    let openTurn: (Int, Date?) -> Void
    let pick: (String) -> Void
    let retry: () -> Void

    @Environment(LifeReachability.self) private var reachability
    @Environment(Toasts.self) private var toasts
    @Environment(MessagingStore.self) private var messaging
    @Environment(LifeThread.self) private var thread
    @Environment(PartyBook.self) private var parties
    @Environment(ThreadRequests.self) private var cards
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    @State private var zoomScope = UUID()
    /// Everyone in his life by ref, laid out once a read, never once a redraw.
    @State private var party: [String: Party] = [:]

    private var board: SearchBoard { search.board }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                let codes = messaging.codes.matching(search.query)
                if kept == nil && !codes.isEmpty {
                    heading("Codes and passwords") { EmptyView() }
                    ForEach(codes) { CodeRevealRow(item: $0, inline: true) }
                }
                if words.isEmpty {
                    if !isTyping { before }
                } else {
                    found
                }
            }
            // The rows alone: the room the chips take over them is there at once, so no row slides as it fades in.
            .motion(Motion.standard, value: search.arrivals)
            .padding(.horizontal, Metrics.Spacing.l)
            // The one toast that stays, his computer out of reach, never covers the first heading.
            .padding(.top, toasts.stack.holds(.connection) ? Metrics.tapTarget : Metrics.Spacing.zero)
            .padding(.bottom, Metrics.Spacing.xl)
            .readingWidth()
        }
        .scrollDismissesKeyboard(.immediately)
        .overlay { if messaging.codes.matching(search.query).isEmpty { middle } }
        .onChange(of: words) { kept = nil }
        .onChange(of: people.value, initial: true) {
            party = Dictionary(
                (people.value?.people ?? []).map { ($0.party.ref, $0.party) }, uniquingKeysWith: { first, _ in first })
        }
        .task(id: Faces(words: words, arrivals: search.arrivals, people: party.count, opened: opened.count)) {
            let refs = words.isEmpty ? opened.map(\.opens.personRef) : board.finds.map(\.personRef)
            await parties.pictures.want(refs.compactMap { $0.flatMap { party[$0]?.picture?.id } })
        }
    }

    /// What changes the faces its rows show.
    private struct Faces: Equatable {
        let words: String
        let arrivals, people, opened: Int
    }

    // MARK: Before he types

    @ViewBuilder private var before: some View {
        if !opened.isEmpty {
            heading("Opened last") { clear }
            ForEach(opened) { item in
                let source = zoomID(zoomScope, "last \(item.id)")
                SearchRow(
                    title: item.title, detail: item.opens.personRef.flatMap { party[$0]?.line } ?? item.kind.one,
                    tokens: [], zoom: source, mark: Self.mark, isSelected: isOpen(item.opens)
                ) {
                    open(item.opens, title: item.title, zoom: source)
                } leading: {
                    mark(of: item.kind, personRef: item.opens.personRef, who: item.title)
                        .accessibilityHidden(true)
                }
            }
        }
        if !searched.isEmpty {
            heading("Searched last") { if opened.isEmpty { clear } }
            ForEach(searched, id: \.self) { said in
                line(said, mark: .search, ink: Palette.fg) { pick(said) }
            }
        }
    }

    private var clear: some View {
        headingButton("Clear") { Motion.animate { clearHistory() } }
            .accessibilityLabel("Clear what you opened and searched last")
    }

    // MARK: Found

    @ViewBuilder private var found: some View {
        if !board.finds.isEmpty {
            let one = board.sections.first { $0.kind == kept }
            ForEach(one.map { [$0] } ?? board.sections) { section in
                heading(section.kind.heading) {
                    if one == nil, section.hasMore {
                        headingButton("All \(section.finds.count)") { kept = section.kind }
                    }
                }
                ForEach(one == nil ? section.rows : section.finds[...]) { find in
                    row(find).transition(Self.joins)
                }
            }
            foot
        }
    }

    private func row(_ find: SearchFind) -> some View {
        let source = zoomID(zoomScope, "\(find.kind) \(find.id)")
        let detail = [find.kind == .mail ? find.who : nil, find.detail.isEmpty ? nil : find.detail]
            .compactMap(\.self).joined(separator: ": ")
        return SearchRow(
            title: find.title,
            time: find.at.map { chatRowTimeOf($0, now: messaging.list.now, calendar: .autoupdatingCurrent) },
            detail: detail.isEmpty && find.isClosed ? "Closed" : detail,
            tokens: board.ink, zoom: source, mark: Self.mark, isSelected: isOpen(find.opens)
        ) {
            note(words, find)
            open(find.opens, title: find.title, at: find.at, zoom: source)
        } leading: {
            // The row already says who.
            mark(of: find.kind, personRef: find.personRef, who: find.who)
                .accessibilityHidden(true)
        }
    }

    /// Under everything, so its coming and going moves nothing.
    @ViewBuilder private var foot: some View {
        if !board.isSettled {
            HStack(spacing: Metrics.Spacing.m) {
                Spinner(size: .small).foregroundStyle(Palette.muted).frame(width: Self.mark)
                Text(
                    board.pending == [.deep] && board.directory != .awaited
                        ? "Still looking in recordings" : "Still looking"
                )
                .font(.body15).foregroundStyle(Palette.muted)
            }
            .frame(minHeight: Metrics.tapTarget)
            .accessibilityElement(children: .combine)
        } else if isPhoneAlone {
            SettingsAside(text: "Only results from this \(DestinationCopy.device).")
            if !reachability.isOutOfReach { tryAgain.frame(maxWidth: .infinity) }
        } else {
            if !board.isWhole {
                SettingsAside(text: missed)
                if !reachability.isOutOfReach { tryAgain.frame(maxWidth: .infinity) }
            }
            ends.padding(.top, Metrics.Spacing.l)
        }
    }

    /// Whatever a word can't find, Life can; and his chats keep their own search.
    @ViewBuilder private var ends: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            line("Ask Life “\(words)”", mark: .life, ink: Palette.ai) {
                note(words, nil)
                door.closeAll(in: .life, animated: false)
                thread.ask(words, screen: MainSessionScreen(tab: "life"), input: .typed)
            }
            .disabled(reachability.isOutOfReach)
            .accessibilityIdentifier(AID.searchAskLife)
            line("Search your chats for “\(words)”", mark: .chat, ink: Palette.fg) {
                note(words, nil)
                door.searchChats(for: words)
            }
        }
    }

    // MARK: With no row to show

    @ViewBuilder private var middle: some View {
        if words.isEmpty, isTyping {
            EmptyView()
        } else if words.isEmpty ? opened.isEmpty && searched.isEmpty : board.tokens.isEmpty {
            statement(
                "Search your life",
                "People, projects, matters, mail, notes, photos and what was said out loud.")
        } else if words.isEmpty {
            EmptyView()
        } else if board.finds.isEmpty {
            if !board.isSettled {
                Spinner(size: .regular).foregroundStyle(Palette.muted).accessibilityLabel("Searching")
                    .transition(Self.arrival)
            } else if board.isWhole {
                nothing("Nothing found", "Not in your mail, notes, photos or recordings.")
            } else if isPhoneAlone {
                VStack(spacing: Metrics.Spacing.xl) {
                    statement("Nothing on this \(DestinationCopy.device)", "Your computer gave no answer.")
                    if !reachability.isOutOfReach { tryAgain }
                }
            } else {
                nothing("Couldn’t look everywhere", missed, canRetry: !reachability.isOutOfReach)
            }
        }
    }

    private func nothing(_ title: String, _ detail: String, canRetry: Bool = false) -> some View {
        VStack(spacing: Metrics.Spacing.xl) {
            statement(title, detail)
            if canRetry { tryAgain }
            ends.fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, Metrics.Spacing.l)
    }

    private func statement(_ title: String, _ detail: String) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            Text(title).font(.settingsTitle).foregroundStyle(Palette.fg)
            Text(detail).font(.body15).foregroundStyle(Palette.muted)
                .frame(maxWidth: Metrics.Search.sentence)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, Metrics.gutter)
        .accessibilityElement(children: .combine)
        // A row may be arriving under it: it never takes that row's tap.
        .allowsHitTesting(false)
        .transition(Self.arrival)
    }

    private var tryAgain: some View { Button("Try again", action: retry).buttonStyle(.pill(.quiet)) }

    /// The computer answered nothing, and this phone had all it holds to look in.
    private var isPhoneAlone: Bool { board.isPhoneOnly && board.directory == .here }

    /// Where a read gave no answer, and what Life says it could not look in.
    private var missed: String {
        var places: [String] = []
        if board.directory == .missing { places.append("people") }
        if board.failed.contains(.fast) { places += ["matters", "projects", "your screen"] }
        if !board.failed.isDisjoint(with: [.memory, .meaning]) { places += ["mail", "notes", "photos"] }
        if board.failed.contains(.deep) { places.append("recordings") }
        let named = places.isEmpty ? [] : ["No answer from \(places.formatted(.list(type: .and)))."]
        return (named + board.notices).joined(separator: " ")
    }

    // MARK: Opening

    private func isOpen(_ opens: SearchFind.Opens) -> Bool {
        guard let shown = door.path(of: .search).first?.what else { return false }
        switch (opens, shown) {
        case (.matter(let id), .matter(let presentation)): return presentation.matterId == id
        case (.person(let ref), .profile(let presentation)): return presentation.ref == ref
        case (.project(let id), .project(let presentation)): return presentation.projectID == id
        case (.evidence(let ref), .ask(let presentation)):
            if case .evidence(let openRef, _, _) = presentation.kind { return openRef == ref }
            return false
        default: return false
        }
    }

    private func open(_ opens: SearchFind.Opens, title: String, at: Date? = nil, zoom source: String) {
        door.prepareListSelection()
        switch opens {
        case .matter(let id):
            door.open(
                .matter(
                    MatterPresentation(
                        matterId: id, title: title, origin: reachability.pairedOrigin?.absoluteString,
                        client: reachability.pairedClientID, pairing: cards.pairing)),
                zoom: .from(source))
        case .person(let ref):
            door.open(.profile(ProfilePresentation(ref: ref, name: title)), zoom: .from(source))
        case .project(let id):
            door.open(.project(ProjectPresentation(projectID: id, name: title)), zoom: .from(source))
        case .setting(let id):
            guard
                let item = SettingsFind.all(in: settings.value, includesDeveloper: true)
                    .first(where: { $0.searchID == id })
            else { return }
            door.openSettings(item, in: settings.value, zoom: .from(source))
        case .turn(let entry, let local):
            door.closeAll(in: .life, animated: false)
            if let entry {
                openTurn(entry, at)
            } else if let local {
                thread.scroll.go(.entry(local))
            }
        case .evidence(let ref):
            door.open(.ask(.evidence(ref)), zoom: .from(source))
        }
    }

    // MARK: Parts

    /// What arrives fades in; what gives way goes at once, never ghosting over what takes its place.
    private static let arrival = AnyTransition.asymmetric(insertion: Motion.fade, removal: .identity)
    /// A row eases in with a late answer alone (`search.arrivals`): one his typing brings is there at once, never blinking.
    private static let joins = AnyTransition.asymmetric(insertion: .opacity, removal: .identity)
    private static let mark = Metrics.tapTarget

    @ViewBuilder private func mark(
        of kind: SearchKind, personRef: String?, who: String?
    ) -> some View {
        let known = personRef.flatMap { party[$0] }
        if kind == .people || (kind == .mail && who != nil) {
            let name = known?.name ?? who.map { String($0.trimmingPrefix("To ")) } ?? ""
            let face = known.map { ChatFace($0) } ?? ChatFace(name: name, kind: .person)
            face.drawn(size: Self.mark)
                .overlay(alignment: .bottomTrailing) {
                    if kind == .mail {
                        NetworkMark(network: "mail", size: Metrics.Chat.badge)
                            .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
                    }
                }
        } else {
            SearchMark(mark: kind.mark, size: Self.mark)
        }
    }

    private func heading(_ title: String, @ViewBuilder trailing: () -> some View) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).font(.lineStrong).foregroundStyle(Palette.muted).accessibilityAddTraits(.isHeader)
            Spacer()
            trailing()
        }
        .frame(minHeight: Metrics.tapTarget, alignment: .bottom)
        .padding(.bottom, Metrics.Spacing.xs)
    }

    private func headingButton(_ title: String, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            Text(title).font(.line).monospacedDigit().foregroundStyle(Palette.muted)
                .padding(.leading, Metrics.Spacing.xl).padding(.vertical, Metrics.Spacing.m)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, -Metrics.Spacing.m)
    }

    private func line(_ title: String, mark: Glyph.Mark, ink: Color, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(mark, size: Metrics.Search.lineGlyph).foregroundStyle(ink == Palette.fg ? Palette.muted : ink)
                    .frame(width: Self.mark)
                Text(title).font(.titleLight).foregroundStyle(ink).accessibleLineLimit()
                Spacer(minLength: Metrics.Spacing.zero)
            }
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .pointerRow()
    }
}

/// The kinds found, over the list where Messaging has its networks: one keeps that kind alone, All brings the rest back.
struct SearchChips: View {
    let kinds: [SearchKind]
    let kept: SearchKind?
    let keep: (SearchKind?) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            GlassEffectContainer(spacing: Metrics.Spacing.zero) {
                HStack(spacing: Metrics.Spacing.s) {
                    chip("All", nil)
                    ForEach(kinds, id: \.self) { chip($0.heading, $0) }
                }
            }
        }
        .contentMargins(.horizontal, Metrics.Spacing.l, for: .scrollContent)
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        // A sideways scroll reaches past the safe area by itself: never under the Duo's clock and rail.
        .chipScrollFade(phoneMask: true)
    }

    private func chip(_ title: String, _ kind: SearchKind?) -> some View {
        let isOn = kind == kept
        return Button {
            keep(kind)
        } label: {
            Text(title).font(.lineStrong).accessibleLineLimit()
                .foregroundStyle(isOn ? Palette.on : Palette.fg)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.Search.chip)
                .filterSurface(isOn: isOn, in: .capsule)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

extension SearchKind {
    var heading: String {
        switch self {
        case .people: "People"
        case .matters: "Matters"
        case .projects: "Projects"
        case .settings: "Settings"
        case .askedLife: "Asked Life"
        case .screen: "On your screen"
        case .mail: "Mail"
        case .notes: "Notes"
        case .photos: "Photos"
        case .saidAloud: "Said aloud"
        }
    }

    /// One of them, under its name in "Opened last".
    fileprivate var one: String {
        switch self {
        case .people: "Person"
        case .matters: "Matter"
        case .projects: "Project"
        case .settings: "Setting"
        default: heading
        }
    }

    fileprivate var mark: Glyph.Mark {
        switch self {
        case .people: .person
        case .matters: .bubble
        case .projects: .archive
        case .settings: .settings
        case .askedLife: .life
        case .screen: .computer
        case .mail: .mail
        case .notes: .doc
        case .photos: .photo
        case .saidAloud: .wave
        }
    }
}

extension SearchFind.Opens {
    fileprivate var personRef: String? { if case .person(let ref) = self { ref } else { nil } }
}
