import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct PicturesBlock: View {
    let refs: [String]
    @Environment(LifeStore.self) private var life
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    var sampleParties: [String: Party]?

    static var catalogSample: some View {
        var sample = Self(refs: [Party.owner.ref])
        sample.sampleParties = [Party.owner.ref: .owner]
        return sample.disabled(true)
    }

    private func party(for ref: String) -> Party? {
        if let sampleParties { return sampleParties[ref] }
        return parties.byRef[ref]
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Metrics.Spacing.m) {
                ForEach(Array(refs.enumerated()), id: \.element) { index, ref in
                    if let party = party(for: ref) {
                        Button {
                            door?.open(
                                .profile(ProfilePresentation(ref: ref, name: party.name)),
                                zoomFrom: zoomID(zoomScope, ref))
                        } label: {
                            VStack(spacing: Metrics.Spacing.xs) {
                                Face(
                                    party: party, size: index == 0 ? Metrics.Pictures.leadFace : Metrics.Pictures.face)
                                Text(party.name).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit()
                            }
                            .frame(minWidth: Metrics.tapTarget)
                        }
                        .buttonStyle(.plain)
                        .pageZoomSource(zoomID(zoomScope, ref))
                    }
                }
            }
        }
    }
}
