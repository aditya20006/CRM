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
