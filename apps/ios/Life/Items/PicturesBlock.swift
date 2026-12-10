import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct PicturesBlock: View {
    let refs: [String]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    #if DEBUG
        var sampleParties: [String: Party]?

        static var catalogSample: some View {
            var sample = PicturesBlock(refs: [Party.owner.ref])
            sample.sampleParties = [Party.owner.ref: .owner]
            return sample.disabled(true)
        }
    #endif

    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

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
                        Button {
                            door?.open(
                                .profile(ProfilePresentation(ref: ref, name: party.name)),
                                zoomFrom: zoomID(zoomScope, ref))
                        } label: {
                            VStack(spacing: Metrics.Spacing.xs) {
                                Face(party: party, size: index == 0 ? 72 : 56)
                                Text(party.name).font(.line).foregroundStyle(Palette.muted).lineLimit(
                                    typeSize.isAccessibilitySize ? nil : 1)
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
