import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The same one-sentence purchase on both Apple apps. No card secret or Keychain handle reaches this view.
struct PurchasePage: View {
    enum Action { case pay, bring, type, later, decline, computer }
    let order: Purchase?
    let result: PurchaseApproval.Outcome?
    let open: Bool
    let isPhone: Bool
    let busy: Bool
    let blocked: Bool
    let waiting: Bool
    let canDecline: Bool
    let choices: [PaymentCard.Face]
    let selected: PaymentCard.Face?
    let notice: String?
    let paidAt: Date?
    let paidWith: String?
    let biometry: String
    let choose: (PaymentCard.Face) -> Void
    let act: (Action) -> Void
    @State private var showingPicture = false
    @State private var choosingCard = false
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            if let order {
                if let result {
                    outcome(result, order)
                } else if busy || open {
                    asking(order)
                } else {
                    title("This purchase is closed")
                    detail(order)
                }
            } else {
                title("Open this purchase on an updated iPhone.")
            }
        }
        .frame(maxWidth: Metrics.cardReadingWidth, alignment: .leading)
        .foregroundStyle(Palette.fg)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func title(_ text: String) -> some View {
        Text(verbatim: text).font(.threadHeading2).fixedSize(horizontal: false, vertical: true)
    }

    private func muted(_ text: String) -> some View {
        Text(verbatim: text).font(.threadBody).foregroundStyle(Palette.muted)
    }

    private func caption(_ text: String) -> some View {
        Text(verbatim: text).font(.line).foregroundStyle(Palette.muted)
            .multilineTextAlignment(.center).frame(maxWidth: .infinity)
    }

    private func detail(_ order: Purchase) -> some View {
        muted("\(order.quantity) \(order.item) · \(order.total) · \(order.checkout.seller)")
    }

    @ViewBuilder private func asking(_ order: Purchase) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let earlier = order.earlierPrice {
                title("The price changed, so Life paid nothing")
                muted("You approved \(earlier). The shop now asks \(order.total).")
                detail(order)
            } else {
                title("Pay \(order.total) to \(order.checkout.seller) for \(order.quantity) \(order.item)?")
            }
            if let variant = order.variant { muted(variant) }
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if isPhone {
                if choices.isEmpty {
                    muted("You have no card in your Vault yet.")
                } else {
                    cardPicker.disabled(busy)
                }
            }
            if !isPhone || !choices.isEmpty { checkout(order) }
        }
        if !isPhone {
            muted("Answer on your iPhone.")
        } else {
            controls(order)
        }
    }

    @ViewBuilder private var cardPicker: some View {
        let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        layout {
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.card, size: Metrics.Spacing.xl)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                VStack(alignment: .leading) {
                    Text(selected?.name ?? "Choose a card").font(.threadBody)
                    if let selected { Text(selected.expires).font(.line).foregroundStyle(Palette.muted) }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            Button("Change") { choosingCard.toggle() }
                .buttonStyle(.plain).foregroundStyle(Palette.ai).frame(minHeight: Metrics.tapTarget)
        }
        if choosingCard {
            VStack(spacing: Metrics.Spacing.s) {
                ForEach(choices, id: \.self) { choice in
                    Button(choice.name + " · " + choice.expires) {
                        choose(choice)
                        choosingCard = false
                    }
                }
                Button("Bring my card") {
                    choosingCard = false; act(.bring)
                }
                Button("Type it") {
                    choosingCard = false; act(.type)
                }
            }.buttonStyle(.pill(.quiet, size: .row))
        }
    }

    @ViewBuilder private func checkout(_ order: Purchase) -> some View {
        Button {
            showingPicture.toggle()
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                Text(String(order.checkout.seller.prefix(1)).uppercased()).font(.bodyStrong)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
                VStack(alignment: .leading) {
                    Text("See the checkout").font(.threadBody)
                    Text("Life’s picture of the shop’s page").font(.line).foregroundStyle(Palette.muted)
                }
            }
        }.buttonStyle(.plain)
        if showingPicture {
            Text(verbatim: order.checkout.orderLine).font(.line)
            if let data = Data(base64Encoded: order.checkout.picture), let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("Checkout")
            } else {
                muted("The checkout picture couldn’t be opened.")
            }
        }
    }

    private func controls(_ order: Purchase) -> some View {
        let empty = choices.isEmpty
        return VStack(spacing: Metrics.Spacing.s) {
            if empty {
                Button("Bring my card") { act(.bring) }.buttonStyle(.pill(.filled))
            } else {
                Button("Pay \(order.total)") { act(.pay) }
                    .buttonStyle(.pill(.filled, isBusy: busy))
                    .disabled(blocked || busy || choosingCard || selected == nil)
            }
            HStack(spacing: Metrics.Spacing.s) {
                if empty {
                    Button("Type it") { act(.type) }
                } else {
                    Button(UICopy.later) { act(.later) }
                }
                if canDecline {
                    Button("Drop it") { act(.decline) }
                }
            }.buttonStyle(.pill(.quiet, size: .row)).disabled(busy)
            if let notice { Text(notice).font(.line).foregroundStyle(Palette.flag) }
            Text(
                busy
                    ? "Life is checking the total again."
                    : empty
                        ? "Bring it from your password app. It stays on this phone."
                        : blocked ? "Connect to your computer to pay." : "\(biometry) next. Life pays once."
            )
            .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        }.disabled(waiting)
    }

    @ViewBuilder private func outcome(_ outcome: PurchaseApproval.Outcome, _ order: Purchase) -> some View {
        let seller = order.checkout.seller
        switch outcome {
        case .paid:
            title("Paid \(order.total) to \(seller)")
            muted("\(order.quantity) \(order.item)")
            Glyph(.tick, size: Metrics.Spacing.l)
                .foregroundStyle(Palette.on)
                .frame(maxWidth: .infinity, minHeight: PillStyle.Size.large.rawValue)
                .background(Palette.ok, in: .capsule)
                .accessibilityHidden(true)
            let time = paidAt.map { " at " + $0.formatted(date: .omitted, time: .shortened) } ?? ""
            let face = paidWith.map { " with " + $0 } ?? ""
            caption("Paid\(time)\(face)")
        case .bankCheck:
            title("Your bank wants a yes from you")
            muted("Open your bank’s app and approve \(order.total) to \(seller). Life waits here.")
            Spinner()
                .foregroundStyle(Palette.on)
                .frame(maxWidth: .infinity, minHeight: PillStyle.Size.large.rawValue)
                .background(Palette.fg, in: .capsule)
                .accessibilityHidden(true)
            caption("Up to 10 minutes")
        case .unknown:
            title("This may have been paid").foregroundStyle(Palette.flag)
            muted("The shop’s page stopped before it confirmed. Life won’t try again by itself.")
            detail(order)
            if isPhone, let origin = order.checkout.shopOrigin {
                Link("Check my order", destination: origin).buttonStyle(.pill(.filled))
            }
            caption("Look in your bank’s app too.")
        case .hand:
            title("Finish this on your computer")
            detail(order)
            if isPhone {
                Button("See my computer") { act(.computer) }.buttonStyle(.pill(.filled))
            } else {
                muted("Answer on your iPhone.")
            }
        case .changed:
            title("The checkout changed, so Life paid nothing")
            muted("Life is looking at it again.")
        case .refused:
            title("Life couldn’t start this purchase.")
            muted("Nothing was paid.")
            detail(order)
        }
    }

}
