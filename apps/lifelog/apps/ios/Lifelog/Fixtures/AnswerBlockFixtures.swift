#if DEBUG
    import LifeConnector
    import UIKit

    /// Fictional scenes from the answer-block comparison board; decoded by the real semantic block reader.
    struct AnswerBlockFixture: Identifiable {
        let id: String
        let kind: String
        let label: String
        let ask: String
        let headline: String
        let context: String
        let blocks: [LifeBlock]
        let open: [String]
        let states: [String]
        let chosen: String?
        let show: Bool
        let photo: Int?
        let missing: [Int]
        let failed: Bool
        let needs: Bool
        let values: Bool
        let slow: Bool

        private init(_ line: String) {
            let data = Data(line.utf8)
            let scene = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            id = scene["id"] as? String ?? ""
            kind = scene["kind"] as? String ?? ""
            label = scene["label"] as? String ?? ""
            ask = scene["ask"] as? String ?? ""
            headline = scene["headline"] as? String ?? ""
            context = scene["context"] as? String ?? ""
            open = scene["open"] as? [String] ?? (kind == "mixed" ? ["bike"] : [])
            states = scene["states"] as? [String] ?? []
            chosen = scene["chosen"] as? String
            show = scene["show"] as? Bool ?? false
            photo = scene["photo"] as? Int
            missing = scene["missing"] as? [Int] ?? []
            failed = scene["failed"] as? Bool ?? false
            needs = scene["needs"] as? Bool ?? false
            values = scene["variantKind"] as? String == "value"
            slow = scene["slow"] as? Bool ?? false
            let entries = scene["blocks"] as? [[String: Any]] ?? [scene]
            blocks = entries.compactMap { entry in
                guard let kind = entry["kind"] as? String, let body = entry["body"], !(body is NSNull) else {
                    return nil
                }
                let payload = kind == "parties" ? ["people": body] : body
                guard let json = try? JSONSerialization.data(withJSONObject: payload, options: .fragmentsAllowed) else {
                    return nil
                }
                guard let block = LifeBlock(kind: kind == "parties" ? "which_person" : kind, json: json) else {
                    preconditionFailure("Invalid fictional answer block: \(kind)")
                }
                return block
            }
        }

        static let all = [
            #"{"id":"receipt","kind":"document","label":"Receipt · with total","ask":"Can you show the café receipt?","headline":"Here’s the café receipt.","body":{"kind":"receipt","title":"Juniper Café","lines":["2 December 2026","2 × espresso · 6 €","1 × pastry · 4 €"],"total":"10 €","from":"life:msg:example|1"},"context":"From the receipt they sent you."}"#,
            #"{"id":"booking","kind":"document","label":"Booking · no total","ask":"Where’s my room booking?","headline":"Your room is booked.","body":{"kind":"booking","title":"The Willow Inn","lines":["Arrival 4 Dec","Departure 6 Dec","Reservation JN-2407","1 double room"],"from":"life:msg:example|1"},"context":"Keep the reservation number to hand."}"#,
            #"{"id":"ticket","kind":"document","label":"Ticket","ask":"Find my concert ticket.","headline":"Here’s your ticket.","body":{"kind":"ticket","title":"Northbridge Quartet","lines":["6 December · 7:30 pm","Row B · Seat 14","Ticket NQ-041"],"from":"life:msg:example|1"},"context":"The doors open at 7 pm."}"#,
            #"{"id":"invoice","kind":"document","label":"Invoice · long lines","ask":"Show me the workshop invoice.","headline":"The invoice is for the bike repair.","body":{"kind":"invoice","title":"Juniper Cycle Workshop","lines":["Invoice JC-102","Rear wheel alignment","Replacement brake pads","Labour · 35 €","Parts · 18 €"],"total":"53 €","from":"life:msg:example|1"},"context":"Copied as it was sent."}"#,
            #"{"id":"other","kind":"document","label":"Other paper · one line","ask":"What did the library give me?","headline":"It’s a return slip.","body":{"kind":"other","title":"Book return","lines":["Returned 1 December"],"from":"life:msg:example|1"},"context":"No amount is written on it."}"#,
            #"{"id":"document-missing","kind":"failure","label":"Document unavailable","ask":"Show the bike repair invoice.","headline":"I found the message, not the invoice.","body":null,"context":"The attachment is no longer available. I can’t show a copy."}"#,
            #"{"id":"items-single","kind":"items","label":"One item · open","ask":"What do I need to do about the bike?","headline":"One thing still needs you.","body":["life:card:bike"],"context":"The workshop has asked for your answer.","open":["bike"]}"#,
            #"{"id":"items-list","kind":"items","label":"Several items · folded","ask":"Anything for me today?","headline":"Three things need you.","body":["life:card:bike","life:card:library","life:card:parcel"],"context":"Most pressing first."}"#,
            #"{"id":"items-open","kind":"items","label":"Several items · unfolded","ask":"Anything for me today?","headline":"Three things need you.","body":["life:card:bike","life:card:library","life:card:parcel"],"context":"Each opens here in the answer.","open":["bike","library"]}"#,
            #"{"id":"items-states","kind":"items","label":"Live, changed and settled","ask":"What happened to those tasks?","headline":"Here’s where they stand.","body":["life:card:bike","life:card:library","life:card:parcel","life:card:room","life:card:repair","life:card:keys"],"context":"The same items update wherever you see them.","states":["settled","later","under_way","waiting_on_someone","outdated","queued"]}"#,
            #"{"id":"items-missing","kind":"failure","label":"Items no longer resolve","ask":"What was waiting on me last week?","headline":"Those items aren’t available now.","body":null,"context":"I can’t tell from this reading whether they were completed."}"#,
            #"{"id":"phrase","kind":"phrase","label":"Phrase · ready to show","ask":"How do I ask for water in French?","headline":"Here’s what to say.","body":{"lang":"fr","text":"Puis-je avoir un verre d’eau, s’il vous plaît ?","mine":"May I have a glass of water, please?","to":"the waiter"},"context":"To the waiter."}"#,
            #"{"id":"phrase-shown","kind":"phrase","label":"Phrase · shown in turn","ask":"How do I ask for water in French?","headline":"Here’s what to say.","body":{"lang":"fr","text":"Puis-je avoir un verre d’eau, s’il vous plaît ?","mine":"May I have a glass of water, please?","to":"the waiter"},"context":"Tap anywhere on the phrase to return.","show":true}"#,
            #"{"id":"phrase-long","kind":"phrase","label":"Long phrase · wraps","ask":"How do I ask for a quieter room?","headline":"Show this at reception.","body":{"lang":"fr","text":"Serait-il possible d’avoir une chambre plus calme, loin de l’ascenseur et de la rue, s’il vous plaît ?","mine":"Could I have a quieter room, away from the lift and the street, please?"},"context":"To the receptionist."}"#,
            #"{"id":"pictures-one","kind":"pictures","label":"One photo","ask":"Show me the bike photo.","headline":"Here it is.","body":["life:file:example:1"],"context":"From the workshop on 30 November."}"#,
            #"{"id":"pictures-many","kind":"pictures","label":"Several photos","ask":"Show me the garden photos.","headline":"Three photos from yesterday.","body":["life:file:example:1","life:file:example:2","life:file:example:3"],"context":"From your garden album."}"#,
            #"{"id":"pictures-focused","kind":"pictures","label":"Photo · enlarged in turn","ask":"Show me the garden photos.","headline":"Three photos from yesterday.","body":["life:file:example:1","life:file:example:2","life:file:example:3"],"context":"From your garden album.","photo":0}"#,
            #"{"id":"pictures-partial","kind":"pictures","label":"One photo missing","ask":"Show me the garden photos.","headline":"Two photos are available.","body":["life:file:example:1","life:file:example:2","life:file:example:3"],"context":"I couldn’t recover the third photo.","missing":[1]}"#,
            #"{"id":"pictures-missing","kind":"failure","label":"No photo available","ask":"Show me the garden photos.","headline":"I found the reference, not the photo.","body":null,"context":"The image is no longer available. I won’t substitute another."}"#,
            #"{"id":"pictures-parties","kind":"parties","label":"Current Swift · people by ref","ask":"Who was at pottery class?","headline":"These are the people I could identify.","body":[{"name":"Mika Vale","line":"Your bike mechanic"},{"name":"Mika Lune","line":"From the pottery class"},{"name":"Mika Grey","line":"At the library"}],"context":"Tap a face to ask about that person."}"#,
            #"{"id":"place","kind":"place","label":"Place · Maps","ask":"Where is my bike workshop?","headline":"This is the workshop you use.","body":{"name":"Juniper Cycle Workshop","address":"17 Willow Lane, Northbridge"},"context":"Open Maps for directions."}"#,
            #"{"id":"place-long","kind":"place","label":"Place · long address","ask":"Where’s the pottery studio?","headline":"The studio is on the second floor.","body":{"name":"Northbridge Community Arts Studio","address":"Second floor, East Courtyard, 124–128 Long Meadow Avenue, Northbridge"},"context":"Open Maps for directions."}"#,
            #"{"id":"question-two","kind":"question","label":"Two answers · recommendation","ask":"When is the library pickup?","headline":"Does tomorrow work?","body":{"answers":["Today","Tomorrow"],"recommended":"Tomorrow"},"context":"The books are held until Friday."}"#,
            #"{"id":"question-three","kind":"question","label":"Three answers · no recommendation","ask":"Help me choose a time.","headline":"What time works for you?","body":{"answers":["Morning","Afternoon","Evening"]},"context":"Any of these is possible."}"#,
            #"{"id":"question-four","kind":"question","label":"Four answers · long labels","ask":"Find a pottery class.","headline":"Which day suits you?","body":{"answers":["Monday evening","Tuesday morning","Thursday evening","Saturday afternoon"],"recommended":"Saturday afternoon"},"context":"All four classes have space."}"#,
            #"{"id":"question-value","kind":"question","label":"Value pills · one row","ask":"How many guests should I reserve for?","headline":"How many seats?","body":{"answers":["2","3","4","5"]},"context":"The café has space.","variantKind":"value"}"#,
            #"{"id":"question-chosen","kind":"question","label":"Question · answered in place","ask":"When is the library pickup?","headline":"Does tomorrow work?","body":{"answers":["Today","Tomorrow"],"recommended":"Tomorrow"},"context":"The books are held until Friday.","chosen":"Tomorrow"}"#,
            #"{"id":"question-failed","kind":"question","label":"Question · tap failed","ask":"When is the library pickup?","headline":"Does tomorrow work?","body":{"answers":["Today","Tomorrow"],"recommended":"Tomorrow"},"context":"The books are held until Friday.","failed":true}"#,
            #"{"id":"person-two","kind":"which_person","label":"Two people · initials","ask":"Did Mika reply?","headline":"Which Mika?","body":{"people":[{"name":"Mika Vale","line":"Your bike mechanic"},{"name":"Mika Lune","line":"From the pottery class"}]},"context":"Tap the person you mean."}"#,
            #"{"id":"person-four","kind":"which_person","label":"Four people","ask":"Did Mika reply?","headline":"Which Mika?","body":{"people":[{"name":"Mika Vale","line":"Your bike mechanic"},{"name":"Mika Lune","line":"From the pottery class"},{"name":"Mika Grey","line":"At the library"},{"name":"Mika Sol","line":"Your neighbour"}]},"context":"Tap the person you mean."}"#,
            #"{"id":"person-chosen","kind":"which_person","label":"Person · chosen","ask":"Did Mika reply?","headline":"Which Mika?","body":{"people":[{"name":"Mika Vale","line":"Your bike mechanic"},{"name":"Mika Lune","line":"From the pottery class"}]},"context":"Tap the person you mean.","chosen":"Mika Vale"}"#,
            #"{"id":"settings-keys","kind":"settings","label":"Focused settings","ask":"Can I change how Life looks?","headline":"Change it here.","body":{"keys":["appear","faceid"]},"context":"These settings live on this phone."}"#,
            #"{"id":"settings-all","kind":"settings","label":"All settings · one turn","ask":"Show my settings.","headline":"Your settings","body":{},"context":"Changes stay here in the thread."}"#,
            #"{"id":"settings-attention","kind":"settings","label":"Settings · needs attention","ask":"Show what needs fixing.","headline":"Notifications are off.","body":{"keys":["needs","appear"]},"context":"Life can’t bring you asks while notifications are off.","needs":true}"#,
            #"{"id":"settings-offer","kind":"settings","label":"One offered switch","ask":"I’m busy until Monday.","headline":"Keep pottery asks quiet until Monday?","body":{"keys":[],"offer":{"key":"quiet","label":"Hold pottery asks until Monday"}},"context":"You can still ask Life anything."}"#,
            #"{"id":"settings-offered","kind":"settings","label":"Offer · accepted","ask":"I’m busy until Monday.","headline":"Keep pottery asks quiet until Monday?","body":{"keys":[],"offer":{"key":"quiet","label":"Hold pottery asks until Monday"}},"context":"You can still ask Life anything.","chosen":"Asked"}"#,
            #"{"id":"table-total","kind":"table","label":"Table · total","ask":"What did the class supplies cost?","headline":"Here’s the breakdown.","body":{"columns":["Supplies","EUR"],"rows":[["Clay",18],["Glaze",12],["Brushes",9]],"total":39,"from":"life:msg:example|2"},"context":"From the supply receipt."}"#,
            #"{"id":"table-four","kind":"table","label":"Table · four columns","ask":"How much clay did I order?","headline":"Your clay order","body":{"columns":["Type","Bags","kg","EUR"],"rows":[["White",2,10,18],["Red",1,5,11],["Grey",3,15,27]],"total":56,"from":"life:msg:example|2"},"context":"From the workshop order."}"#,
            #"{"id":"table-one","kind":"table","label":"Table · one column, no total","ask":"Which reference numbers were used?","headline":"These are the references.","body":{"columns":["Reference"],"rows":[["JN-2407"],["JC-102"],["NQ-041"]],"from":"life:msg:example|2"},"context":"As written on the three slips."}"#,
            #"{"id":"table-one-total","kind":"table","label":"Table · one numeric column","ask":"How many pots did we order?","headline":"9 pots in all.","body":{"columns":["Pots"],"rows":[[2],[4],[3]],"total":9,"from":"life:msg:example|2"},"context":"From the order slip."}"#,
            #"{"id":"table-long","kind":"table","label":"Table · long list, scroll","ask":"What did I spend on supplies?","headline":"Your supply purchases","body":{"columns":["Item","EUR"],"rows":[["Supply pack 1",1],["Supply pack 2",2],["Supply pack 3",3],["Supply pack 4",4],["Supply pack 5",5],["Supply pack 6",6],["Supply pack 7",7],["Supply pack 8",8],["Supply pack 9",9],["Supply pack 10",10],["Supply pack 11",11],["Supply pack 12",12],["Supply pack 13",13],["Supply pack 14",14],["Supply pack 15",15],["Supply pack 16",16],["Supply pack 17",17],["Supply pack 18",18],["Supply pack 19",19],["Supply pack 20",20],["Supply pack 21",21],["Supply pack 22",22],["Supply pack 23",23],["Supply pack 24",24],["Supply pack 25",25],["Supply pack 26",26],["Supply pack 27",27],["Supply pack 28",28],["Supply pack 29",29],["Supply pack 30",30],["Supply pack 31",31],["Supply pack 32",32],["Supply pack 33",33],["Supply pack 34",34],["Supply pack 35",35],["Supply pack 36",36],["Supply pack 37",37],["Supply pack 38",38],["Supply pack 39",39],["Supply pack 40",40]],"total":820,"from":"life:msg:example|2"},"context":"All 40 recorded lines, in source order."}"#,
            #"{"id":"mixed","kind":"mixed","label":"Mixed · one answer, several blocks","ask":"What do I need for my bike repair?","headline":"The workshop is ready for you.","body":null,"context":"Take the invoice and go to the workshop.","blocks":[{"kind":"document","body":{"kind":"invoice","title":"Juniper Cycle Workshop","lines":["Invoice JC-102","Rear wheel alignment","Replacement brake pads"],"total":"53 €","from":"life:msg:example|1"}},{"kind":"place","body":{"name":"Juniper Cycle Workshop","address":"17 Willow Lane, Northbridge"}},{"kind":"items","body":["life:card:bike"]}]}"#,
            #"{"id":"working","kind":"working","label":"Answer · working","ask":"What did I spend on supplies?","headline":"","body":null,"context":""}"#,
            #"{"id":"slow","kind":"working","label":"Answer · slow","ask":"What did I spend on supplies?","headline":"","body":null,"context":"","slow":true}"#,
            #"{"id":"offline","kind":"failure","label":"Answer · offline","ask":"What did I spend on supplies?","headline":"Your Mac isn’t answering.","body":null,"context":"Your ask will go when it reconnects."}"#,
            #"{"id":"partial","kind":"failure","label":"Answer · partial evidence","ask":"What did I spend on supplies?","headline":"I can confirm 18 € for clay.","body":null,"context":"I couldn’t read the other receipts, so I don’t know the total."}"#,
            #"{"id":"failed","kind":"failure","label":"Answer · failed read","ask":"What did I spend on supplies?","headline":"I couldn’t answer that.","body":null,"context":"The receipts couldn’t be read. Tap your question to try again."}"#,
        ].map { AnswerBlockFixture($0) }

        // Local illustrations from the board, embedded only in debug builds.
        static func photo(_ index: Int, bike: Bool) -> UIImage? {
            let encoded = images[bike ? 3 : index]
            return Data(base64Encoded: encoded, options: .ignoreUnknownCharacters).flatMap(UIImage.init(data:))
        }

        private static let images = [
            """
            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
            """,
            """
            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
            3TXzFfZpnxq64l+dgXbjvg6vSf8A9LT4cuJOW1la/um+5ryf1MpJaOWO1ZpOpAASqAAAAAAAAAADof8A21/8b7znh0P/ALa/+N95
            zwpX7Up9gALrgAAAAAAABMcL4scrXaudbxqTsa+bu+tohyd4PujVrvK38bXKC+fo/uIdcOpvG18JDF01W1Ky2TSl3JEeTGFm1PHj
            Cc1CUFt16bmTybXrTdHtS0czDeK01LmhLufgaVtUL6Z1WLmhOLjJeKZJ6llQtUa63zJPdsj20lu+iRfBN5pE37I5jlyrIqdGTbS+
            rrm4v6HsYzPm2q/PyLo91lkpL6W2YDS8Ge+AABAAAAAAAAAAAAAAAADofCn9i7f9z7DnhI4mvalg4TxMfJ5KHvvHki+/v6tbkcVi
            NKxGtr3+SzChbq2blyW8seuMI+Tk319UX6zp5zD8lmbCrVs3Dk9nkVxnHzcW+nqk/UdPKz29PBr0YJXS5vc9EZKp88Xv3oxyplze
            56oyVV8kXv3s8/D83yf3008MGqYUNR0nKw5rdXVyh8z26P1n5/P0BqubDTtJysyb2VNcpfO9ui9Z+fz0qsHk63AACzIAAAAAAAAA
            AC9+2GF/y+9jezKO37Dbs+0XNvv3bb7lEAIiNIiNAAJSAAAAAAAAGzp0L7NSx4YrUb3Ncjb2W5rH1NxaaezXc0B1p1WVxirEubbq
            49255IzhjX4a1hPCy5f0qEdt99nYvFef/wBNjTaNQq1bIxM2ztaIwU6bVFJyW/c9vSjnv9b8fmxrWTttkDxBqk+wtwMGMrsmUG7O
            zW/Zw9O/mRutarqluu3aXh2SS7Ts4RrW0n9JYcPGw+D9DnkZElO+fWcl3zl6Iry/+k70rm8yJrqn25qDNmZLzMy3IlCFbtk5csFs
            kYS7EAAAAAAAAAAAAAAAAAAAAAJbhiNsuI8R05UcayM+aM5en9Xz37jt9GTC+K2aUvTE/PcZOMlKLaae6a9B0bhvXIa9gSwsuTWV
            CPVp7Oa+Un6Gilv1emW2Kd/ToZ5sshVXKyycYQit5Sk9kl5sqmhz1fCeVj5ubZkwjNdjZPZtx28fEo0p6zxVrVmHbmXWUwsfNzP3
            EIp9+y6blY5af+uv1Ce4w1vJ4kxrsTRqp3YGK1K+2P8AeS9CXil3/wA9eenR9Y1PF4U0evCwort5R2rj37eM5HOpzlZOU5NylJ7t
            v0svVkm85J9peQAWQAAAAAAAAAAAAAAAAAAAAAAAAAADJj5FuJkQvom4WVveMl6GdS4f1yrW8BWLaN8OlsPB+K8mcpLf+T38/wAz
            92vtKWjhS8cLJVp2JpGXn6zlTjz2Ny5n+hHwXm/4FA17W7tbz3bLeNMOlVfyV4/OyS4z1m7L1OeAt4Y+PLbl3+FLxZWRWPuSsfcg
            ALrgAAAAAAAAAAAAAAAAAAAAAZcbJtw8mvIom4W1veMkYgB1nQdZr1rTlfFctsfc2Q8JfgamRbg8I6TZYkp3XSckv0rZv7l/PUjv
            ye/mGZ+8X2FU17Ur9S1a6y+XSEnCEV3RSZyivOnKK86amZmX5+XZk5E3Oyx7t/cvIwAHV1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            t/5Pfz/M/dr7SoFv/J7+f5n7tfaVt0rbpCcS/wBpc794RZKcS/2lzv3hFkx0mOgAEpAAAAAAAAAAAAAAAAAAAAAAAAX38nv5hmfv
            F9hSc38/yP3kvtZdvye/mGZ+8X2FJzfz/I/eS+1lI7lSO5YAAXXAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAnuFtcxtEysizJhbNWQU
            V2aT9Pm0QIImNomNt3V8yvP1fJyqlKMLZ8yUl1NIAJAASAAAAAAAAAAAAAAAAAAAAAAAAJ7h7if2hx7qvYnsjtZKW/acu3T5mQl9
            nbZFlu23PJy28N2eARpGgAEpAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//9k=
            """,
            """
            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
            ro0fCP8AhvzfRS5Yiimas2trEzcrimYaRUFvVBna6seIdu/oAbPLAAAAAAAAAAAAAAAAAAFvVBb2N3o9Th/dt7bXg96fc7Oe+FiV
            3g96fc7Oe+FidWH5FMX+gA6HKMGb935HZ1d0s7Bm/d+R2dXdKtX1K1HNCngPJe+qADZiAAAAAAM2H6bY7SnvYWbD9NsdpT3hC0gM
            Wy06N902fzf3SnIOjfdNn8390pz1bfJDwrvPV/YAuzGj4R/w35vo3jR8I/4b830Y3vzl0Yb9Y/3RpFQW9UHHa6teIdu/oAbPLAAA
            AAAAAAAAAAAAAAAFvQuB/B2rW9Ti5epnyPHmKrkzzVz0U/59yaxux9PU4fHNt7bXg96fc7Oe+FiV3g96fc7Oe+FidWH5FMX+gA6H
            KMGb935HZ1d0s7Bm/d+R2dXdKtX1K1HNCngPJe+qADZiAAAAAAM2H6bY7SnvYWbD9NsdpT3hC0gMWy06N902fzf3SnIOjfdNn839
            0pz1bfJDwrvPV/YAuzGj4R/w35vo3jR8I/4b830Y3vzl0Yb9Y/3RpFQW9UHHa6teIdu/oAbPLAAAAAAAAAAAAAAAAGz0LQsrXc+M
            exHFop5bl2Y5KI/z6oNH0f8A1HIp8fe8mxo+1cmmZmfdERzy6ZpmZoWk4VOLiXYot08szxKt6p9cztyymMusr005tnpunY+lYFvE
            xaOLbtx8ap6Zn3ueL3/r+m+0/wDhV/hRGV+YnLJ6uC7tnu3duWauNbuVUTMbb0zsyeW5XtN755YBhEzDummJ+4Z/Lcr2m988nluV
            7Te+eWANU+TRT4Z/Lcr2m988vlWZk1UzTVkXZiY2mJrnlYQ1T5NNPgAQsqADZiAAAAAAM2H6bY7SnvYWbD9NsdpT3hC0gMWzLRlZ
            FuiKKL92imOaKa5iHry3K9pvfPLAJ1T5V00+Gfy3K9pvfPJ5ble03vnlgDVPk0U+Gfy3K9pvfPLHcv3b23jbtdzbm41Uzs8BnJFM
            R9QKgt6p3bVdm7Vbrjaqmdpa2urzeIdu/p4AbPLAAAAAAAABcb2Hj5H+7Zoqn17cv6oVzQcSr7M3KOqd4/qzi5HVpNuVbG9ng7T+
            7kzHXRv9XyODkdOVM/k/5TrpV0S0YsNHB/Hj7dy5V1bQmWdMxLHLRYpmfXVy96JuQmLcq1j4OTlT+ytTMfzTyR+rc4ehWrW1eRPj
            av5f3Y/y2wzmuZaRREPkRFMRERERHRD6Ci4jpCOh34Pu2AB3gAAAAAKgA2YgAAAAADNh+m2O0p72Fmw/TbHaU94QtIDFsAAAAAAI
            +p6bTm2+PRtTepjkn1+6UhITE5f9h5+MjPLdSq6Krdc0V0zTVTO0xLytefptrOo3nzLsRyVx9VbysO9iXOJdo29U9EuimqKnk1Uz
            DAAuqAAAAAAu4DkdQAAAAAAAAjpCOh34Pu2AB3gAAAAAKgA2YgAAAAADNh+m2O0p72Fmw/TbHaU94QtIDFsAAAAAAJCOkEODGdu4
            83LVF6iaLlEV0z0TD0JcDSZegRO9WLXt+Cr6S1N/Fv41W161VR755v1XF8mImNpjeJ6JaRcmPtnNESpItd3SsO9yzYppn108nci1
            8HsefsXblPXtK8XIU/jlXhvJ4OR0ZU/J/wAvscHKenJmeqjb6p10o0S0QsdvQMWn7VVyv47QmWcDFx+W3YoifXMbz+som5C0W5SA
            GDYAAAAAAAAR0hHQ78H3bAA7wAAAAAFQAbMQAAAAABmw/TbHaU97CzYfptjtKe8IWkBi2AAAAAAEhHSCHBjO3cAS4AAAAAAAAAAA
            AAAAAAABHSEdDvwfdsADvAAAAAAVABsxAAAAAAGbD9NsdpT3sLNh+m2O0p7whaQGLYAAAAAASEdIIcGM7dwBLgAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
            AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf//Z
            """,
            """
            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
            qd9FAIKACRUAAAAAAADQqFZkqai6/GS/4Ibcbl9nB7TJnib4IZOXaTERVbKQGwW/uful6vqcePWqlMKqxJ2Nj4GuvU+CAmoM+mvA
            P3d9srAqp8xHiJY+NEem9Y5yqeWxYjPyvc30LYQjHZLJLaLXBWkCtVKXVFhzsbFwOdfJ8FOxJ3aTMNUbNwGRm/uZuXdX0JlbgyZm
            aUlYk5NMgQktc9fhynKp9akqmlkCMmucMN2Jyezh9hYFz1L2FK6/FbZHipw/pbxGni8SsPT2tdC/DYd1qmzpqdGVloUhJthMsayG
            mNV4eNVIdWaktRnVVqrrLMTE/v2nWulql4zYMF26djiKnAnERg0ejcM9+IqcXw9fqbePrr/xhwQAB2TkgltzNR2RKrKRF7pBTc8r
            ewiRnk5p8lNw48P8zFts404UNXF4dYik466Gzhq7o1FLTUkN09Ov4aTsNN0zcxOVOBSLlhwokKek0e2x8KK3eXhReAg9SkXU+efA
            W1W77F404DR6MxDcXQnxXvyNzpCgk82PBmoADsHKBmk5WJOzTIENN09d/iTjMJMLnKZsSV2REbZFjJit/S01MXiFh6blrobWFoOv
            U2dNTpwIMKRk2w22Nhwm41XnVSE1aoOqM86LjSG3csTiQ7V09SvGbBhOxuxxFTgTgQjBo9G4dpOvPi/fmbePrpvJhwQAPMSIyDDW
            JEe1jG41c5bEQ7JyiW3KTN/JxZdVxw3Xyehe1Oc1rrJa9jQZlExOS8d6Uxp/fwIzc3dhIsuqlpKE50RsyusrE3moq73pxoie0l13
            EtHmbj55ZV7mR4LNeYrd/c415rTz9X+HxylpL993+zuU1n4RxfFfsRUs/wAA/d32z5dizs1GW2LMxon+T1Ux377bb51u9bad6Udo
            5cFs3LXBVsKdmoC2wpmND/xeqHRlbqapLWIsZIzU4IjbeffJlewywQRyQuxlI6oybhulnfuTdN60JDDiMjQ0iQ3tex2NHNW1FBBp
            riegAYMAAAAAAE6p/eyV9Uz6IbBr0/vZK+qZ9ENgiWg16h3smvVO+imwa9Q72TXqnfRQCCgAkVAAAA/Hvaxive5Gtalqqq2IiBVR
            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
            VtrIC2Mt4Xdn9obhVHcrncueobaXLJFitRZqIm6X9qftQ7IAK27g7NzEzrNUWEq7mM2z2pjT+zjGSXjOl5mHGbvw3I5PYUV6ebTl
            DmW0amXUU+RL7o5bX6Q96Ja6CqPT0bync8A/d32zVVGTUsqb8OKz4oqG7GhLBuKiQnfmhyCtX0pDsON0bUvB03ozrY2naWYtUVaA
            DvnDAAAONdDQ21SWWLCaiTUNNyv7k/apCJGcjUyfbHh2o9i2OauK1OFFLQIVdfS0l5ts7CbYyOtj7OB3b/SmS2D0ZL5SZhzkpDmI
            S2siJanUZiIXF1GyJFkHrid3SH6eFP7+JLwQaswADBEnVP72SvqmfRDYNen97JX1TPohsES0HiNCSNAiQnbz2q1faht7F8vmGxfL
            5ivMjzLcqfIhES5+oMiK1kJIjU3nI5Et+KnnaGpZN/NvWTnYvl8w2L5fMZzY8yORLkQbaGpZN/NvWRK76HM02ny8rGZrazLlWy+R
            bUb6OVULm2L5fMUtqtx7666FLo61IEs1FTiVVcv0sJRmpOyGU472cy4SiTFVq0SPBha42UbauNEsc61E3/b8Cw9oalk3829Zj1Ia
            ajblpibXE6YmFS2zfa1EROdXE92L5fMYdSKdjLpSlvINtDUsm/m3rG0NSyb+besnOxfL5hsXy+Yxmx5mMiXIg20NSyb+besbQ1LJ
            v5t6yc7F8vmGxfL5hmx5jIlyPWvMwS2FffiNha1eWfqvLLLd7fIPAuen4kdjYkLW2Ku6dfNWxPiTbY3l8x5RqNtsW3lNLE4qOHpt
            x4vgbVHDSrTW1wR4gQYctLthQ23rGJYiEXqkjVKjOuirLKjExMbftxJ8SXa0r2/ms9h+bF8vmNXo6koJ1qnifvzNjGylPu4cEQba
            GpZN/NvWNoalk3829ZOdi+XzDYvl8x182PM5uRLkQbaGpZN/NvWV5d1RJilVeHHjQtbbNtvkxotrkxLvez4l+bG8vmILqrUaLOXN
            y0aXhPjxoEwm5hsVy3rkVFxJyo0KrC9rko0ZrfYidwEOZqVPmJWCzXFlnItl8iWI63j5UX4kt2hqWTfzb1kb1K6fUpK6WOkzIzcv
            Lxpdzb+JBc1t8jkVMapZxlt6w3/qJ8DEq9OLs5IdXnLekQjaGpZN/NvWNoalk3829ZN9Zb/1OYay3/qcxX1uivxoz1Sr8rIRtDUs
            m/m3rG0NSyb+besm2tN/fzBIaNW2232FVTpCjCLaldlkMDVlJJqxp0enJTpFIaomuu3T15eL2G1MQGTUs+DES1j0sUytYr7URbOU
            a2rG79p5506lSLxLe+/t/Q7alCDVBLdYhES5+osiua2Aj0RbEcj2panHvnhaFUWoqrL2ImNVV7esnGto9d+w5V1btgXI1SYSJYrZ
            Z6NWzhVLE51Q9HhcVGvTUnx1OHXwrpzaXA+fKhNLO1GPMKtuuPVU9HBzWFp0e5WoyNIl4GxbHI2127b+Zca8JW9zEklRuppso5LW
            xJhiOTybbV5kU+j9i+XzG3KajuZVluS3EG2hqWTfzb1jaGpZN/NvWTnYvl8w2L5fMQzY8zGRLkQbaGpZN/NvWNoalk3829ZOdi+X
            zDYvl8wzY8xkS5GhR2R4VLhQpll5Eh7my1FxcG9yHUmJhr6DNS1vdXwXsY3jVWrZj9pi1nW0Vb632H5ea4tlthwItUca+T/f/Z2W
            pVML+a9/4IPtDUsm/m3rG0NSyb+besnOxfL5hsXy+Y7+bHmcbIlyINtDUsm/m3rG0NSyb+besnOxfL5hsXy+YZseYyJciDbQ1LJv
            5t6zRrFytRnqRMQNi2uVt83dt/MmNOEsfYvl8w2L5fMM2PMZMuR8y06aWSqMCYRbNbeir6OHmLgShVFyIqS9qLvLft6yqrppJKdd
            TUpRqWNhTD0ank2qqc1hfFyjtn3I0uYWJarpZiOWzhRLF50Jykkrh03J7iO7Q1LJv5t6z1CufqD4iNfCSG1d9yuRbPgpN9i+XzDY
            vl8xDNjzGRLkakGEkGBDhNxoxqNT2Hs2Ni+XzDYvl8xjMjzJZU+RnABqG6AAACgtVByu1Qqgi/pbCRPltX+y/SiNVaAsK72YeqYo
            0KG9M29/2l9DxFVXwllal7EbqeyCp+p0VV+Y5P6JaQvUomEjXBwWJvwI0Ri/G+/3E0K5+Jk4eFAAECQAAB4iLY2zjMRsKiKlinnW
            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
            """,
        ]
    }
#endif
