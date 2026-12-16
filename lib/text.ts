const ID_TOKEN = /\b(?:email|transcript|insight|entry|meeting)_[\w#-]+|\[c\d+\]/;

/** Removes ids and copied metadata that models sometimes leak into prose. */
export function cleanText(text: string) {
  return text
    .replace(/\s*\([^()]*\b(?:basis|asOf|confidence)=[^()]*\)/g, "")
    .replace(/\s*\([^()]*\bsources?:[^()]*\)/gi, "")
    .replace(new RegExp(`\\s*\\([^()]*(?:${ID_TOKEN.source})[^()]*\\)`, "g"), "")
    .replace(new RegExp(ID_TOKEN.source, "g"), "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}

/** Words that reveal why someone is away; such details are dropped from "away" events. */
export const PRIVATE_REASON = /daughter|son\b|wife|husband|partner|family|kid|child|baby|pregnan|wedding|funeral|medical|health|surgery|doctor|hospital|sick|ill\b|illness|therapy|personal|vacation|honeymoon|birthday|graduat|robotics/i;

/** Neutral wording for an absence: the reason (family, health...) stays private. */
export const awayTitle = (raw: string) =>
  /travel|flight|fly|flying|trip|conference|summit|on the road/i.test(raw) ? "Travelling" : "Out of office";