# Ask Life provider recovery [VERIFYING]

Follow-up to pilot finding 07 on 21 December 2026. A provider failure followed by Continue produces the same advice to continue. Signed-in accounts alone cannot explain this. Existing reporting has one provider category. No raw detail belongs in reports, replies, prompts or commits.

- [x] Give a fixed next step for a failed provider turn using the structured class as detailed below. Keep unrelated outcomes separate.
- [x] Keep every new fixed line interruptible, including stored answers. Reuse the same ask_provider_failed reporting category for every provider failure. No new payload, egress, storage, permissions, routing, automatic retry or change to Continue's write safeguards.
- [x] Check through the main-session fake runtime and stored replay. Exercise each class and unknowns, private text, unrelated errors, one fixed report per fresh ask and no new attempt on replay. Check the T3 error path. Existing affected device, actual cause and live recovery unknown.

## Revision 2 after checking the pinned runtime and independent review

Supersedes the original reason mapping. Use only T3's structured failure.class in t3-wire and t3-run-events. For the last error item of a failed run with a providerTurnId, carry the allowlisted class on RunEnd beside failure=provider. Map usage_limit to a provider limit (do not guess duration or quota), transport_error to an interrupted connection, permission_error to denied access, validation_error to a rejected request, and provider_error, unknown, absent and future classes to the fallback. No parsing prose or guessing from codes, no dynamic text. Without a providerTurnId keep the existing start/interruption path for every class. A subsequent error replaces the previous classification, including on an unclassified error. No change on cancellation or success. Keep fixed lines together in main-session-wire, recognized by isInterrupted and mapped to the same ask_provider_failed category. Verify all classes with and without a provider turn, misleading messages, replays and privacy.

Revision 3 adopts the remaining review condition. Only error items with their own failed status can supply a reason. Ignore running and completed retry notices. A recovered usage-limit retry followed by a failed run with no failed provider item stays unclassified. Test that sequence.

Independent plan review cleared revision 3. Initial synthetic checks passed. Both desktop menus now use the same AI accounts label. No device activation or diagnosis of a particular incident is implied.
