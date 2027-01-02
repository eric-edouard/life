#if DEBUG
    import LifeTransport
    import LifeUI
    import LifeWire
    import MacLink
    import SwiftUI
    import Wire

    /// A rendering test of the actual page, isolated from pairing, the Keychain and the network.
    @MainActor enum PurchasePictures {
        static func render(into dir: URL) throws {
            let time = Date(timeIntervalSince1970: 54_240)
            guard let expiry = PaymentCard.Expiry(typed: "08/29"),
                let face = PaymentCard(number: "4242424242424242", holder: "", expiry: expiry, code: nil, now: time)?
                    .face
            else { return }
            let states: [(String, PurchaseApproval.Outcome?)] = [
                ("ask", nil), ("none", nil), ("paying", nil), ("bank", .bankCheck), ("paid", .paid),
                ("changed", nil), ("same", nil), ("unknown", .unknown), ("hand", .hand), ("expired", nil), ("mac", nil),
                ("refused", .refused), ("withdrawn", .changed),
            ]
            for (name, result) in states {
                let more = name == "changed"
                let json = """
                    {"browser":"web_1111111111111111","quantity":"1","item":"ticket to Winter Concert",
                    "variant":"Sat 9 Jan, 20:00. Fees included.","amount":\(more ? 2700 : 2450),"currency":"EUR",
                    "total":"\(more ? "€27.00" : "€24.50")","checkout":{"seller":"harbour.example",
                    "earlierTotal":\(more || name == "same" ? "\"€24.50\"" : "null"),"button":"Pay","address":"https://harbour.example",
                    "amounts":[],"orderLine":"Winter Concert","picture":""}}
                    """
                let order = try JSONDecoder.wire.decode(Purchase.self, from: Data(json.utf8))
                let page = PurchasePage(
                    order: order, result: result, open: name != "expired", isPhone: name != "mac",
                    busy: name == "paying", blocked: false, waiting: false, canDecline: true,
                    choices: name == "none" ? [] : [face], selected: name == "none" ? nil : face,
                    notice: nil, paidAt: time, paidWith: face.name, biometry: "Face ID",
                    choose: { _ in }, act: { _ in })
                for dark in [true, false] {
                    for large in [true, false] {
                        let view = page.padding().frame(width: 390).background(Palette.bg)
                            .environment(\.colorScheme, dark ? .dark : .light)
                            .environment(\.dynamicTypeSize, large ? .accessibility3 : .large)
                        let file = "\(name)-\(dark ? "dark" : "light")-\(large ? "large" : "normal").png"
                        try ImageRenderer(content: view).uiImage?.pngData()?.write(to: dir.appending(path: file))
                    }
                }
            }
        }
    }
#endif
