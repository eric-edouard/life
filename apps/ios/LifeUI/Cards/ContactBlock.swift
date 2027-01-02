import LifeWire
import SwiftUI

/// One or several quick contacts to call: circular person or rounded-square organization avatar, small name, bold phone
/// number and a Liquid Glass call button that dials strictly on an explicit tap.
public struct ContactBlock: View {
    public struct Row: Identifiable, Equatable {
        public let contact: LifeBlock.Contact
        public let kind: Party.Kind
        public let pictureID: String?
        public var id: String { contact.id }

        public init(contact: LifeBlock.Contact, kind: Party.Kind? = nil, pictureID: String? = nil) {
            self.contact = contact
            self.kind = kind ?? contact.kind
            self.pictureID = pictureID
        }
    }

    public let rows: [Row]
    public var onCall: ((URL) -> Void)?
    public var onOpenProfile: ((URL) -> Void)?
    public var onCopyNumber: ((String) -> Void)?

    @Environment(\.dynamicTypeSize) private var typeSize

    public init(
        rows: [Row],
        onCall: ((URL) -> Void)? = nil,
        onOpenProfile: ((URL) -> Void)? = nil,
        onCopyNumber: ((String) -> Void)? = nil
    ) {
        self.rows = rows
        self.onCall = onCall
        self.onOpenProfile = onOpenProfile
        self.onCopyNumber = onCopyNumber
    }

    public init(
        contacts: [LifeBlock.Contact],
        onCall: ((URL) -> Void)? = nil,
        onOpenProfile: ((URL) -> Void)? = nil,
        onCopyNumber: ((String) -> Void)? = nil
    ) {
        self.init(
            rows: contacts.map { Row(contact: $0) },
            onCall: onCall,
            onOpenProfile: onOpenProfile,
            onCopyNumber: onCopyNumber
        )
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(rows) { row in
                contactRow(row)
            }
        }
    }

    private func contactRow(_ row: Row) -> some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        let dialURL = row.contact.dialURL
        let profileURL = row.contact.profileURL
        return layout {
            identity(row, profileURL: profileURL)
            if let dialURL, let onCall {
                callButton(name: row.contact.name, url: dialURL, action: onCall)
            }
        }
        .padding(.vertical, Metrics.Spacing.m)
        .padding(.horizontal, Metrics.Spacing.l)
        .card(Palette.tile)
        .contextMenu {
            if let dialURL, let onCall {
                Button("Call \(row.contact.name)") { onCall(dialURL) }
            }
            if let onCopyNumber {
                Button("Copy number") { onCopyNumber(row.contact.number) }
            }
        }
    }

    @ViewBuilder
    private func identity(_ row: Row, profileURL: URL?) -> some View {
        let content = HStack(spacing: Metrics.Spacing.m) {
            Face(name: row.contact.name, kind: row.kind, pictureID: row.pictureID, size: Metrics.disc)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(row.contact.name)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Text(row.contact.number)
                    .font(.bodyBold)
                    .monospacedDigit()
                    .foregroundStyle(Palette.fg)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if let profileURL, let onOpenProfile {
            Button {
                onOpenProfile(profileURL)
            } label: {
                content
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens profile")
        } else {
            content
        }
    }

    private func callButton(name: String, url: URL, action: @escaping (URL) -> Void) -> some View {
        Button {
            action(url)
        } label: {
            LifeIcon("phone", size: Metrics.callDisc * 0.45)
                .foregroundStyle(Palette.on)
                .frame(width: Metrics.callDisc, height: Metrics.callDisc)
                .glassEffect(.regular.tint(Palette.fg.opacity(Metrics.Opacity.callTint)).interactive(), in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Call \(name)")
    }
}
