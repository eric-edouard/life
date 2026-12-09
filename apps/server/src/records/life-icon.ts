import { z } from "zod";
import { isoDateTime, MadeBy } from "./fields";

// Life's icon set (docs/glossary.md: icon): one key of this fixed set says at a glance what a matter or an ask is about.
// Each key's line is what Life's pick is shown beside a text (`memory/icon-picks.ts`); the phones draw a key's Lucide icon
// (generated into `LifeIcons.swift` by `scripts/life-icons.ts`). A key is stored in his corrections (`matter-icon`) and in Life's
// picks, so removing or renaming one is a rename with its migration (.claude/rules/memory.md, "A rename or a new field backfills"); a
// line may change freely: Life's picks are asked again (their key holds the lines).

/** Each key, its drawing (its Lucide icon's name, lucide.dev, ISC: the same on every app, `scripts/life-icons.ts`) and the
 * line Life's pick is shown, in the grid's order (an array: the formatter sorts object keys). */
export const LIFE_ICONS = [
  [
    "home",
    "house",
    "a home in general: the house or flat, moving in, household chores",
  ],
  [
    "key",
    "key-round",
    "renting or buying a place: a lease, a landlord, keys, a tenancy, a deposit on a flat",
  ],
  [
    "sofa",
    "sofa",
    "furniture and furnishing: a sofa, shelves, a table, decorating a room",
  ],
  [
    "bed",
    "bed-double",
    "sleep and bedrooms: a mattress, bedding, a hotel night, a guest staying over",
  ],
  [
    "light",
    "lightbulb",
    "an idea to explore, lighting, a lamp or bulb to replace",
  ],
  [
    "tools",
    "wrench",
    "a repair or maintenance job: fixing an appliance, servicing, a technician's visit",
  ],
  [
    "hammer",
    "hammer",
    "building work and renovation: a kitchen or bathroom fitted, a contractor, a builder's quote",
  ],
  [
    "paint",
    "paint-roller",
    "painting and decorating: walls to paint, a painter, colours to choose",
  ],
  [
    "plant",
    "sprout",
    "plants and garden: gardening, a gardener, a balcony, lawn care",
  ],
  [
    "water",
    "droplet",
    "water and plumbing: a leak, a plumber, the water bill, a boiler",
  ],
  [
    "power",
    "zap",
    "electricity and energy: the power bill, an electrician, an outage, a meter",
  ],
  [
    "box",
    "package",
    "a delivery or a parcel: an order arriving, a return, tracking, posting something",
  ],
  [
    "cart",
    "shopping-cart",
    "groceries and routine shopping: a supermarket order, household supplies",
  ],
  [
    "bag",
    "shopping-bag",
    "buying a particular item: a purchase to choose, a product to compare, a shop",
  ],
  ["gift", "gift", "a present for someone: choosing, buying or sending a gift"],
  [
    "clothes",
    "shirt",
    "clothes: buying or returning clothing, a tailor, laundry, dry cleaning",
  ],
  [
    "money",
    "banknote",
    "money owed or to pay in general: a debt, a reimbursement, cash, splitting a bill",
  ],
  [
    "card",
    "credit-card",
    "a card or an online payment: a bank card to replace, a subscription to pay or cancel, a charge to dispute",
  ],
  [
    "bank",
    "landmark",
    "a bank or the state: opening an account, a loan, taxes, a government office",
  ],
  [
    "paper",
    "file-text",
    "paperwork: a quote, an invoice, a contract to read, a document to send",
  ],
  [
    "sign",
    "signature",
    "something to sign: a contract, a form, an agreement, an authorisation",
  ],
  [
    "mail",
    "mail",
    "a letter or a formal mail: registered post, an official answer to write",
  ],
  [
    "insurance",
    "shield-check",
    "insurance and protection: a policy, a claim, a warranty, a guarantee",
  ],
  [
    "chart",
    "chart-line",
    "investments and business numbers: a portfolio, revenue, growth, a budget to track",
  ],
  [
    "id",
    "id-card",
    "identity papers: a passport, a visa, an ID card, a driving licence, a residence permit",
  ],
  [
    "person",
    "user-round",
    "one person to deal with: an introduction, a favour for someone, a promise to a friend",
  ],
  [
    "people",
    "users-round",
    "a group or a meeting between people: an introduction, a team, hiring, a partner",
  ],
  [
    "family",
    "house-heart",
    "family: parents, children, a relative's needs, a family plan",
  ],
  [
    "heart",
    "heart",
    "a partner or a close relationship: a date, an anniversary, something for someone loved",
  ],
  ["cake", "cake", "a birthday or a celebration meal to organise"],
  [
    "party",
    "party-popper",
    "a party or an event to host: a wedding, a dinner with friends, invitations",
  ],
  [
    "talk",
    "messages-square",
    "a conversation to have or an answer owed: a discussion, a negotiation, a reply",
  ],
  [
    "phone",
    "phone",
    "a phone call to make or a phone plan: calling an office, a mobile contract",
  ],
  [
    "work",
    "briefcase",
    "work in general: a client, a job, a professional task with no better icon",
  ],
  [
    "laptop",
    "laptop",
    "a computer or a digital setup: a laptop to buy or fix, software to install, an account to set up",
  ],
  [
    "code",
    "code-xml",
    "software being built: an app, a feature, a bug, a release, a website",
  ],
  [
    "megaphone",
    "megaphone",
    "marketing and reach: an advertising budget, a campaign, social posts, a launch",
  ],
  [
    "calendar",
    "calendar",
    "a date to set: an appointment to book, a schedule, a meeting to plan",
  ],
  [
    "clock",
    "clock",
    "something waiting on time: a deadline, a renewal date, a reminder with no other subject",
  ],
  [
    "study",
    "graduation-cap",
    "learning: a course, a class, an exam, a school, a certificate",
  ],
  [
    "book",
    "book-open",
    "reading and writing: a book, an article, notes, a manual",
  ],
  [
    "pencil",
    "pencil",
    "something to write or design: a text, a draft, a drawing, a plan to sketch",
  ],
  [
    "health",
    "briefcase-medical",
    "health in general: a medical appointment, a dentist, a hospital, a test result",
  ],
  [
    "pills",
    "pill",
    "medicine: a prescription, a pharmacy, a treatment to follow",
  ],
  [
    "doctor",
    "stethoscope",
    "a doctor's visit: a check-up, a specialist, a diagnosis",
  ],
  [
    "run",
    "footprints",
    "sport and outdoor activity: running, a race, a sports club, a dive course",
  ],
  [
    "gym",
    "dumbbell",
    "the gym and training: a membership, a coach, a workout programme",
  ],
  ["hair", "scissors", "grooming: a haircut, a barber, a beauty appointment"],
  ["glasses", "glasses", "eyes: glasses, contact lenses, an optician"],
  ["plane", "plane", "a flight or a trip by air: tickets, a booking, check-in"],
  [
    "car",
    "car",
    "a car: buying, renting, servicing, registration, a parking fine, a taxi",
  ],
  [
    "train",
    "train-front",
    "public transport and trains: a ticket, a pass, a commute",
  ],
  ["bike", "bike", "a bicycle or a scooter: buying, repairing, a rental"],
  [
    "suitcase",
    "luggage",
    "a trip being prepared: a holiday, packing, an itinerary, a hotel booking",
  ],
  [
    "map",
    "map",
    "finding a way or a place to live: directions, a neighbourhood, a route to plan",
  ],
  [
    "place",
    "map-pin",
    "one place to go to: an address to visit, an office, an errand somewhere",
  ],
  [
    "world",
    "globe",
    "abroad: another country, a currency, an international move, a language",
  ],
  [
    "tent",
    "tent",
    "camping and nature trips: a hike, a campsite, outdoor gear",
  ],
  [
    "food",
    "utensils",
    "a meal out or a restaurant: a table to book, a dinner, catering",
  ],
  ["coffee", "coffee", "a coffee or an informal meet-up with someone"],
  ["wine", "wine", "drinks and wine: a bar, a bottle to buy, a tasting"],
  [
    "iphone",
    "smartphone",
    "a phone or a mobile app: a new phone, a repair, an app to install on it",
  ],
  [
    "wifi",
    "wifi",
    "internet and network: a broadband contract, a router, a connection problem",
  ],
  [
    "camera",
    "camera",
    "photos and video: a shoot, a camera, pictures to sort or print",
  ],
  [
    "tv",
    "tv",
    "television and streaming: a TV, a streaming subscription, a show",
  ],
  ["music", "music", "music: a concert, tickets, an instrument, a playlist"],
  ["game", "gamepad-2", "games: a console, a video game, a game night"],
  [
    "headphones",
    "headphones",
    "audio gear: headphones, speakers, a microphone, a podcast",
  ],
  [
    "printer",
    "printer",
    "printing and scanning: a printer, documents to print or scan",
  ],
  ["pet", "paw-print", "a pet: the vet, food, someone to look after it"],
  ["receipt", "receipt", "a bill to pay or a refund to claim"],
  [
    "tax",
    "calculator",
    "taxes and accounting: a tax return, an accountant, books to close",
  ],
  [
    "legal",
    "scale",
    "the law: a lawyer, a notary, a contract dispute, a court case",
  ],
  ["baby", "baby", "a baby or small child: childcare, a nanny, baby gear"],
  [
    "school",
    "school",
    "a child's school: enrolment, a teacher, a school trip, fees",
  ],
  [
    "hospital",
    "hospital",
    "a hospital stay or an operation, an emergency visit",
  ],
  ["vaccine", "syringe", "a vaccine or a jab"],
  ["truck", "truck", "a move or a delivery service: movers, a van, freight"],
  [
    "lock",
    "lock",
    "security and access: a password, a locked-out account, a lock to change",
  ],
  [
    "cloud",
    "cloud",
    "online storage and domains: a backup, cloud files, a website's domain",
  ],
  [
    "bug",
    "bug",
    "something broken in software: a bug, an app that crashes, a website down",
  ],
  [
    "rocket",
    "rocket",
    "a launch: a product, a website or a feature going live",
  ],
  ["store", "store", "a shop being run: stock, orders, an online store"],
  [
    "search",
    "search",
    "being found online: SEO, a ranking, a listing on a site",
  ],
  [
    "handshake",
    "handshake",
    "a deal or a client: a partnership, a proposal, a contract to win",
  ],
  [
    "office",
    "building-2",
    "a permit, a visa or a residence registration at a public office",
  ],
  ["ticket", "ticket", "tickets: an event, a show, a match"],
  [
    "hotel",
    "hotel",
    "a place to stay: a hotel or rental for a trip, its booking and check-in",
  ],
  ["boat", "ship", "a boat or a ferry: a crossing, a boat trip, a marina"],
  [
    "clean",
    "trash-2",
    "cleaning and decluttering: a cleaner, rubbish to take out, a clear-out",
  ],
  [
    "flag",
    "flag",
    "a goal or a milestone with no better icon: a target, a challenge, a resolution",
  ],
  ["folder", "folder", "none of the above: the fallback"],
] as const;

/** A key of `LIFE_ICONS`. */
export const LifeIconKey = z.enum(LIFE_ICONS.map(([key]) => key));
export type LifeIconKey = z.infer<typeof LifeIconKey>;

/** One line of memory/matter-icons.jsonl: Life's pick for one text (a matter's or an ask's, `memory/icon-picks.ts`), icon
 * null when none fits; `line`, a your move card's step as a short to-do (lines before 9 Dec 2026 have none). */
export const IconPick = z
  .object({
    at: isoDateTime,
    icon: LifeIconKey.nullable(),
    inputs: z.string(),
    line: z.string().min(1).optional(),
    madeBy: MadeBy,
    schemaVersion: z.literal(1),
  })
  .strict();
export type IconPick = z.infer<typeof IconPick>;
