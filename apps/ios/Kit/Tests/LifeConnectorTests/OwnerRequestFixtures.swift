/// A `read_pending_owner_requests` reply holding `decisions`, as JSON.
func inbox(_ decisions: [String]) -> String {
    #"{"decisions":[\#(decisions.joined(separator: ","))],"counts":{},"total":\#(decisions.count),"deadlinesToday":0}"#
}

func requestForOwnerJSON(
    pushId: String, title: String = "Book the movers for Saturday", question: String = "Book them?",
    asker: String = "codex", extra: String = ""
) -> String {
    #"{"ref":"dec_\#(pushId)","cardVersion":"0000000000000000","pushId":"\#(pushId)","group":"agent question","title":"\#(title)","question":"\#(question)","asker":"\#(asker)","options":[],"clips":[],"likelyPeople":[],"links":[]\#(extra)}"#
}
