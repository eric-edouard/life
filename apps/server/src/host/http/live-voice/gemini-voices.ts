// Privacy: with a key of his, asks generativelanguage.googleapis.com for the list of Gemini voices, sending the key alone.
import type { LiveVoiceVoice } from "../../../wire/live-voice";
import { isRecord } from "./session";

const API_BASE = "https://generativelanguage.googleapis.com";

const FALLBACK_VOICES: readonly LiveVoiceVoice[] = [
  { detail: "Breezy and light", id: "aoede", name: "Aoede" },
  { detail: "Bright and upbeat", id: "puck", name: "Puck" },
  { detail: "Informative and calm", id: "charon", name: "Charon" },
  { detail: "Firm and clear", id: "kore", name: "Kore" },
  { detail: "Excitable and warm", id: "fenrir", name: "Fenrir" },
  { detail: "Youthful and lively", id: "leda", name: "Leda" },
  { detail: "Steady and deep", id: "orus", name: "Orus" },
  { detail: "Bright and expressive", id: "zephyr", name: "Zephyr" },
];

const LOCALE_PREFIX_RE = /^[a-z]{2,3}-[a-z0-9]{2,4}-/i;
const TRAILING_DIGITS_RE = /-\d+$/;
function titleCase(id: string): string {
  return id.length === 0 ? id : `${id[0]?.toUpperCase() ?? ""}${id.slice(1)}`;
}

export interface RawGeminiVoice {
  description?: string;
  displayName?: string;
  display_name?: string;
  gender?: string;
  id?: string;
  language_code?: string;
  name?: string;
  pitch?: string;
}

const AGE_RE = /\b(\d{1,3})-year-old\b/;
const PLACE_RE = /\bfrom (?:the )?([^.,]+)[^.]*\./i;
const SOUND_RE = /\b(?:voice is|voice has|sounds|tone is) ([^.]+)\.?\s*$/i;
const GENDERS = ["female", "male", "neutral"] as const;
const PITCHES = ["high", "low", "medium"] as const;

/**
 * Every Gemini voice. The named ones ("Aoede") speak any language. The others are made for one, and Google numbers them
 * ("Authoritative Advisor 7"), so each is named by how its description says it sounds.
 */
export function listGeminiVoices(
  rawVoices: readonly RawGeminiVoice[]
): LiveVoiceVoice[] {
  const seen = new Set<string>();
  return rawVoices.flatMap((item) => {
    const rawId = (item.id ?? item.name ?? "").replace(/^voices\//, "").trim();
    const id = rawId.toLowerCase();
    if (id.length === 0 || seen.has(id)) return [];
    const isLocalized = LOCALE_PREFIX_RE.test(id);
    // An older take of a named voice ("aoede-2").
    if (!isLocalized && TRAILING_DIGITS_RE.test(id)) return [];
    seen.add(id);
    const description = item.description?.trim() ?? "";
    const displayName = (item.display_name ?? item.displayName)?.trim() ?? "";
    const gender = GENDERS.find((g) => g === item.gender?.toLowerCase());
    const pitch = PITCHES.find((p) => p === item.pitch?.toLowerCase());
    const traits = {
      ...(gender === undefined ? {} : { gender }),
      ...(pitch === undefined ? {} : { pitch }),
    };
    const ownName = displayName.length > 0 ? displayName : titleCase(rawId);
    if (!isLocalized) {
      // "Soft, calm, and soothing voice with a higher pitch. Recommended for…"
      const detail = description.split(" voice")[0]?.slice(0, 200) ?? "";
      return [
        {
          ...traits,
          ...(detail.length > 0 ? { detail } : {}),
          id,
          name: ownName,
        },
      ];
    }
    const age = Number(AGE_RE.exec(description)?.[1] ?? 0);
    const place = PLACE_RE.exec(description)?.[1]?.trim().slice(0, 60) ?? "";
    const sound = SOUND_RE.exec(description)?.[1]?.trim().slice(0, 120) ?? "";
    return [
      {
        ...traits,
        ...(age > 0 && age <= 120 ? { age } : {}),
        id,
        language: item.language_code ?? id.split("-").slice(0, 2).join("-"),
        name: sound.length > 0 ? titleCase(sound) : ownName,
        ...(place.length > 0 ? { place } : {}),
      },
    ];
  });
}

/** The language a voice is made for, in English ("French"); none for a voice that speaks any. */
export function languageOfVoice(voiceId: string): string | undefined {
  return LOCALE_PREFIX_RE.test(voiceId)
    ? new Intl.DisplayNames("en", { type: "language" }).of(
        voiceId.split("-")[0] ?? ""
      )
    : undefined;
}

export function voiceNameForGemini(voiceId: string): string {
  const trimmed = voiceId.trim();
  if (trimmed.length === 0) return "Aoede";
  if (trimmed.includes("-")) return trimmed;
  return titleCase(trimmed);
}

export async function fetchGeminiVoices(
  apiKey: string,
  apiBase = API_BASE
): Promise<readonly LiveVoiceVoice[]> {
  if (apiKey.length === 0) return FALLBACK_VOICES;
  try {
    const rawVoices: RawGeminiVoice[] = [];
    let pageToken = "";
    for (let page = 0; page < 5; page += 1) {
      const qs =
        pageToken.length > 0
          ? `?type=prebuilt&pageSize=1000&pageToken=${encodeURIComponent(pageToken)}`
          : "?type=prebuilt&pageSize=1000";
      const res = await fetch(
        `${apiBase.replace(/\/$/, "")}/v1beta/voices${qs}`,
        {
          headers: { "x-goog-api-key": apiKey },
          redirect: "error",
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (!res.ok) break;
      const body: unknown = await res.json();
      if (!isRecord(body) || !Array.isArray(body.voices)) break;
      for (const v of body.voices) {
        if (!isRecord(v)) continue;
        rawVoices.push({
          ...(typeof v.description === "string"
            ? { description: v.description }
            : {}),
          ...(typeof v.displayName === "string"
            ? { displayName: v.displayName }
            : {}),
          ...(typeof v.display_name === "string"
            ? { display_name: v.display_name }
            : {}),
          ...(typeof v.gender === "string" ? { gender: v.gender } : {}),
          ...(typeof v.id === "string" ? { id: v.id } : {}),
          ...(typeof v.language_code === "string"
            ? { language_code: v.language_code }
            : {}),
          ...(typeof v.name === "string" ? { name: v.name } : {}),
          ...(typeof v.pitch === "string" ? { pitch: v.pitch } : {}),
        });
      }
      const next =
        typeof body.next_page_token === "string"
          ? body.next_page_token
          : typeof body.nextPageToken === "string"
            ? body.nextPageToken
            : "";
      if (next.length === 0) break;
      pageToken = next;
    }
    const listed = listGeminiVoices(rawVoices);
    return listed.length > 0 ? listed : FALLBACK_VOICES;
  } catch {
    return FALLBACK_VOICES;
  }
}
