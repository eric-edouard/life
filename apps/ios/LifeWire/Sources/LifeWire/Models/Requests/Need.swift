import Foundation
import Wire

extension RequestForOwner {
    /// What he needs in hand to do the step (the card's `needs`, the asks contract): one typed fact, drawn as rows with
    /// their one-press action. Each optional field is read on its own, so one Life sends in a shape this build doesn't know
    /// is nil; a kind it doesn't know is its `line` alone. `line` is always sent (the contract); a need without it fails
    /// the read.
    public struct Need: Decodable, Sendable, Equatable {
        public enum Kind: String, UnknownTolerant, Sendable {
            case access, account, admin, amount, browser, signin, app, call, event, link, place, text, qr, purchase
            case unknown
        }

        /// How a `browser` need is presented (`captcha` inline on card; `page` full-screen checkout/bank check).
        public enum BrowserMode: String, UnknownTolerant, Sendable {
            case captcha, page
            case unknown
        }

        /// How an account is paid (`scheme`, the asks contract): his phone picks the bank app by it (`RequestForOwner.bankApp`).
        public enum Scheme: String, UnknownTolerant, Sendable {
            case thAccount = "th_account"
            case promptpay, iban, swift, other
            case unknown
        }

        public let kind: Kind
        public let purchase: Purchase?
        /// Life's plain words of it: what a phone that doesn't know the kind draws.
        public let line: String
        let bank: String?
        let number: String?
        let holder: String?
        let scheme: Scheme?
        let value: Double?
        let currency: String?
        let label: String?
        let text: String?
        let url: URL?
        let vendor: String?
        /// An event's place and its popup reminders, in minutes before it starts.
        let place: String?
        let reminders: [Int]?
        /// No calendar is set for it to go in (`event`). An older Life sends nothing, and its Add answers with why.
        let missingCalendar: Bool?
        /// An app's name, a place's name, or who a call reaches.
        let name: String?
        /// A place's street address, as written somewhere (`place`).
        let address: String?
        /// Set false only when a text need should not carry the copy button (default: copyable).
        let copy: Bool?
        /// What the person a call reaches is to him ("Notary").
        let role: String?
        /// A QR code's text, and where the payee sent it; for a call, where its number was found.
        let payload: String?
        let source: String?
        /// A sign-in's account at its site, as the card names it (`signin`).
        let account: String?
        /// The site a `browser` need is on (`captcha` or `page`).
        let site: String?
        /// Whether a `browser` need is an inline `captcha` or a full-screen `page`.
        let mode: BrowserMode?
        /// A handed-over page's own address, when it opens as well with no cookies of Life's (`browser`, `page` only).
        let checkoutUrl: URL?
        /// Whether a handed-over page can open in Life's clean in-app web view with guest cookies (`browser`, `page`
        /// only, mutually exclusive with `checkoutUrl`).
        public let inAppCheckout: Bool?
        /// When true, signing in lets Life act on the site, not only read it (`signin`).
        public let interactive: Bool?
        /// What a PromptPay code asks, in Life's words, and whether that is another amount than the card's (Life's
        /// reading of the code, `qrAsksOf`, `memory/needs.ts`).
        let asks: String?
        let asksOther: Bool?
        /// The message holding the QR, as `fetch` opens it (`life:` links' ref).
        let ref: String?
        /// A place's map and ride links (https, each opened by his tap).
        let googleMapsUrl: URL?
        let appleMapsUrl: URL?
        let boltUrl: URL?
        /// An admin command as Life wrote it, quoted, the computer it runs on, the asker's words on what it affects, and
        /// the files it uses that other programs can change (`admin`).
        let commandLine: String?
        let computer: String?
        let affects: String?
        let uses: [Use]?
        public struct Use: Decodable, Sendable, Equatable { public let path: String }
        /// An access card's steps, each as Life read it on the Mac (until the card's own view, life#1558).
        public let steps: [AccessStep]?

