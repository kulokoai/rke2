/**
 * WP-AC5F-2 — the case vocabulary, per kind of organisation
 * (docs/WP-AC5F_FirstRun_Kickoff.md §3.4).
 *
 * Every case screen, notice and desktop control reads these words through
 * useTerms(); no case screen hard-codes "case". Level and topic NAMES are
 * data (each customer names their own).
 *
 * Terminology ruling (docs/Terminology_Audit.md, Tery 2026-11-06): how
 * sensitive a document is reads "Sensitivity" for every industry except
 * police, which keeps "Classification" (document) and "Clearance" (person).
 * Topics, Listed/Unlisted and Roles are the same words everywhere, so they
 * are plain strings on the screens, not entries here.
 *
 * The server's refusal sentences stay byte-identical on the wire for every
 * customer (decision 3). localiseRefusal() shows the customer's word in
 * their place. A missing and a forbidden case produce the same server
 * sentence, so they produce the same displayed sentence too: still no oracle.
 * Police words are exactly today's words, so a police appliance reads exactly
 * as before.
 */
import { getApplianceProfile, useApplianceProfile } from "@/lib/applianceProfile";

export type Terms = {
  /** lower-case noun: "case" / "confidential file" / "claim" … */
  case: string;
  cases: string;
  /** the restricted kind, where the screens say "restricted case" */
  rcase: string;
  rcases: string;
  myCases: string;
  caseType: string;
  caseTypes: string;
  owner: string;
  deputy: string;
  members: string;
  subjects: string;
  custodian: string;
} & SensitivityTerms;

/** How sensitive a document is: the words around the level names. */
export type SensitivityTerms = {
  /** field label: "Classification" / "Sensitivity" */
  sens: string;
  /** filter option: "All classifications" / "All sensitivity levels" */
  sensAll: string;
  /** the list: "classification levels" / "sensitivity levels" */
  sensLevels: string;
  /** one of them: "classification level" / "sensitivity level" */
  sensLevel: string;
  /** picker option suffix for a level the caller doesn't hold */
  notHeldOption: string;
  /** picker option suffix for a held level that needs the downgrade permission */
  needsDowngradeOption: string;
  /** "3 {above your clearance} untouched" */
  aboveShort: string;
  /** "documents {visible at your clearance}" */
  youCanSee: string;
  /** person side, a column title: "Clearance" / "Can see" */
  canSee: string;
  /** the role screen's level chips */
  grantTitle: string;
  visibleToYou: string;
  nothingVisible: string;
  defaultsToYours: string;
  notVisibleToYou: string;
  notRecorded: string;
  /** "Visible to: everyone {cleared for} Protected B" */
  everyoneWho: string;
  /** what a role gives: "grants Protected B clearance" / "can see Protected B" */
  roleSees: (names: string) => string;
};

const SENS_POLICE: SensitivityTerms = {
  sens: "Classification",
  sensAll: "All classifications",
  sensLevels: "classification levels",
  sensLevel: "classification level",
  notHeldOption: " (above your clearance)",
  needsDowngradeOption: " (requires down-classification permission)",
  aboveShort: "above your clearance",
  youCanSee: "visible at your clearance",
  canSee: "Clearance",
  grantTitle: "Clearance granted to members",
  visibleToYou: "Visible at your clearance",
  nothingVisible: "Nothing visible at your clearance",
  defaultsToYours: "Defaults to your clearance",
  notVisibleToYou: "above your current clearance",
  notRecorded: "Classification not recorded — treat as your clearance",
  everyoneWho: "everyone cleared for",
  roleSees: (names) => `grants ${names} clearance`
};

const SENS: SensitivityTerms = {
  sens: "Sensitivity",
  sensAll: "All sensitivity levels",
  sensLevels: "sensitivity levels",
  sensLevel: "sensitivity level",
  notHeldOption: " (not a level you can see)",
  needsDowngradeOption: " (needs permission to choose a lower level)",
  aboveShort: "at levels you can't see",
  youCanSee: "you can see",
  canSee: "Can see",
  grantTitle: "Sensitivity levels members can see",
  visibleToYou: "Visible to you",
  nothingVisible: "Nothing you can see",
  defaultsToYours: "Defaults to the most sensitive level you can see",
  notVisibleToYou: "at a sensitivity level you can't see",
  notRecorded: "Sensitivity not recorded — treat it as the most sensitive level you can see",
  everyoneWho: "everyone who can see",
  roleSees: (names) => `can see ${names}`
};

