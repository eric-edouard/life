# Names and wording on the maps

The rules for every name, description, connection label, flow and tour stop on the three maps.
The boxes and their exact names are in `architecture.json` (Technical), `product/architecture.json` (Product) and `how/` (How it works).

## Wording

- Name the concept. Never a metaphor, a slogan, a question or a sentence. “Proactivity & Autonomy”, not “What Life does without being asked”.
- Names have 1 to 5 words in sentence case. Only the front-page pairs joined by “&” use title case.
- A description is one sentence. A box may add a second short sentence for a limit or a default. Together they stay under 140 characters. It starts with a verb in the present tense: Reads, Stores, Checks, Sends.
- Say the specific thing it does. “Handles messages” says nothing; “Removes a message that arrived twice” does.
- Say what the code does today. State a limit plainly. Never describe a plan.
- Use “the owner” for the person who uses Life, and never a pronoun for them.
- No filler or praise: seamlessly, powerful, smart, simply, magic, brain, heart, engine, journey.
- No figures of speech: “asleep”, “lives in”, “talks to”, “keeps an eye on”, “in charge of”. Write runs, is stored in, calls, checks, controls.
- No names of people, phone numbers, addresses, local paths or secret values. Use no example taken from real data.

## One word per concept

| Write | Meaning | Not |
| --- | --- | --- |
| host | Life's main program on the owner's computer | backend, brain, Mac (unless only Mac) |
| voice server | the separate program that stores recordings | lifelog, voice backend |
| push relay, web relay, iroh relay | three different services | relay alone |
| source | an app, account or device that Life reads | integration, feed |
| unit | one conversation, thread or note on one day | chunk, document |
| episode | units that belong together in a day | session |
| observation, or fact | one extracted statement with its quote | insight, memory |
| page, situation | a cited page; a short current summary | profile, summary alone |
| matter | something open for the owner | case, topic, task |
| to-do item | an entry in Apple Reminders or Google Tasks | task |
| owner request | a question, draft or approval that waits for the owner | ask, needs-owner; card only for how it looks on the screen |
| approved send | sending a draft after the owner's yes | auto-send |
| standing instruction | a lasting rule from the owner | preference, rule alone |
| registered agent | an agent the owner added | bot, desk |
| assignment, turn | work given to an agent; one run of it | job, task |
| Ask Life session | the agent that answers the owner | main session, desk |
| paired assistant | an outside assistant allowed to use Life | client |
| tool | a named operation that the host offers | endpoint, API |
| bridge | a program that connects one messaging network | connector |

## Order and importance

- Being a separate program does not make a part important. The host is the main part. Relays, helpers and formats belong inside the part they serve.
- Give a box the weight “main” in `look.json` only when the page makes no sense without it: at most half of its boxes. Details and side cases are “minor”.
- A page of How it works explains one mechanism in 8 to 16 steps. A step names what happens, where it runs and the files that do it.
- Every concept has one box on each map. Another box that needs it connects to it.
- Draw a connection only when the code has it.