        /// An access card's step: what Life requests silently (`check`, `freeGb` for free space) and its `status`.
        public struct AccessStep: Decodable, Sendable, Equatable {
            public let text: String
            public let check: String
            public let freeGb: Double?
            public let status: String?
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            /// A flag this build can't read is none, never a failed card.
            func flag(_ key: CodingKeys) -> Bool? { try? c.decodeIfPresent(Bool.self, forKey: key) }
            kind = (try? c.decode(Kind.self, forKey: .kind)) ?? .unknown
            line = try c.decode(String.self, forKey: .line)
            do { purchase = kind == .purchase ? try Purchase(from: decoder) : nil } catch { purchase = nil }
            bank = try? c.decodeIfPresent(String.self, forKey: .bank)
            number = try? c.decodeIfPresent(String.self, forKey: .number)
            holder = try? c.decodeIfPresent(String.self, forKey: .holder)
            scheme = try? c.decodeIfPresent(Scheme.self, forKey: .scheme)
            value = try? c.decodeIfPresent(Double.self, forKey: .value)
            currency = try? c.decodeIfPresent(String.self, forKey: .currency)
            label = try? c.decodeIfPresent(String.self, forKey: .label)
            text = try? c.decodeIfPresent(String.self, forKey: .text)
            name = try? c.decodeIfPresent(String.self, forKey: .name)
            address = try? c.decodeIfPresent(String.self, forKey: .address)
            role = try? c.decodeIfPresent(String.self, forKey: .role)
            place = try? c.decodeIfPresent(String.self, forKey: .place)
            reminders = try? c.decodeIfPresent([Int].self, forKey: .reminders)
            missingCalendar = flag(.missingCalendar)
            vendor = try? c.decodeIfPresent(String.self, forKey: .vendor)
            copy = flag(.copy)
            payload = try? c.decodeIfPresent(String.self, forKey: .payload)
            source = try? c.decodeIfPresent(String.self, forKey: .source)
            account = try? c.decodeIfPresent(String.self, forKey: .account)
            site = try c.decodeIfPresent(String.self, forKey: .site)
            mode = try c.decodeIfPresent(BrowserMode.self, forKey: .mode)
            interactive = flag(.interactive)
            asks = try? c.decodeIfPresent(String.self, forKey: .asks)
            asksOther = flag(.asksOther)
            ref = try? c.decodeIfPresent(String.self, forKey: .ref)
            steps = try? c.decodeIfPresent([AccessStep].self, forKey: .steps)
            commandLine = try c.decodeIfPresent(String.self, forKey: .commandLine)
            computer = try c.decodeIfPresent(String.self, forKey: .computer)
            affects = try c.decodeIfPresent(String.self, forKey: .affects)
            uses = try c.decodeIfPresent([Use].self, forKey: .uses)
            func link(_ key: CodingKeys) -> URL? {
                (try? c.decodeIfPresent(String.self, forKey: key)).flatMap { $0.flatMap(URL.init(string:)) }
            }
            url = link(.url)
            googleMapsUrl = link(.googleMapsUrl)
            appleMapsUrl = link(.appleMapsUrl)
            boltUrl = link(.boltUrl)
            checkoutUrl = link(.checkoutUrl)
            inAppCheckout = flag(.inAppCheckout)
        }

        private enum CodingKeys: String, CodingKey {
            case kind, line, bank, number, holder, scheme, value, currency, label, text, url, vendor, name, address,
                role, place,
                reminders, missingCalendar, copy,
                payload, source, account, site, mode, interactive, asks, asksOther, ref, googleMapsUrl, appleMapsUrl,
                boltUrl, checkoutUrl, inAppCheckout,
                steps,
                commandLine,
                computer, affects, uses
        }

