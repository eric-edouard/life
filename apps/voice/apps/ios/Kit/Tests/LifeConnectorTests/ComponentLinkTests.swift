import Foundation
import Testing

@testable import LifeConnector

@Test func aComponentLinkOpensOnlyInADebugBuildAndOnlyWhole() throws {
    let props = #"{"columns":["Bags"],"rows":[["3"]]}"#.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    let url = try #require(
        URL(string: "life://component/answer%20block%3A%20table?state=unfolded&layout=pager&props=\(props)"))
    let link = try #require(ComponentLink(url: url, isDebugBuild: true))
    #expect(link.list == "answer block" && link.kind == "table")
    #expect(link.state == "unfolded")
    #expect(link.props == Data(#"{"columns":["Bags"],"rows":[["3"]]}"#.utf8))
    #expect(ComponentLink(url: url, isDebugBuild: false) == nil)
    // Legacy lifelog:// and dev life-dev:// schemes stay accepted.
    for scheme in ["lifelog", "life-dev"] {
        let alt = try #require(
            URL(string: "\(scheme)://component/answer%20block%3A%20table?state=unfolded&layout=pager&props=\(props)"))
        #expect(ComponentLink(url: alt, isDebugBuild: true)?.kind == "table")
    }
    for bad in [
        "life://component/answer%20block%3A%20table?props=%7Bnot",
        "life://component/table",
        "life://open/answer%20block%3A%20table",
    ] {
        #expect(ComponentLink(url: try #require(URL(string: bad)), isDebugBuild: true) == nil)
    }
}
