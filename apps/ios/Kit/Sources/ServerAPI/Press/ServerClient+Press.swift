import Foundation
import LifeWire
import Wire

extension ServerClient {
    public func pressTurns(_ ogg: Data, from: Date, to: Date) async throws -> [MainSessionRequest.Press.Turn] {
        struct Hearing: Decodable { let turns: [MainSessionRequest.Press.Turn] }
        var request = try request("dictation/press", method: "POST")
        request.url?.append(queryItems: [
            URLQueryItem(name: "from", value: from.formatted(.wire)),
            URLQueryItem(name: "to", value: to.formatted(.wire)),
        ])
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 30
        return try decode(Hearing.self, try await send(request, body: ogg)).turns
    }
}