        /// The rows the card draws, decided here once: the view only draws them. A need whose fields say nothing
        /// drawable is its `line`.
        public var rows: [NeedRow] {
            let rows: [NeedRow]
            switch kind {
            case .account:
                rows = [
                    bank.map { NeedRow(glyph: .bank, text: $0) },
                    number.map {
                        NeedRow(
                            glyph: .card, text: $0, isFigure: true,
                            action: .copy($0.filter { !$0.isWhitespace && $0 != "-" }, label: "Copy the account number")
                        )
                    },
                    // The name is his to check against the bank app's, never to paste (the contract).
                    holder.map { NeedRow(glyph: .person, text: $0) },
                ].compactMap(\.self)
            case .amount:
                rows =
                    value.map {
                        [
                            NeedRow(
                                glyph: .amount, text: line, isFigure: true,
                                action: .copy(Self.plain($0), label: "Copy the amount"))
                        ]
                    } ?? []
            case .link:
                // A secure web page only: another app's scheme would open that app under a host that warns of nothing, and plain http can be read or changed on the way.
                if let url, url.scheme?.lowercased() == "https", let host = url.host() {
                    rows = [
                        NeedRow(
                            glyph: .link, text: vendor ?? line, detail: host, action: .open(url, label: "Open \(host)"))
                    ]
                } else {
                    rows = []
                }
            case .app:
                // Its name, with its https link opened by his tap; any other scheme is the line alone.
                let open = url.flatMap { $0.scheme?.lowercased() == "https" ? $0 : nil }
                rows =
                    name.map {
                        [
                            NeedRow(
                                glyph: .link, text: $0, detail: open?.host(),
                                action: open.map { .open($0, label: "Open \($0.host() ?? "the app")") })
                        ]
                    } ?? []
            case .event:
                // Its title and time (the line), where, and when it will remind him.
                rows =
                    [
                        NeedRow(glyph: .note, text: line),
                        place.map { NeedRow(glyph: .note, text: $0) },
                        reminders.map {
                            NeedRow(
                                glyph: .note, text: "Reminders: " + $0.map(Self.beforeWords).joined(separator: ", "))
                        },
                    ].compactMap(\.self)
            case .text:
                rows =
                    text.map { text in
                        [
                            NeedRow(
                                glyph: .note, text: line,
                                action: copy == false ? nil : .copy(text, label: "Copy \(label ?? "it")"))
                        ]
                    } ?? []
            case .place:
                // Its name, then each link Life gave, https only.
                let links = [("Google Maps", googleMapsUrl), ("Apple Maps", appleMapsUrl), ("Bolt", boltUrl)]
                    .compactMap { name, url in
                        url.flatMap {
                            $0.scheme?.lowercased() == "https"
                                ? NeedRow(
                                    glyph: .link, text: name, action: .open($0, label: "Open in \(name)")) : nil
                        }
                    }
                rows = [NeedRow(glyph: .note, text: line)] + links
            // The code itself is the card's hero (`RequestForOwner.payCode`); without its text, its line.
            // A sign-in: the site, as its host (https only), and the account Life will sign in as.
            case .signin:
                rows =
                    [
                        signInSite.map { NeedRow(glyph: .link, text: $0) },
                        account.map { NeedRow(glyph: .person, text: $0) },
                    ].compactMap(\.self)
            // A code's line without its text; an access card's steps (Life's line: numbered, each with its status) until its own view (life#1558).
            // A call is its own box (`call`); one whose number this phone won't dial is its line, with no button.
            // An admin command is its own box (`adminCommand`); without its fields, its line.
            // A browser turn is its own step or full-screen flow (`captchaSite` / `browserPageSite`).
            case .purchase, .access, .admin, .browser, .call, .qr, .unknown: rows = []
            }
            return rows.isEmpty ? [NeedRow(glyph: .note, text: line)] : rows
        }

        /// A call he can make by one tap (`call`). The phone checks the number itself, a full international one or nothing,
        /// and builds the address to dial from it: never a URL from the wire.
        public var call: Call? {
            guard kind == .call, let name = name?.wordsOrNil, let source = source?.wordsOrNil, let number,
                number.wholeMatch(of: /\+[1-9][0-9]{6,14}/) != nil, let url = URL(string: "tel:\(number)")
            else { return nil }
            // Life's grouping of it, only while it is the very number dialled.
            let grouped = line.components(separatedBy: ", ").last ?? ""
            return Call(
                name: name, number: grouped.filter { $0 != " " } == number ? grouped : number,
                role: role?.wordsOrNil, source: source, url: url)
        }

        /// The one command he approves (`admin`), when Life sent the whole of it.
        public var adminCommand: AdminCommand? {
            guard kind == .admin, let commandLine = commandLine?.wordsOrNil else { return nil }
            return AdminCommand(
                commandLine: commandLine, computer: computer?.wordsOrNil ?? "your computer",
                affects: affects?.wordsOrNil, uses: (uses ?? []).map(\.path))
        }

        /// A sign-in's site as he reads it: its lowercased host, only for an https address (`signin`).
        public var signInSite: String? {
            guard kind == .signin, let url, url.scheme?.lowercased() == "https",
                let host = url.host()?.lowercased()
            else {
                return nil
            }
            return url.port.map { "\(host):\($0)" } ?? host
        }

        /// The site whose CAPTCHA he solves on the card (`browser` with `mode == .captcha`).
        public var captchaSite: String? { kind == .browser && mode == .captcha ? site?.wordsOrNil : nil }

        /// The site whose handed-over page he opens full screen (`browser` with `mode == .page`).
        public var browserPageSite: String? { kind == .browser && mode == .page ? site?.wordsOrNil : nil }

        /// The handed-over page's address for his own browser, https alone: another scheme would open another app or run
        /// code, and plain http can be changed on the way.
        public var browserCheckoutURL: URL? {
            guard browserPageSite != nil, let checkoutUrl, checkoutUrl.scheme?.lowercased() == "https",
                checkoutUrl.host()?.isEmpty == false
            else { return nil }
            return checkoutUrl
        }

