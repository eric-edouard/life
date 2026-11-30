// Wire bodies are semantic data; scene metadata and resolved refs are the phone's local fixtures.
const document = (kind, title, lines, total) => ({ kind, title, lines, ...(total === undefined ? {} : { total }), from: "life:msg:example|1" });
const table = (columns, rows, total) => ({ columns, rows, ...(total === undefined ? {} : { total }), from: "life:msg:example|2" });
const phrase = { lang: "fr", text: "Puis-je avoir un verre d’eau, s’il vous plaît ?", mine: "May I have a glass of water, please?", to: "the waiter" };
const people = [{ name: "Mika Vale", line: "Your bike mechanic" }, { name: "Mika Lune", line: "From the pottery class" }, { name: "Mika Grey", line: "At the library" }, { name: "Mika Sol", line: "Your neighbour" }];
const items = ["life:card:bike", "life:card:library", "life:card:parcel"];
const pictures = ["life:file:example:1", "life:file:example:2", "life:file:example:3"];
const place = { name: "Juniper Cycle Workshop", address: "17 Willow Lane, Northbridge" };
const s = (id, kind, label, ask, headline, body, context, extra = {}) => ({ id, kind, label, ask, headline, body, context, ...extra });
export const scenes = [
  s("receipt","document","Receipt · with total","Can you show the café receipt?","Here’s the café receipt.",document("receipt","Juniper Café",["2 December 2026","2 × espresso · 6 €","1 × pastry · 4 €"],"10 €"),"From the receipt they sent you."),
  s("booking","document","Booking · no total","Where’s my room booking?","Your room is booked.",document("booking","The Willow Inn",["Arrival 4 Dec","Departure 6 Dec","Reservation JN-2407","1 double room"]),"Keep the reservation number to hand."),
  s("ticket","document","Ticket","Find my concert ticket.","Here’s your ticket.",document("ticket","Northbridge Quartet",["6 December · 7:30 pm","Row B · Seat 14","Ticket NQ-041"]),"The doors open at 7 pm."),
  s("invoice","document","Invoice · long lines","Show me the workshop invoice.","The invoice is for the bike repair.",document("invoice","Juniper Cycle Workshop",["Invoice JC-102","Rear wheel alignment","Replacement brake pads","Labour · 35 €","Parts · 18 €"],"53 €"),"Copied as it was sent."),
  s("other","document","Other paper · one line","What did the library give me?","It’s a return slip.",document("other","Book return",["Returned 1 December"]),"No amount is written on it."),
  s("document-missing","failure","Document unavailable","Show the bike repair invoice.","I found the message, not the invoice.",null,"The attachment is no longer available. I can’t show a copy."),
  s("items-single","items","One item · open","What do I need to do about the bike?","One thing still needs you.",items.slice(0,1),"The workshop has asked for your answer.",{ open:["bike"] }),
  s("items-list","items","Several items · folded","Anything for me today?","Three things need you.",items,"Most pressing first."),
  s("items-open","items","Several items · unfolded","Anything for me today?","Three things need you.",items,"Each opens here in the answer.",{open:["bike","library"]}),
  s("items-states","items","Live, changed and settled","What happened to those tasks?","Here’s where they stand.",["life:card:bike","life:card:library","life:card:parcel","life:card:room","life:card:repair","life:card:keys"],"The same items update wherever you see them.",{states:["settled","later","under_way","waiting_on_someone","outdated","queued"]}),
  s("items-missing","failure","Items no longer resolve","What was waiting on me last week?","Those items aren’t available now.",null,"I can’t tell from this reading whether they were completed."),
  s("phrase","phrase","Phrase · ready to show","How do I ask for water in French?","Here’s what to say.",phrase,"To the waiter."),
  s("phrase-shown","phrase","Phrase · shown in turn","How do I ask for water in French?","Here’s what to say.",phrase,"Tap anywhere on the phrase to return.",{show:true}),
  s("phrase-long","phrase","Long phrase · wraps","How do I ask for a quieter room?","Show this at reception.",{lang:"fr",text:"Serait-il possible d’avoir une chambre plus calme, loin de l’ascenseur et de la rue, s’il vous plaît ?",mine:"Could I have a quieter room, away from the lift and the street, please?"},"To the receptionist."),
  s("pictures-one","pictures","One photo","Show me the bike photo.","Here it is.",pictures.slice(0,1),"From the workshop on 30 November."),
  s("pictures-many","pictures","Several photos","Show me the garden photos.","Three photos from yesterday.",pictures,"From your garden album."),
  s("pictures-focused","pictures","Photo · enlarged in turn","Show me the garden photos.","Three photos from yesterday.",pictures,"From your garden album.",{photo:0}),
  s("pictures-partial","pictures","One photo missing","Show me the garden photos.","Two photos are available.",pictures,"I couldn’t recover the third photo.",{missing:[1]}),
  s("pictures-missing","failure","No photo available","Show me the garden photos.","I found the reference, not the photo.",null,"The image is no longer available. I won’t substitute another."),
  s("pictures-parties","parties","Current Swift · people by ref","Who was at pottery class?","These are the people I could identify.",people.slice(0,3),"Tap a face to ask about that person."),
  s("place","place","Place · Maps","Where is my bike workshop?","This is the workshop you use.",place,"Open Maps for directions."),
  s("place-long","place","Place · long address","Where’s the pottery studio?","The studio is on the second floor.",{name:"Northbridge Community Arts Studio",address:"Second floor, East Courtyard, 124–128 Long Meadow Avenue, Northbridge"},"Open Maps for directions."),
  s("question-two","question","Two answers · recommendation","When is the library pickup?","Does tomorrow work?",{answers:["Today","Tomorrow"],recommended:"Tomorrow"},"The books are held until Friday."),
  s("question-three","question","Three answers · no recommendation","Help me choose a time.","What time works for you?",{answers:["Morning","Afternoon","Evening"]},"Any of these is possible."),
  s("question-four","question","Four answers · long labels","Find a pottery class.","Which day suits you?",{answers:["Monday evening","Tuesday morning","Thursday evening","Saturday afternoon"],recommended:"Saturday afternoon"},"All four classes have space."),
  s("question-value","question","Value pills · one row","How many guests should I reserve for?","How many seats?",{answers:["2","3","4","5"]},"The café has space.",{variantKind:"value"}),
  s("question-chosen","question","Question · answered in place","When is the library pickup?","Does tomorrow work?",{answers:["Today","Tomorrow"],recommended:"Tomorrow"},"The books are held until Friday.",{chosen:"Tomorrow"}),
  s("question-failed","question","Question · tap failed","When is the library pickup?","Does tomorrow work?",{answers:["Today","Tomorrow"],recommended:"Tomorrow"},"The books are held until Friday.",{failed:true}),
  s("person-two","which_person","Two people · initials","Did Mika reply?","Which Mika?",{people:people.slice(0,2)},"Tap the person you mean."),
  s("person-four","which_person","Four people","Did Mika reply?","Which Mika?",{people},"Tap the person you mean."),
  s("person-chosen","which_person","Person · chosen","Did Mika reply?","Which Mika?",{people:people.slice(0,2)},"Tap the person you mean.",{chosen:"Mika Vale"}),
  s("settings-keys","settings","Focused settings","Can I change how Life looks?","Change it here.",{keys:["appear","faceid"]},"These settings live on this phone."),
  s("settings-all","settings","All settings · one turn","Show my settings.","Your settings",{},"Changes stay here in the thread."),
  s("settings-attention","settings","Settings · needs attention","Show what needs fixing.","Notifications are off.",{keys:["needs","appear"]},"Life can’t bring you asks while notifications are off.",{needs:true}),
  s("settings-offer","settings","One offered switch","I’m busy until Monday.","Keep pottery asks quiet until Monday?",{keys:[],offer:{key:"quiet",label:"Hold pottery asks until Monday"}},"You can still ask Life anything."),
  s("settings-offered","settings","Offer · accepted","I’m busy until Monday.","Keep pottery asks quiet until Monday?",{keys:[],offer:{key:"quiet",label:"Hold pottery asks until Monday"}},"You can still ask Life anything.",{chosen:"Asked"}),
  s("table-total","table","Table · total","What did the class supplies cost?","Here’s the breakdown.",table(["Supplies","EUR"],[["Clay",18],["Glaze",12],["Brushes",9]],39),"From the supply receipt."),
  s("table-four","table","Table · four columns","How much clay did I order?","Your clay order",table(["Type","Bags","kg","EUR"],[["White",2,10,18],["Red",1,5,11],["Grey",3,15,27]],56),"From the workshop order."),
  s("table-one","table","Table · one column, no total","Which reference numbers were used?","These are the references.",table(["Reference"],[["JN-2407"],["JC-102"],["NQ-041"]]),"As written on the three slips."),
  s("table-one-total","table","Table · one numeric column","How many pots did we order?","9 pots in all.",table(["Pots"],[[2],[4],[3]],9),"From the order slip."),
  s("table-long","table","Table · long list, scroll","What did I spend on supplies?","Your supply purchases",table(["Item","EUR"],Array.from({length:40},(_,i)=>[`Supply pack ${i+1}`,i+1]),820),"All 40 recorded lines, in source order."),
  s("mixed","mixed","Mixed · one answer, several blocks","What do I need for my bike repair?","The workshop is ready for you.",null,"Take the invoice and go to the workshop.",{blocks:[{kind:"document",body:document("invoice","Juniper Cycle Workshop",["Invoice JC-102","Rear wheel alignment","Replacement brake pads"],"53 €")},{kind:"place",body:place},{kind:"items",body:items.slice(0,1)}]}),
  s("working","working","Answer · working","What did I spend on supplies?","",null,""),
  s("slow","working","Answer · slow","What did I spend on supplies?","",null,"",{slow:true}),
  s("offline","failure","Answer · offline","What did I spend on supplies?","Your Mac isn’t answering.",null,"Your ask will go when it reconnects."),
  s("partial","failure","Answer · partial evidence","What did I spend on supplies?","I can confirm 18 € for clay.",null,"I couldn’t read the other receipts, so I don’t know the total."),
  s("failed","failure","Answer · failed read","What did I spend on supplies?","I couldn’t answer that.",null,"The receipts couldn’t be read. Tap your question to try again."),
];
