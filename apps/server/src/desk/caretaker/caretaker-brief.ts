import { DEVELOPER_CONTACT } from "../../core/names";
import { briefText } from "../../models/prompt-parts";
import { readLifeWork } from "../t3/life-work";

/**
 * The caretaker's brief: what it does with a complaint. His words are its plan: it asks none first (his yes of 20 Nov
 * 2026). His rulings of 22 Nov 2026: it is in the end user's hands, so it says nothing technical and fixes what it can
 * itself; what lies in Life's code it audits from Life's public source, anonymized, and offers to send as feedback, a
 * mail to `DEVELOPER_CONTACT` sent only on his Send. On the Life of the one who builds it, with his Life work threads set
 * (`work`, his word of 5 Dec 2026), that cause goes to them instead (`hand_life_work`). Read fresh for every session
 * (`rulesOf`), so the setting holds for a caretaker registered before it.
 */
export const caretakerBriefOf = (work = readLifeWork()) =>
  briefText("caretaker-brief.v1", [work ? "lifeWork" : "audit"], {
    developerContact: DEVELOPER_CONTACT,
  });