export const TERMS: Record<string, Terms> = {
  police: {
    case: "case", cases: "cases", rcase: "restricted case", rcases: "restricted cases",
    myCases: "My cases", caseType: "Case type", caseTypes: "Case types",
    owner: "Owner", deputy: "Deputy", members: "Members", subjects: "Subjects", custodian: "Custodian",
    ...SENS_POLICE
  },
  education: {
    case: "confidential file", cases: "confidential files", rcase: "confidential file", rcases: "confidential files",
    myCases: "My confidential files", caseType: "Kind of file", caseTypes: "Kinds of file",
    owner: "File lead", deputy: "Backup lead", members: "People on this file", subjects: "Who this file is about",
    custodian: "Privacy officer",
    ...SENS
  },
  shipping: {
    case: "claim", cases: "claims", rcase: "restricted claim", rcases: "restricted claims",
    myCases: "My claims", caseType: "Claim type", caseTypes: "Claim types",
    owner: "Claim owner", deputy: "Deputy owner", members: "Claim team", subjects: "Involved parties",
    custodian: "Compliance lead",
    ...SENS
  },
  legal: {
    case: "matter", cases: "matters", rcase: "walled matter", rcases: "walled matters",
    myCases: "My matters", caseType: "Matter type", caseTypes: "Matter types",
    owner: "Responsible lawyer", deputy: "Supervising lawyer", members: "Matter team",
    subjects: "Adverse / conflicted parties", custodian: "Records / conflicts officer",
    ...SENS
  },
  hr: {
    case: "file", cases: "files", rcase: "confidential file", rcases: "confidential files",
    myCases: "My files", caseType: "File type", caseTypes: "File types",
    owner: "File owner", deputy: "Backup", members: "People on this file", subjects: "Who this file is about",
    custodian: "HR records lead",
    ...SENS
  },
  general: {
    case: "restricted folder", cases: "restricted folders", rcase: "restricted folder", rcases: "restricted folders",
    myCases: "My restricted folders", caseType: "Folder type", caseTypes: "Folder types",
    owner: "Owner", deputy: "Backup owner", members: "Members", subjects: "Excluded people", custodian: "Custodian",
    ...SENS
  }
};

export function termsFor(industry: string | null | undefined): Terms {
  return TERMS[industry ?? ""] ?? TERMS.police;
}

/** Outside React (clients, plain helpers): the words as of now. */
export function termsNow(): Terms {
  return termsFor(getApplianceProfile()?.industry);
}

/** The words for this appliance (police, i.e. today's, until the profile loads). */
export function useTerms(): Terms {
  return termsFor(useApplianceProfile()?.industry);
}

export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const lc = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/**
 * The server's fixed case sentences, in the customer's words. Matching is
 * exact: a sentence not listed here is shown as the server sent it.
 */
export function localiseRefusal(message: string | null | undefined, t: Terms): string {
  if (!message) return message ?? "";
  const map: Record<string, string> = {
    "case not found": `${t.case} not found`,
    "Restricted cases need a custodian. Ask your administrator.":
      `${cap(t.rcases)} need a ${lc(t.custodian)}. Ask your administrator.`,
    "A subject of a case cannot be one of its members.":
      `Someone this ${t.case} is about cannot be on it.`,
    "Its uploader is not on this case; copy it instead.": `Its uploader is not on this ${t.case}; copy it instead.`,
    "Retire is possible only once the case holds no documents.":
      `Retire is possible only once the ${t.case} holds no documents.`,
    "Restricted cases are turned off on this appliance.": `${cap(t.rcases)} are turned off on this appliance.`,
    "Restricted cases can be turned off only when none is open, closed or archived. Retire them first.":
      `${cap(t.rcases)} can be turned off only when none is open, closed or archived. Retire them first.`,
    "Only the case owner can do this.": `Only the ${lc(t.owner)} can do this.`,
    "Only the case owner or deputy can do this.": `Only the ${lc(t.owner)} or ${lc(t.deputy)} can do this.`,
    "The deputy must be someone other than the owner.":
      `The ${lc(t.deputy)} must be someone other than the ${lc(t.owner)}.`,
    "The deputy must be an active member of the case.": `The ${lc(t.deputy)} must be on the ${t.case}.`,
    "The owner must be an active member of the case.": `The ${lc(t.owner)} must be on the ${t.case}.`,
    "The owner cannot be removed.": `The ${lc(t.owner)} cannot be removed.`,
    "Already a member of this case.": `Already on this ${t.case}.`,
    "Already in this case.": `Already in this ${t.case}.`,
    "This case is retired.": `This ${t.case} is retired.`,
    "Only an archived case can be reactivated.": `Only an archived ${t.case} can be reactivated.`,
    "A case needs a name.": `A ${t.case} needs a name.`,
    "case type not found": `${lc(t.caseType)} not found`,
    "A case type with this name already exists.": `A ${lc(t.caseType)} with this name already exists.`,
    "Your role may not create cases of this type.": `Your role may not create ${t.cases} of this type.`,
    "Only restricted case types can be used for now.": `Only ${t.rcase} types can be used for now.`
  };
  // Police keeps today's sentences exactly.
  if (t === TERMS.police) return message;
  return map[message] ?? message;
}
