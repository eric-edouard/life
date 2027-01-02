import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct PayCodeBox: View {
    public let code: PayCode
    public init(code: PayCode) { self.code = code }

    public var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            QRImage(text: code.payload).frame(width: Metrics.payCode, height: Metrics.payCode).accessibilityLabel(
                "Payment code")
            if let figure = code.figure {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                    Text(figure.number).font(.profileName)
                    if let currency = figure.currency { Text(currency).font(.line).foregroundStyle(Palette.muted) }
                }
            }
            if let payee = code.payee { Text(payee).font(.line).foregroundStyle(Palette.muted) }
            Text(code.source).font(.meta).foregroundStyle(Palette.faint)
            if let invoice = code.invoiceAmount {
                Text("Its invoice says \(invoice)").font(.line).foregroundStyle(Palette.flag)
            }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity)
        .cardGlass()
    }
}
