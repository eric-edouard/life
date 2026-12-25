import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Quick contact(s) in an answer: resolves any linked party's avatar picture and shape from `PartyBook`, and dials only
/// on an explicit tap of the glass phone button.
struct ContactAnswer: View {
    let contacts: [LifeBlock.Contact]
    @Environment(\.openURL) private var openURL
    @Environment(PartyBook.self) private var parties: PartyBook?

    var body: some View {
        ContactBlock(
            rows: contacts.map(row(for:)),
            onCall: { openURL($0) },
            onOpenProfile: { openURL($0) },
            onCopyNumber: { UIPasteboard.general.string = $0 }
        )
    }

    private func row(for contact: LifeBlock.Contact) -> ContactBlock.Row {
        let party = contact.ref.flatMap { parties?.byRef[$0] }
        return ContactBlock.Row(
            contact: contact,
            kind: party?.kind ?? contact.kind,
            pictureID: party?.picture?.id
        )
    }
}
