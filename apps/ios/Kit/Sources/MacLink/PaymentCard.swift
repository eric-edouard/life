import Foundation

/// One payment card, checked: what a checkout asks for. `description` never exposes its number, name or code.
public struct PaymentCard: Sendable, CustomStringConvertible {
    /// What he may see of a card without Face ID,: its brand, last four digits and expiry.
    public struct Face: Hashable, Sendable {
        public let brand: String
        public let lastFour: String
        public let expiry: Expiry

        public init(brand: String, lastFour: String, expiry: Expiry) {
            (self.brand, self.lastFour, self.expiry) = (brand, lastFour, expiry)
        }
    }

    /// The month a card is good through.
    public struct Expiry: Hashable, Sendable {
        public let year: Int
        public let month: Int

        public init?(year: Int, month: Int) {
            guard (2000...2099).contains(year), (1...12).contains(month) else { return nil }
            (self.year, self.month) = (year, month)
        }

        /// `2031-04`, as password apps send it.
        init?(text: String) {
            let parts = text.trimmingCharacters(in: .whitespacesAndNewlines).split(
                separator: "-", omittingEmptySubsequences: false)
            guard parts.count == 2, parts[0].count == 4, parts[1].count == 2,
                let year = Int(parts[0]), let month = Int(parts[1])
            else { return nil }
            self.init(year: year, month: month)
        }

        /// `08/29` or `08/2029`, as it is typed and as AutoFill writes it.
        public init?(typed: String) {
            let parts = typed.split(separator: "/", omittingEmptySubsequences: false)
                .map { $0.trimmingCharacters(in: .whitespaces) }
            guard parts.count == 2, (1...2).contains(parts[0].count), parts[1].count == 2 || parts[1].count == 4,
                parts.allSatisfy(PaymentCard.isDigits), let month = Int(parts[0]), let year = Int(parts[1])
            else { return nil }
            self.init(year: year < 100 ? 2000 + year : year, month: month)
        }

        /// The number pad has no slash: it comes by itself after the month.
        public static func whileTyping(_ text: String) -> String {
            guard text.count > 2, PaymentCard.isDigits(text) else { return text }
            return "\(text.prefix(2))/\(text.dropFirst(2))"
        }

        /// `08/29`, as a card shows it.
        public var typed: String { "\(month < 10 ? "0" : "")\(month)/\(String(year).suffix(2))" }

        var text: String { "\(year)-\(month < 10 ? "0" : "")\(month)" }

        /// Good through the whole of its month, wherever he is: a day of grace past UTC's.
        public func isPast(_ now: Date) -> Bool {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = .gmt
            let ends = calendar.date(from: DateComponents(year: year, month: month + 1, day: 2))
            return ends.map { now >= $0 } ?? true
        }

        /// True during its final valid calendar month (not yet expired).
        public func isThisMonth(_ now: Date, calendar: Calendar = .current) -> Bool {
            !isPast(now)
                && calendar.component(.year, from: now) == year
                && calendar.component(.month, from: now) == month
        }
    }

    public let number: String
    public let holder: String
    public let expiry: Expiry
    /// Only when his password app sent it or he typed it.
    public let code: String?

    public var face: Face { Face(brand: Self.brand(of: number), lastFour: String(number.suffix(4)), expiry: expiry) }
    public var description: String { "PaymentCard(\(face.brand) \(face.lastFour))" }

    /// Nil for a number that is no card's, an expiry past, or a code that is no code.
    public init?(number: String, holder: String, expiry: Expiry, code: String?, now: Date) {
        let digits = number.filter { !$0.isWhitespace && $0 != "-" }
        let holder = holder.trimmingCharacters(in: .whitespacesAndNewlines)
        let code = code?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard (12...19).contains(digits.count), Self.isDigits(digits), Self.passesLuhn(digits), !expiry.isPast(now),
            holder.count <= LoginImport.maxFieldChars,
            code.isEmpty || ((3...4).contains(code.count) && Self.isDigits(code))
        else { return nil }
        (self.number, self.holder, self.expiry, self.code) = (digits, holder, expiry, code.isEmpty ? nil : code)
    }

    private static func isDigits(_ text: String) -> Bool { text.utf8.allSatisfy { (48...57).contains($0) } }

    /// The check digit every card number ends with: it catches a mistyped one.
    private static func passesLuhn(_ digits: String) -> Bool {
        let sum = digits.utf8.reversed().enumerated().reduce(0) { sum, next in
            let digit = Int(next.element) - 48
            guard next.offset.isMultiple(of: 2) == false else { return sum + digit }
            return sum + (digit > 4 ? digit * 2 - 9 : digit * 2)
        }
        return sum.isMultiple(of: 10) && digits.contains { $0 != "0" }
    }

    private static func brand(of number: String) -> String {
        let (two, four) = (Int(number.prefix(2)) ?? 0, Int(number.prefix(4)) ?? 0)
        if number.hasPrefix("4") { return "Visa" }
        if (51...55).contains(two) || (2221...2720).contains(four) { return "Mastercard" }
        if two == 34 || two == 37 { return "American Express" }
        return "Card"
    }
}
