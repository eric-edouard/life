import LifeConnector
import SwiftUI

/// Life's `items` block: the asks its refs name, rendered as text-first tappable links (`ItemRow` / `ChatLinkRow`).
/// Tapping any item opens its full-screen zoom Ask view; never unfolds full Ask cards inside the chat thread.
struct ItemsBlock: View {
    let refs: [String]
    var isOnTheirMatter = false
    @Environment(LifeStore.self) private var life

    var body: some View {
        let asks = refs.compactMap { life.ask($0) }.filter { $0.check?.group != .voice }
        let hasVoices = refs.contains { life.ask($0)?.check?.group == .voice } || refs.contains(OpeningScreen.voices)
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ForEach(asks) {
                ItemRow(ask: $0, isOnTheirMatter: isOnTheirMatter)
            }
            if hasVoices { VoicesRow() }
        }
    }
}

/// Life's `pictures` block: the people and organizations its refs name, as faces whose tap opens their full-screen
/// Profile zoom view.
struct PicturesBlock: View {
    let refs: [String]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.zoomNamespace) private var zoomNamespace

    #if DEBUG
        var sampleParties: [String: Party]?

        static var catalogSample: some View {
            var sample = PicturesBlock(refs: [Party.owner.ref])
            sample.sampleParties = [Party.owner.ref: .owner]
            return sample.disabled(true)
        }
    #endif

    private func party(for ref: String) -> Party? {
        #if DEBUG
            if let sampleParties { return sampleParties[ref] }
        #endif
        return life.parties.byRef[ref]
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Metrics.Spacing.m) {
                ForEach(Array(refs.enumerated()), id: \.element) { index, ref in
                    if let party = party(for: ref) {
                        let sourceID = "person.pic.\(ref)"
                        Button {
                            door?.open(.profile(ProfilePresentation(ref: ref, name: party.name, sourceID: sourceID)))
                        } label: {
                            VStack(spacing: Metrics.Spacing.xs) {
                                Face(party: party, size: index == 0 ? 72 : 56)
                                Text(party.name).font(.line).foregroundStyle(Palette.muted).lineLimit(1)
                            }
                            .frame(minWidth: Metrics.tapTarget)
                        }
                        .buttonStyle(.plain)
                        .modifier(PictureZoomSource(sourceID: sourceID, namespace: zoomNamespace))
                    }
                }
            }
        }
    }
}

private struct PictureZoomSource: ViewModifier {
    let sourceID: String
    let namespace: Namespace.ID?

    func body(content: Content) -> some View {
        if let namespace {
            content.matchedTransitionSource(id: sourceID, in: namespace)
        } else {
            content
        }
    }
}

extension String: @retroactive Identifiable { public var id: String { self } }
