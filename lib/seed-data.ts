import seed from "@/data/seed.json";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface SeedEmail {
  id: string;
  threadId: string;
  rfcMessageId: string;
  mailboxUserId: string;
  fromEmail: string;
  fromName: string;
  toEmails: string | null;
  ccEmails: string | null;
  subject: string;
  sentAt: string;
  snippet: string;
  bodyText: string;
  isInbound: boolean;
  attachments: any[];
}

export interface SeedInsight {
  id: string;
  contactId: string;
  userId: string;
  authorName: string;
  kind: "NOTE" | "FEEDBACK";
  text: string;
  createdAt: string;
}

export interface SeedMeeting {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  timezone: string;
  organizerEmail: string;
  organizerName: string;
  attendees: { name: string; email: string; isInternal: boolean }[];
  contactIds: string[];
}

export interface SeedTranscript {
  id: string;
  meetingId: string;
  startTime: string;
  endTime: string;
  entries: {
    id: string;
    ordinal: number;
    participantId: string;
    speakerName: string;
    speakerUserId: string | null;
    text: string;
    startTime: string;
    endTime: string;
  }[];
}

export interface LiveEvent {
  eventId: string;
  occurredAt: string;
  type: "EMAIL_ADDED" | "TRANSCRIPT_ADDED" | "INSIGHT_ADDED" | "INSIGHT_UPDATED" | "INSIGHT_DELETED";
  description: string;
  payload: any;
}

export const SEED = seed as unknown as {
  users: { id: string; name: string; email: string; role: string }[];
  contacts: { id: string; name: string; email: string; company: string; title: string; phone: string }[];
  emails: SeedEmail[];
  emailMailboxes: { emailId: string; userId: string; gmailId: string }[];
  contactEmailLinks: { contactId: string; emailId: string }[];
  meetings: SeedMeeting[];
  meetingTranscripts: SeedTranscript[];
  contactInsights: SeedInsight[];
  simulatedLiveEvents: LiveEvent[];
};
