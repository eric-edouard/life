import Foundation
import LifeWire
import Testing

@Suite("ChatFormatting")
struct ChatFormattingTests {
    private struct FixtureFile: Decodable {
        struct Span: Decodable {
            let text: String
            let styles: [String]
            let href: String?
        }
        struct Case: Decodable {
            let id: String
            let syntax: String
            let features: [String]
            let input: String
            let plain: String
            let spans: [Span]
        }
        let cases: [Case]
    }

    @Test func sharedFixtureCasesExerciseRealRunRenderer() throws {
        let testFile = URL(fileURLWithPath: #filePath)
        // apps/ios/Kit/Tests/LifeConnectorTests/ChatFormattingTests.swift -> repo root
        let repoRoot =
            testFile
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let fixtureURL = repoRoot.appendingPathComponent("fixtures/messaging-formatting-cases.json")
        let data = try Data(contentsOf: fixtureURL)
        let fixture = try JSONDecoder().decode(FixtureFile.self, from: data)
        #expect(!fixture.cases.isEmpty)
        for item in fixture.cases {
            let syntax = ChatFormatting.Syntax(rawValue: item.syntax) ?? .markdown
            #expect(
                ChatFormatting.plainText(item.input, syntax: syntax) == item.plain,
                "Plain mismatch: \(item.id)"
            )
            let channel = item.syntax == "whatsapp" ? "whatsapp" : "telegram"
            let runs = ChatFormatting.renderMessageStyledRuns(
                item.input, formatting: item.features, channel: channel, showLinkDestinations: false
            )
            for span in item.spans {
                for style in span.styles {
                    switch style {
                    case "bold":
                        #expect(
                            runs.contains { $0.text == span.text && $0.styles.contains(.bold) },
                            "\(item.id): missing bold run for \(span.text)"
                        )
                    case "italic":
                        #expect(
                            runs.contains { $0.text == span.text && $0.styles.contains(.italic) },
                            "\(item.id): missing italic run for \(span.text)"
                        )
                    case "strikethrough":
                        #expect(
                            runs.contains { $0.text == span.text && $0.styles.contains(.strikethrough) },
                            "\(item.id): missing strikethrough run for \(span.text)"
                        )
                    case "underline":
                        #expect(
                            runs.contains { $0.text == span.text && $0.styles.contains(.underline) },
                            "\(item.id): missing underline run for \(span.text)"
                        )
                    case "spoiler":
                        #expect(
                            runs.contains { $0.text == span.text && $0.styles.contains(.spoiler) },
                            "\(item.id): missing spoiler run for \(span.text)"
                        )
                    case "inline_code":
                        #expect(
                            runs.contains { $0.text == span.text && $0.styles.contains(.inlineCode) },
                            "\(item.id): missing inline_code run for \(span.text)"
                        )
                    case "link":
                        #expect(
                            runs.contains { $0.text == span.text && $0.linkURL?.absoluteString == span.href },
                            "\(item.id): missing link run for \(span.text)"
                        )
                    default:
                        break
                    }
                }
            }
            if item.id == "unsafe-and-matrix-to-links-blocked" || item.id == "misleading-link-label-degrades" {
                #expect(runs.allSatisfy { $0.linkURL == nil }, "\(item.id): blocked link must not produce linkURL")
            }
        }
    }

    @Test func approvalRendererPreservesUnsupportedPunctuationShowsFullDestinationsAndBlocksMisleadingDomains() {
        // Unsupported punctuation & unsupported fenced code blocks stay visible alongside supported formatting
        let mixed = ChatFormatting.renderMessageStyledRuns(
            "**yes** <u>literal</u> ||stay||\n\n```js\nconst x = 1;\n```",
            formatting: ["bold"],
            channel: "whatsapp",
            showLinkDestinations: true
        )
        #expect(mixed.map(\.text).joined() == "yes <u>literal</u> ||stay||\n\n```js\nconst x = 1;\n```")
        #expect(mixed.contains { $0.text == "yes" && $0.styles.contains(.bold) })

        // Outer formatting delimiter spanning a URL containing the same delimiter does NOT close inside the URL
        let outerURL = ChatFormatting.renderMessageStyledRuns(
            "*See https://example.org/a*/@Sam here* hi",
            formatting: ["bold"],
            channel: "whatsapp"
        )
        #expect(outerURL.map(\.text).joined() == "See https://example.org/a*/@Sam here hi")
        #expect(outerURL.contains { $0.text == "See https://example.org/a*/@Sam here" && $0.styles.contains(.bold) })

        // Leading underscore before URL protects internal `_`, and trailing closing delimiter after URL still closes formatting
        let leadingUnderURL = ChatFormatting.renderMessageStyledRuns(
            "_https://example.org/a_/@Sam here_ hi",
            formatting: ["italic"],
            channel: "whatsapp"
        )
        #expect(leadingUnderURL.map(\.text).joined() == "https://example.org/a_/@Sam here hi")
        #expect(
            leadingUnderURL.contains { $0.text == "https://example.org/a_/@Sam here" && $0.styles.contains(.italic) })

        let trailingBoldURL = ChatFormatting.renderMessageStyledRuns(
            "**See https://example.org/a** hi",
            formatting: ["bold"],
            channel: "telegram"
        )
        #expect(trailingBoldURL.map(\.text).joined() == "See https://example.org/a hi")
        #expect(trailingBoldURL.contains { $0.text == "See https://example.org/a" && $0.styles.contains(.bold) })

        // Misleading domains regardless of TLD (.com, .store, .zip) are rejected
        #expect(ChatFormatting.isMisleadingLinkLabel("example.com", href: "https://other.org/a"))
        #expect(ChatFormatting.isMisleadingLinkLabel("example.store", href: "https://other.org/a"))
        #expect(ChatFormatting.isMisleadingLinkLabel("example.zip", href: "https://other.org/a"))
        #expect(!ChatFormatting.isMisleadingLinkLabel("example.com", href: "https://example.com/docs"))
        #expect(!ChatFormatting.isSafeOutboundURL("javascript:alert(1)"))
        #expect(!ChatFormatting.isSafeOutboundURL("https://matrix.to/#/@wa_ana:life.local"))

        // Approval drafts reveal the full destination URL even when the label mentions the host
        let approvalRuns = ChatFormatting.renderMessageStyledRuns(
            "See [docs](https://example.com/secret?x=1) and [example.com](https://example.com/phish)",
            formatting: ["inline_link"],
            channel: "telegram",
            showLinkDestinations: true
        )
        let rendered = approvalRuns.map(\.text).joined()
        #expect(rendered.contains("docs (https://example.com/secret?x=1)"))
        #expect(rendered.contains("example.com (https://example.com/phish)"))

        // Plain sentences (including ones with periods or decimals) bypass AST parsing cleanly
        #expect(!ChatFormatting.mayContainFormatting("See you at 7pm tonight!"))
        #expect(!ChatFormatting.mayContainFormatting("See you tomorrow. Version 2.5 is ready."))
        #expect(!ChatFormatting.mayContainFormatting("1.5 hours left."))
        #expect(ChatFormatting.mayContainFormatting("1. First item"))
        #expect(ChatFormatting.mayContainFormatting("Intro\n12. Twelfth item"))
        #expect(ChatFormatting.mayContainFormatting("*bold*"))

        // 500-message scroll-fling throughput stays well inside 120fps frame budget (8.3ms/frame)
        let samples = (0..<100).map { i -> String in
            switch i % 4 {
            case 0: "See you at \(i)pm tomorrow. Sounds good."
            case 1: "*Update #\(i)*: check _this_ and `code_\(i)` please."
            case 2: "1. Item \(i)\n2. Next *bold* item"
            default: "> Quote \(i)\nReply with ~strike~"
            }
        }
        let features = ["bold", "italic", "strikethrough", "inline_code", "blockquote", "ordered_list"]
        let start = ContinuousClock.now
        for _ in 0..<5 {
            for msg in samples where ChatFormatting.mayContainFormatting(msg) {
                _ = ChatFormatting.renderMessageStyledRuns(msg, formatting: features, channel: "whatsapp")
            }
        }
        let elapsed = ContinuousClock.now - start
        #expect(elapsed < .seconds(2))
    }

    @Test func chatTakesAndDraftDecodeOptionalFormatting() throws {
        let takesJSON = """
            {"file":true,"mentions":true,"reaction":true,"reply":true,"typing":false,"readReceipts":false,"edit":false,"unsend":false,"formatting":["bold","italic","unordered_list"]}
            """
        let takes = try JSONDecoder().decode(ChatTakes.self, from: Data(takesJSON.utf8))
        #expect(takes.formatting == ["bold", "italic", "unordered_list"])

        let plainTakesJSON = """
            {"file":true,"mentions":false,"reaction":false,"reply":false,"typing":false,"readReceipts":false,"edit":false,"unsend":false}
            """
        let plainTakes = try JSONDecoder().decode(ChatTakes.self, from: Data(plainTakesJSON.utf8))
        #expect(plainTakes.formatting == nil)
    }
}
