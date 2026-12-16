/**
 * Deterministic email pre-processing. Runs once at ingestion so the LLM never
 * pays for quoted reply chains, banners, legal footers or automated mail.
 */

export type NoiseKind = "auto_reply" | "calendar" | "automated" | null;

const QUOTE_MARKERS: RegExp[] = [
  /^_{8,}\s*$/m, // Outlook separator
  /^-{2,}\s*Original Message\s*-{2,}/im,
  /^-{2,}\s*Forwarded message\s*-{2,}/im,
  /^On [^\n]{4,200}(\n[^\n]{0,200})?wrote:\s*$/m, // Gmail
  /^From: [^\n]+\n(Sent|Date): /m,
  /^>/m,
];

const BANNER_LINES: RegExp[] = [
  /^\s*CAUTION:.*originated from outside.*$/gim,
  /^\s*\[EXTERNAL\]\s*/gim,
  /^\s*EXTERNAL EMAIL:.*$/gim,
  /^\s*Sent from my (iPhone|iPad|Android|mobile device).*$/gim,
  /^\s*Get Outlook for (iOS|Android).*$/gim,
];

const FOOTER_START: RegExp[] = [
  /^\s*CONFIDENTIALITY NOTICE/im,
  /^\s*This (e-?mail|message)[^\n]{0,80}(confidential|privileged|intended solely)/im,
  /^\s*DISCLAIMER:/im,
];

export function cleanEmailBody(body: string): string {
  let text = (body || "").replace(/\r\n?/g, "\n");

  // 1. Cut quoted history at the earliest marker.
  let cut = text.length;
  for (const re of QUOTE_MARKERS) {
    const m = re.exec(text);
    if (m && m.index < cut) cut = m.index;
  }
  text = text.slice(0, cut);

  // 2. Drop security banners and mobile signatures.
  for (const re of BANNER_LINES) text = text.replace(re, "");

  // 3. Drop legal footers (everything after the footer start).
  for (const re of FOOTER_START) {
    const m = re.exec(text);
    if (m) text = text.slice(0, m.index);
  }

  return text
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function classifyEmailNoise(email: {
  subject?: string | null;
  fromName?: string | null;
  fromEmail?: string | null;
  bodyText?: string | null;
}): NoiseKind {
  const subject = (email.subject || "").trim();
  const from = `${email.fromName || ""} ${email.fromEmail || ""}`.toLowerCase();
  const body = (email.bodyText || "").slice(0, 400).toLowerCase();

  if (/^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|ooo)\b/i.test(subject)) return "auto_reply";
  if (/^(re:\s*)?$/.test(subject) && /out of the office/.test(body)) return "auto_reply";
  if (/^(invitation|updated invitation|accepted|declined|tentative|canceled|cancelled)( event)?:/i.test(subject))
    return "calendar";
  if (
    /\((github|google docs|jira|slack|confluence)\)/.test(from) ||
    /(docusign|service desk|notifications?|no-?reply|newsletter|billing|recruiting|people & ops|cloud data weekly)/.test(from)
  )
    return "automated";
  return null;
}

export const NOISE_LABEL: Record<Exclude<NoiseKind, null>, string> = {
  auto_reply: "Automatic reply",
  calendar: "Calendar notification",
  automated: "Automated notification",
};
