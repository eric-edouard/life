# Audit wave 2: what merged that touches the Messaging tab (GO, 9 Dec 2026)

- Sources: each source exports its own descriptor; the registry is an ordered list (#2610). Code outside sources/ asks a source's capability, never its name (#2599, guard test). One export door per descriptor (#2637). A retired source is never an arrival nor a wait; isWorkTracker is gone (#2635).
- Bridged networks: a bridged source carries its network, every source its integration (#2621). One ended-call reader for every bridged network (#2628). The call rule left units.ts (#2622).
- Chat reads: every reader takes (since, before?, deps); readArchived takes an options object (#2642). Thread reads live in the desk store zone (#2631).
- Connector tools: one file per family under host/http/tools/, declared, filtered by surface and isOffered (#2627); tool() takes one definition (#2617); shared writes are one definition per tool over a write caller, for connector and door (#2641); one text per shared write (#2653). A paired agent's card is previewed before it is asked (#2654).
- iPhone: folders named by what they hold (#2651). LifeStore split; answer gate and action runner in Kit (#2650). Phone credentials in Kit (#2644). LifeUI is one static framework shared with the expanded notification (#2638). Kit has Wire and FieldDictation modules (#2618); one fenced voice client from SyncStore (#2629). Wire models are tested against server-written fixtures (#2640): a new wire field needs its fixture. The Ask view's states are one enum (#2643).
- Desk: folders in one enforced order (fallow zones, #2660); door/agent-actions.ts is gone (assignments/ and decisions/).
- Guards: no line over 600 characters (#2614); test fixtures out of production folders (#2602).
