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
    let pick: (String) -> Void
    let retry: () -> Void

    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(MessagingStore.self) private var messaging
    @Environment(LifeThread.self) private var thread
    @Environment(PartyBook.self) private var parties
    @Environment(ThreadRequests.self) private var cards
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    /// The one kind he keeps on screen; nil: all of them.
    @State private var kept: SearchKind?
    @State private var zoomScope = UUID()

    private var board: SearchBoard { life.search.board }

    var body: some View {
        let party = Dictionary(
            (people.value?.people ?? []).map { ($0.party.ref, $0.party) }, uniquingKeysWith: { first, _ in first })
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if words.isEmpty {
                    before(party)
                } else {
                    found(party)
                }
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.bottom, Metrics.Spacing.xl)
        }
        .scrollDismissesKeyboard(.immediately)
        .overlay { middle }
        .motion(Motion.standard, value: life.search.arrivals)
        .onChange(of: words) { kept = nil }
        .task(id: pictures(party)) { await parties.pictures.want(pictures(party)) }
    }

    private func pictures(_ party: [String: Party]) -> [String] {
        let refs = words.isEmpty ? opened.map(\.opens.personRef) : board.finds.map(\.personRef)
        return refs.compactMap { $0.flatMap { party[$0]?.picture?.id } }
    }

    // MARK: Before he types

    /// What he hid since is never named again.
    private var opened: [SearchRecents.Opened] {
        life.searchRecents.opened.filter {
            switch $0.opens {
            case .person(let ref): !life.isPersonHiddenInLife(ref)
            case .matter(let id): !life.isMatterHiddenInLife(id)
            default: true
            }
        }
    }

    @ViewBuilder private func before(_ party: [String: Party]) -> some View {
        let searched = life.searchRecents.searched
        if !opened.isEmpty {
            heading("Opened last") { clearHistory }
            ForEach(opened) { item in
                let source = zoomID(zoomScope, "last \(item.id)")
                Button {
                    open(item.opens, title: item.title, zoom: source)
                } label: {
                    HStack(spacing: Metrics.Spacing.m) {
                        mark(
                            of: item.kind, personRef: item.opens.personRef, who: item.title, party, size: Self.smallMark
                        )
                        .frame(width: Self.mark)
                        .accessibilityHidden(true)
                        Text(item.title).font(.titleLight).foregroundStyle(Palette.fg).lineLimit(1).layoutPriority(1)
                        Text(item.opens.personRef.flatMap { party[$0]?.line } ?? item.kind.one)
                            .font(.body15).foregroundStyle(Palette.muted).lineLimit(1)
                        Spacer(minLength: Metrics.Spacing.zero)
                    }
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                .pageZoomSource(source)
            }
        }
        if !searched.isEmpty {
            heading("Searched last") { if opened.isEmpty { clearHistory } }
            ForEach(searched, id: \.self) { said in
                line(said, mark: .search, ink: Palette.fg) { pick(said) }
            }
        }
    }

    private var clearHistory: some View {
        headingButton("Clear") { Motion.animate { life.forgetSearchHistory() } }
            .accessibilityLabel("Clear what you opened and searched last")
    }

    // MARK: Found

    @ViewBuilder private func found(_ party: [String: Party]) -> some View {
        if !board.finds.isEmpty {
            let one = board.sections.first { $0.kind == kept }
            SearchChips(kinds: board.sections.map(\.kind), kept: one?.kind) { kept = $0 }
            ForEach(one.map { [$0] } ?? board.sections) { section in
                heading(section.kind.heading) {
                    if one == nil, section.hasMore {
                        headingButton("All \(section.finds.count)") { kept = section.kind }
                    }
                }
                ForEach(one == nil ? section.rows : section.finds[...]) { find in
                    row(find, party).transition(Self.arrival)
                }
            }
            foot
        }
    }

    private func row(_ find: SearchFind, _ party: [String: Party]) -> some View {
        let source = zoomID(zoomScope, "\(find.kind) \(find.id)")
        let detail = [find.kind == .mail ? find.who : nil, find.detail.isEmpty ? nil : find.detail]
            .compactMap(\.self).joined(separator: ": ")
        return SearchRow(
            title: find.title,
            time: find.at.map { chatRowTimeOf($0, now: messaging.list.now, calendar: .autoupdatingCurrent) },
            detail: detail.isEmpty && find.isClosed ? "Closed" : detail,
            tokens: board.tokens, zoom: source, mark: Self.mark
        ) {
            life.noteSearch(words, opening: find)
            open(find.opens, title: find.title, at: find.at, zoom: source)
        } leading: {
            // The row already says who.
            mark(of: find.kind, personRef: find.personRef, who: find.who, party, size: Self.mark)
                .accessibilityHidden(true)
        }
    }

    /// Under everything, so its coming and going moves nothing.
    @ViewBuilder private var foot: some View {
        if !board.isSettled {
            HStack(spacing: Metrics.Spacing.m) {
                Spinner(size: .small).foregroundStyle(Palette.muted).frame(width: Self.mark)
                Text(board.pending == [.deep] ? "Still looking in recordings" : "Still looking")
                    .font(.body15).foregroundStyle(Palette.muted)
            }
            .frame(minHeight: Metrics.tapTarget)
            .accessibilityElement(children: .combine)
        } else if board.isPhoneOnly {
            SettingsAside(text: "\(awayWords) This is what your iPhone holds.")
        } else {
            if !board.isWhole {
                SettingsAside(text: missed)
                tryAgain.frame(maxWidth: .infinity)
            }
            ends.padding(.top, Metrics.Spacing.l)
        }
    }

    /// Whatever a word can't find, Life can; and his chats keep their own search.
    @ViewBuilder private var ends: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            line("Ask Life “\(words)”", mark: .life, ink: Palette.ai) {
                life.noteSearch(words)
                door.closeAll(in: .life, animated: false)
                thread.ask(words, screen: MainSessionScreen(tab: "life"), input: .typed)
            }
            .disabled(life.isOutOfReach)
            .accessibilityIdentifier(AID.searchAskLife)
            line("Search your chats for “\(words)”", mark: .chat, ink: Palette.fg) {
                life.noteSearch(words)
                door.searchChats(for: words)
            }
        }
    }

    // MARK: With no row to show

    @ViewBuilder private var middle: some View {
        if words.isEmpty {
            if opened.isEmpty, life.searchRecents.searched.isEmpty {
                statement(
                    "Search your life",
                    "People, projects, matters, mail, notes, photos and what was said out loud.")
            }
        } else if board.finds.isEmpty {
            if !board.isSettled {
                Spinner(size: .regular).foregroundStyle(Palette.muted).accessibilityLabel("Searching")
                    .transition(Self.arrival)
            } else if board.isWhole {
                nothing("Nothing found", "Not in your mail, notes, photos or recordings.")
            } else if board.isPhoneOnly {
                statement("Nothing found", "\(awayWords) Only what your iPhone holds was searched.")
            } else {
                nothing("Couldn’t look everywhere", missed, canRetry: true)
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

    private var awayWords: String {
        hostUpdates.isUpdatingComputer ? "Your computer is updating." : "Your computer isn’t answering."
    }

    /// Where a read gave no answer, and what Life says it could not look in.
    private var missed: String {
        var places: [String] = []
        if board.failed.contains(.fast) { places += ["matters", "projects", "your screen"] }
        if !board.failed.isDisjoint(with: [.memory, .meaning]) { places += ["mail", "notes", "photos"] }
        if board.failed.contains(.deep) { places.append("recordings") }
        let named = places.isEmpty ? [] : ["No answer from \(places.formatted(.list(type: .and)))."]
        return (named + board.notices).joined(separator: " ")
    }

    // MARK: Opening

    private func open(_ opens: SearchFind.Opens, title: String, at: Date? = nil, zoom source: String) {
        switch opens {
        case .matter(let id):
            door.open(
                .matter(
                    MatterPresentation(
                        matterId: id, title: title, origin: life.pairedOrigin?.absoluteString,
                        client: life.pairedClientID, pairing: cards.pairing)),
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
                Task { await life.openTurn(entry, askedAt: at) }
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
    private static let mark = Metrics.tapTarget
    private static let smallMark = Metrics.Search.smallMark

    @ViewBuilder private func mark(
        of kind: SearchKind, personRef: String?, who: String?, _ party: [String: Party], size: CGFloat
    ) -> some View {
        let known = personRef.flatMap { party[$0] }
        if kind == .people || (kind == .mail && who != nil) {
            let name = known?.name ?? who.map { String($0.trimmingPrefix("To ")) } ?? ""
            let face = known.map { ChatFace($0) } ?? ChatFace(name: name, kind: .person)
            face.drawn(size: size)
                .overlay(alignment: .bottomTrailing) {
                    if kind == .mail {
                        NetworkMark(network: "mail", size: Metrics.Chat.badge)
                            .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
                    }
                }
        } else {
            SearchMark(mark: kind.mark, size: size)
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
                Text(title).font(.titleLight).foregroundStyle(ink).lineLimit(1)
                Spacer(minLength: Metrics.Spacing.zero)
            }
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
    }
}

/// The kinds found, as Messaging's networks: one keeps that kind alone, All brings the rest back.
private struct SearchChips: View {
    let kinds: [SearchKind]
    let kept: SearchKind?
    let keep: (SearchKind?) -> Void
    @Environment(\.systemRailEdge) private var sideBar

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
        // Their glass spills past the row, but never under the Duo's rail.
        .scrollClipDisabled(sideBar == nil)
        .padding(.horizontal, -Metrics.Spacing.l)
    }

    private func chip(_ title: String, _ kind: SearchKind?) -> some View {
        let isOn = kind == kept
        return Button {
            keep(kind)
        } label: {
            Text(title).font(.lineStrong).lineLimit(1)
                .foregroundStyle(isOn ? Palette.on : Palette.fg)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.Search.chip)
                .glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .regular.interactive(), in: .capsule)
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

    /// One of them, beside its name in "Opened last".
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