        /// Whether a handed-over page opens in Life's clean in-app web view (`browser` with `mode == .page`,
        /// `inAppCheckout == true`, and no `checkoutUrl`).
        public var hasInAppCheckout: Bool {
            browserPageSite != nil && browserCheckoutURL == nil && inAppCheckout == true
        }

        /// A sign-in's address, for the phone's saved logins to match its exact origin (`signin`).
        public var signInURL: URL? { kind == .signin ? url : nil }

        /// The account a sign-in's form starts with, as the card names it (`signin`); he may change it.
        public var signInAccount: String? { kind == .signin ? account : nil }

        /// A text need's copyable code (e.g. a sign-in PIN on a `.fix` card), rendered prominently without inventing an expiry.
        public var codeNeed: (text: String, label: String?, canCopy: Bool)? {
            guard kind == .text, let trimmed = text?.wordsOrNil else { return nil }
            return (trimmed, label?.wordsOrNil, copy != false)
        }

        /// A place need projected into the shared `LifeBlock.Place` model for `PlaceAnswer` / `PlaceBlock`.
        public var placeBlock: LifeBlock.Place? {
            guard kind == .place, let placeName = name?.wordsOrNil ?? line.wordsOrNil else { return nil }
            return LifeBlock.Place(address: address?.wordsOrNil ?? "", name: placeName)
        }

        /// Explicit HTTPS place links supplied by the server, rejecting non-HTTPS schemes.
        public var httpsGoogleMapsURL: URL? {
            googleMapsUrl?.scheme?.lowercased() == "https" ? googleMapsUrl : nil
        }

        public var httpsAppleMapsURL: URL? {
            appleMapsUrl?.scheme?.lowercased() == "https" ? appleMapsUrl : nil
        }

        public var httpsBoltURL: URL? {
            boltUrl?.scheme?.lowercased() == "https" ? boltUrl : nil
        }

        /// A reminder's lead as he reads it: "30 min before", "2 h before", "1 day before".
        static func beforeWords(_ minutes: Int) -> String {
            switch minutes {
            case 0: "at the start"
            case let m where m % 1440 == 0: "\(m / 1440) day\(m == 1440 ? "" : "s") before"
            case let m where m % 60 == 0: "\(m / 60) h before"
            default: "\(minutes) min before"
            }
        }

        /// An amount as a bank app takes it: digits and a point, no grouping, no currency.
        static func plain(_ value: Double) -> String {
            value.rounded() == value ? String(Int(value)) : String(format: "%.2f", value)
        }
    }
}

/// A command Life runs as administrator on his yes, as its box draws it (`RequestForOwner.Need.adminCommand`).
public struct AdminCommand: Sendable, Equatable {
    public let commandLine: String
    public let computer: String
    /// The asker's words, never Life's.
    public let affects: String?
    public let uses: [String]
}

/// A phone call only he can make, as its box draws it (`RequestForOwner.Need.call`).
public struct Call: Sendable, Equatable {
    public let name: String
    /// The number as he reads it, grouped.
    public let number: String
    public let role: String?
    /// Where the number was found.
    public let source: String
    /// What his tap dials.
    public let url: URL
}

/// One row of a need: a glyph, the fact, and at most one press.
public struct NeedRow: Sendable, Equatable {
    public enum Glyph: Sendable { case bank, card, person, amount, link, note }
    public enum Action: Sendable, Equatable {
        /// What goes on the pasteboard, and the button's spoken label.
        case copy(String, label: String)
        /// A page he opens by his own tap only.
        case open(URL, label: String)
    }

    public let glyph: Glyph
    public let text: String
    /// A second, muted line: a link's full host.
    public let detail: String?
    /// A number a thumb looks for (an account, an amount): tabular, one step stronger.
    public let isFigure: Bool
    public let action: Action?

    public init(glyph: Glyph, text: String, detail: String? = nil, isFigure: Bool = false, action: Action? = nil) {
        (self.glyph, self.text, self.detail) = (glyph, text, detail)
        (self.isFigure, self.action) = (isFigure, action)
    }

    /// An event's lines but its reminders, every fact once: a place the title already says is not drawn again. Only the
    /// title counts, never what follows its first " · ": the calendar named there may share the place's name.
    public static func eventLines(_ rows: [NeedRow]) -> [NeedRow] {
        let lines = rows.filter { !$0.text.hasPrefix("Reminders: ") }
        let said = lines.enumerated().map { i, row in
            i == 0 ? row.text.components(separatedBy: " · ")[0] : row.text
        }
        return lines.enumerated().filter { i, row in !said[..<i].contains { $0.contains(row.text) } }.map(\.element)
    }
}
