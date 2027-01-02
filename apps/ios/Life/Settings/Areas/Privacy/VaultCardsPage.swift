import LifeActions
import LifeUI
import MacLink
import SwiftUI

/// Payment cards kept on this phone: brand, last four digits, expiry, presentation-time ordinals when two share
/// `(brand, lastFour)`, active cards first and expired cards last.
struct VaultCardsPage: View {
    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var retry = 0
    @State private var cards: [SavedCard]?
    @State private var readFailed = false
    @State private var deletedRefs: Set<Data> = []
    @State private var deleteFailures: [Data: String] = [:]
    @State private var scope = UUID()

    private var isPasscodeMissing: Bool { !summary.hasPasscode }
    private var orderedCards: [SavedCard] { SavedCard.ordered(cards ?? [], now: settingsActions.now) }
    private var isEmpty: Bool { !isPasscodeMissing && !readFailed && cards != nil && (cards?.isEmpty == true) }

    var body: some View {
        SettingsPageScaffold(
            title: "Payment cards",
            question: "Life asks before it pays with one.",
            ask: .security
        ) {
            actionPair
                .padding(.bottom, Metrics.Spacing.m)

            if isPasscodeMissing {
                Text(DestinationCopy.setPasscode)
                    .font(.body15)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                Text("Cards saved before are erased when the passcode is turned off.")
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Metrics.Spacing.s)
            } else if readFailed {
                Text("Couldn’t read saved cards.")
                    .font(.body15)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Try again") { retry += 1 }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .padding(.top, Metrics.Spacing.m)
            } else if isEmpty {
                Text(
                    "None yet. Life keeps the number on this \(DestinationCopy.device) and shows only its last four digits."
                )
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Metrics.Spacing.xs)
            } else if let cards, !cards.isEmpty {
                let ordered = orderedCards
                let names = SavedCard.displayNames(for: ordered)
                let now = settingsActions.now
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(ordered) { card in
                        cardRow(card, name: names[card.ref] ?? card.face.name, now: now)
                    }
                }
            }
        }
        .privacySensitive()
        .opacity(scenePhase == .active ? 1 : 0)
        .accessibilityHidden(scenePhase != .active)
        .animation(nil, value: scenePhase)
        .task(id: scenePhase == .active ? [retry, settingsActions.vaultAdditions] : nil) {
            if scenePhase == .active { await load() }
        }
    }

    private var actionPair: some View {
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        let addZoom = zoomID(scope, "addCard")
        let bringZoom = zoomID(scope, "bringCards")
        return layout {
            Button("Add a card") {
                door.open(.vault(.addCard), zoom: .from(addZoom))
            }
            .buttonStyle(.pill(isEmpty ? .filled : .quiet, size: .row))
            .disabled(isPasscodeMissing)
            .pageZoomSource(addZoom)
            .accessibilityIdentifier("vault.addCard")

            Button("Bring cards") {
                door.open(.vault(.loginSources), zoom: .from(bringZoom))
            }
            .buttonStyle(.pill(.quiet, size: .row))
            .disabled(isPasscodeMissing)
            .pageZoomSource(bringZoom)
            .accessibilityIdentifier(AID.vaultBringCards)
        }
    }

    private func cardRow(_ card: SavedCard, name: String, now: Date) -> some View {
        let isDeleted = deletedRefs.contains(card.ref)
        let failure = deleteFailures[card.ref]
        let isExpired = card.face.expiry.isPast(now)
        let detail: String
        let isFlagged: Bool
        if isDeleted {
            detail = "Deleted"
            isFlagged = false
        } else if let failure {
            detail = failure
            isFlagged = true
        } else if isExpired {
            detail = "Expired \(card.face.expiry.typed). Add it again with its new date."
            isFlagged = true
        } else if card.face.expiry.isThisMonth(now) {
            detail = "Expires this month"
            isFlagged = false
        } else {
            detail = card.face.expires
            isFlagged = false
        }

        return VaultHeldRow(holdsHeight: isDeleted) {
            let layout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            layout {
                HStack(spacing: Metrics.Spacing.m) {
                    VaultIconTile(mark: .card)
                    SettingsRowWords(title: name, detail: detail, isFlagged: isFlagged)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !isDeleted {
                    Button("Delete") { confirmDelete(card, name: name) }
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        .accessibilityLabel("Delete \(name)")
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
            .opacity(isDeleted ? Metrics.Opacity.dim : 1)
        }
    }

    private func load() async {
        await summary.refreshLocal()
        guard !Task.isCancelled, let savedCards = settingsActions.savedCards else { return }
        let found = await savedCards.readAvailableMetadata(requireComplete: true)
        guard !Task.isCancelled else { return }
        if let found {
            cards = found
            readFailed = false
            deletedRefs = []
            deleteFailures = [:]
        } else {
            readFailed = true
        }
    }

    private func confirmDelete(_ card: SavedCard, name: String) {
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Delete this card?",
                    message: "\(name). Life can’t pay with it until you add it again.",
                    action: "Delete",
                    isDestructive: true
                ) {
                    guard let savedCards = settingsActions.savedCards else { return }
                    if savedCards.delete(card) {
                        deleteFailures[card.ref] = nil
                        withAnimation(reduceMotion ? nil : Motion.standard) {
                            _ = deletedRefs.insert(card.ref)
                        }
                        Task { await summary.refreshLocal() }
                    } else {
                        deleteFailures[card.ref] = "Couldn’t delete this card."
                    }
                }
            ),
            zoom: .system
        )
    }
}
