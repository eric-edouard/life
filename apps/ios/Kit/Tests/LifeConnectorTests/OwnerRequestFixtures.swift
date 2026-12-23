/// A `read_pending_owner_requests` reply holding `requests`, as JSON.
func pendingRequests(_ ownerRequests: [String]) -> String {
    #"{"requestsForOwner":[\#(ownerRequests.joined(separator: ","))],"counts":{},"total":\#(ownerRequests.count),"deadlinesToday":0,"waiting":\#(ownerRequests.count)}"#
}

func requestForOwnerJSON(
    pushId: String, title: String = "Book the movers for Saturday", question: String = "Book them?",
    asker: String = "codex", extra: String = ""
) -> String {
    #"{"ref":"dec_\#(pushId)","cardVersion":"0000000000000000","pushId":"\#(pushId)","group":"agent question","title":"\#(title)","question":"\#(question)","asker":"\#(asker)","options":[],"clips":[],"likelyPeople":[],"links":[]\#(extra)}"#
}
