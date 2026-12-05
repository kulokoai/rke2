/**
 * Plain-language explanations for the set-up and admin screens (Tery,
 * 2026-11-05: "a first time user will need help understanding what these
 * settings do, and functionally what they mean").
 *
 * ADMIN SCREENS ONLY. Topics are explained here because these screens are
 * opened only by administrators, who already see every topic (Tery's ruling
 * narrowing UX2 §3-δ item 8, 2026-11-05). The upload picker, "Restrict to…"
 * and every non-admin screen stay silent about topics, as before: an
 * explanation there would hint that topics the reader cannot see exist.
 *
 * Terminology ruling (docs/Terminology_Audit.md, 2026-11-06): one word per
 * idea. Sensitivity (police: Classification), Topic (listed / unlisted),
 * Role. Examples come in one set per kind of organisation, and every level
 * named in them is the appliance's OWN current name: rename "Protected A"
 * and the help says the new name.
 */
import type { ReactNode } from "react";
import { cap, lc, termsFor, type Terms } from "@/lib/terms";

export type HelpTopic = "levels" | "roles" | "labels" | "caseTypes" | "users" | "custodian" | "organisation";
export type HelpKind = "police" | "education" | "shipping" | "legal" | "hr" | "general";
export type HelpLevel = {
  code: string;
  rank?: number;
  display_label: string;
  hidden?: boolean;
  description?: string | null;
};

export type HelpCtx = {
  kind: HelpKind;
  w: Terms;
  /** The appliance's (or the wizard's) levels, lowest first. */
  levels: HelpLevel[];
  /** True when `levels` are the live/wizard names, not the pack defaults. */
  live: boolean;
  /** A level's current name, by code. */
  L: (code: string) => string;
};

export type Explainer = {
  title: string;
  intro: ReactNode;
  points: ReactNode[];
  exampleTitle: string;
  examples: ReactNode[];
};

const U = "UNCLASSIFIED";
const A = "PROTECTED_A";
const B = "PROTECTED_B";
const C = "PROTECTED_C";
const STANDARD: Record<string, string> = { [U]: "Unclassified", [A]: "Protected A", [B]: "Protected B", [C]: "Protected C" };

/** Each starter set's level names (backend/kuloko_api/starter_packs/*.json); absent = hidden. */
const PACK_LEVELS: Record<HelpKind, Record<string, string>> = {
  police: { [U]: "Unclassified", [A]: "Protected A", [B]: "Protected B", [C]: "Protected C" },
  education: { [U]: "General", [A]: "Sensitive" },
  shipping: { [U]: "Internal", [A]: "Confidential", [B]: "Restricted" },
  legal: { [U]: "Public", [A]: "Confidential", [B]: "Privileged" },
  hr: { [U]: "Internal", [A]: "Confidential" },
  general: { [U]: "Internal" }
};

/** What each starter-set level is typically for. Shown only while the level keeps its starter name. */
const LEVEL_USE: Record<HelpKind, Record<string, string>> = {
  police: {
    [U]: "the community bulletin. Every officer and civilian sees it.",
    [A]: "patrol briefings. Constables and up.",
    [B]: "investigation files. Detectives, analysts, supervisors.",
    [C]: "professional standards reviews. Supervisors only."
  },
  education: {
    [U]: "timetables, curriculum, policies. All staff.",
    [A]: "student support notes and staff matters. Counsellors and principals."
  },
  shipping: {
    [U]: "schedules and procedures. Everyone.",
    [A]: "rates and customer contracts. Dispatch and up.",
    [B]: "claims, incidents and legal advice. Claims and finance."
  },
  legal: {
    [U]: "published work and precedents. Everyone.",
    [A]: "client files. Associates and partners.",
    [B]: "privileged advice and settlement strategy. Partners."
  },
  hr: {
    [U]: "policies, forms and the handbook. All staff.",
    [A]: "personnel files and pay. HR and payroll."
  },
  general: {
    [U]: "policies, procedures, product sheets. Everyone with a login sees them."
  }
};

const EXAMPLE_TITLE: Record<HelpKind, string> = {
  police: "In a police service",
  education: "In a school division",
  shipping: "In a shipping company",
  legal: "In a law firm",
  hr: "In an HR bureau",
  general: "For example"
};

export function helpKind(industry: string | null | undefined): HelpKind {
  return industry && industry in PACK_LEVELS ? (industry as HelpKind) : "general";
}

function packLevels(kind: HelpKind): HelpLevel[] {
  return [U, A, B, C].map((code, rank) => ({
    code,
    rank,
    display_label: PACK_LEVELS[kind][code] ?? STANDARD[code],
    hidden: !(code in PACK_LEVELS[kind])
  }));
}

export function helpContext(industry: string | null | undefined, levels?: HelpLevel[] | null): HelpCtx {
  const kind = helpKind(industry);
  const live = !!levels && levels.length > 0;
  const list = live
    ? [...levels!].sort((x, y) => (x.rank ?? 0) - (y.rank ?? 0))
    : packLevels(kind);
  const byCode = new Map(list.map((l) => [l.code, l.display_label]));
  return {
    kind,
    w: termsFor(kind),
    levels: list,
    live,
    L: (code) => byCode.get(code) ?? PACK_LEVELS[kind][code] ?? STANDARD[code] ?? code
  };
}

/** "Think of a building": the one picture that works in every industry. */
function building(c: HelpCtx): ReactNode {
  return (
    <>
      <strong>Think of a building.</strong> {cap(c.w.sens)} levels are the floors your badge opens. Topics are the
      locked rooms you hold keys to. A {c.w.rcase} is the guest list for one meeting room. Being on the list never
      opens a floor your badge doesn&apos;t.
    </>
  );
}

const where = (c: HelpCtx) => (
  <>
    <strong>Where to change them:</strong> Admin → Roles &amp; permissions → <em>{cap(c.w.sensLevels)}</em>, at the top:
    rename, describe, hide or unhide. To change who sees a level, tick it on a role on the same page.
  </>
);

function levelExamples(c: HelpCtx): ReactNode[] {
  const base = c.levels[0]?.code;
  const inUse = c.levels.filter((l) => !l.hidden);
  const out: ReactNode[] = inUse.map((l) => {
    const use = l.description?.trim()
      ? l.description.trim()
      : l.display_label === PACK_LEVELS[c.kind][l.code]
        ? LEVEL_USE[c.kind][l.code]
        : null;
    return (
      <>
        <strong>{l.display_label}</strong>
        {l.code === base ? " (base)" : ""}
        {use ? `: ${use}` : ""}
      </>
    );
  });
  if (inUse.length === 1) {
    out.push(
      <>
        Most organisations of this kind need nothing more. Turn on a second level only if some documents must be kept
        from some staff, e.g. for payroll or board papers.
      </>
    );
  }
  const off = c.levels.filter((l) => l.hidden);
  if (c.live && off.length) {
    out.push(<>Not in use: {off.map((l) => l.display_label).join(", ")}. You can turn one on later.</>);
  }
  return out;
}

const ROLE_EX: Record<HelpKind, (c: HelpCtx) => ReactNode[]> = {
  police: ({ L }) => [
    <><strong>Constable</strong>: ask questions and upload; sees {L(U)} and {L(A)}; topic Patrol.</>,
    <><strong>Detective</strong>: adds {L(B)} and the Major Crime topic.</>,
    <><strong>Records Officer</strong>: the custodian of restricted cases. Sees their codes and members, never their documents.</>
  ],
  education: ({ L }) => [
    <><strong>Teacher</strong>: sees {L(U)}; topic Curriculum.</>,
    <><strong>Counsellor</strong>: adds {L(A)} and the Student Support topic; may open confidential files.</>,
    <><strong>Privacy Officer</strong>: looks after confidential files without reading them.</>
  ],
  shipping: ({ L }) => [
    <><strong>Dispatcher</strong>: sees {L(U)} and {L(A)}; topics Operations and Customs.</>,
    <><strong>Claims Handler</strong>: adds {L(B)} and the Finance and Legal topics; may open restricted claims.</>,
    <><strong>Compliance Lead</strong>: looks after restricted claims without reading them.</>
  ],
  legal: ({ L }) => [
    <><strong>Associate</strong>: sees {L(U)} and {L(A)}; topics Litigation and Corporate.</>,
    <><strong>Partner</strong>: adds {L(B)} and the Finance topic; may open walled matters.</>,
    <><strong>Conflicts Officer</strong>: looks after walled matters without reading them.</>
  ],
  hr: ({ L }) => [
    <><strong>HR Generalist</strong>: sees {L(U)} and {L(A)}; topic HR.</>,
    <><strong>Payroll Clerk</strong>: topics Payroll and Finance.</>,
    <><strong>HR Records Lead</strong>: looks after confidential files without reading them.</>
  ],
  general: () => [
    <><strong>Staff</strong>: everyone asks questions and uploads. For most businesses this one role is enough.</>,
    <>Add <strong>Managers</strong> only if you turned on a second level for documents staff should not see.</>
  ]
};

const TOPIC_EX: Record<HelpKind, (c: HelpCtx) => ReactNode[]> = {
  police: ({ L }) => [
    <><strong>Major Crime</strong> (unlisted): a robbery file at {L(B)} is seen by major-crime detectives, not by a traffic detective who can also see {L(B)}.</>,
    <><strong>Professional Standards</strong> (unlisted): complaint reviews, for that unit only.</>,
    <><strong>Patrol</strong> (listed): any officer can file a document under Patrol; the roles given Patrol see it.</>
  ],
  education: () => [
    <><strong>Student Support</strong> (unlisted): counselling notes, for counsellors and principals only.</>,
    <><strong>Staff</strong> (unlisted): staff matters, for principals.</>,
    <><strong>Curriculum</strong> (listed): anyone can file lesson material under it; teachers see it.</>
  ],
  shipping: () => [
    <><strong>Legal</strong> (unlisted): legal advice on a claim, for claims handlers only.</>,
    <><strong>Finance</strong> (listed): anyone can send an invoice to Finance; only finance analysts and claims handlers see it.</>
  ],
  legal: () => [
    <><strong>Litigation</strong> and <strong>Corporate</strong> (listed): practice groups. Anyone can file under them; only that group sees it.</>,
    <><strong>Finance</strong> (listed): firm accounts, for partners.</>
  ],
  hr: () => [
    <><strong>Payroll</strong> (listed): anyone can send a pay query to Payroll; only payroll clerks and HR managers see it.</>,
    <><strong>HR</strong> (listed): forms and requests for the HR team.</>
  ],
  general: () => [
    <><strong>HR</strong> (listed): anyone can send HR a document; only HR staff see it.</>,
    <><strong>Legal</strong> (unlisted): contracts and disputes for the legal team.</>
  ]
};

const CASE_EX: Record<HelpKind, ReactNode[]> = {
  police: [
    <><strong>Internal investigation</strong>: opened by a Major Crime Supervisor; members reviewed every 90 days.</>,
    <><strong>Informant handling</strong>: reviewed every 30 days.</>
  ],
  education: [
    <><strong>Safeguarding concern</strong>: opened by a counsellor or principal; reviewed every 30 days.</>,
    <><strong>Staff conduct complaint</strong>: principals only; reviewed every 90 days.</>
  ],
  shipping: [
    <><strong>Cargo claim</strong>: opened by a claims handler; reviewed every 90 days.</>,
    <><strong>Theft inquiry</strong>: reviewed every 30 days.</>
  ],
  legal: [
    <><strong>Conflict wall</strong>: opened by a partner; the team is reviewed every 90 days.</>,
    <><strong>Matter</strong>: reviewed every 180 days.</>
  ],
  hr: [
    <><strong>Workplace investigation</strong>: opened by an HR manager; reviewed every 90 days.</>,
    <><strong>Accommodation</strong>: reviewed every 180 days.</>
  ],
  general: [
    <><strong>HR investigation</strong>, <strong>Legal matter</strong> or <strong>Board confidential</strong>: opened by a manager, seen only by the people they name.</>
  ]
};

const USER_EX: Record<HelpKind, (c: HelpCtx) => ReactNode[]> = {
  police: ({ L }) => [<>A new constable: create the account, then give them the <strong>Constable</strong> role. They see {L(U)} and {L(A)} patrol material, nothing more.</>],
  education: ({ L }) => [<>A new teacher: create the account, then give them the <strong>Teacher</strong> role. They see {L(U)} material and Curriculum.</>],
  shipping: ({ L }) => [<>A new dispatcher: create the account, then give them the <strong>Dispatcher</strong> role. They see {L(U)} and {L(A)} operations material.</>],
  legal: ({ L }) => [<>A new associate: create the account, then give them the <strong>Associate</strong> role. They see {L(U)} and {L(A)} files in their practice groups.</>],
  hr: ({ L }) => [<>A new HR generalist: create the account, then give them the <strong>HR Generalist</strong> role. They see {L(U)} and {L(A)} HR material.</>],
  general: () => [<>A new employee: create the account, then give them the <strong>Staff</strong> role.</>]
};

const CUSTODIAN_EX: Record<HelpKind, ReactNode[]> = {
  police: [<>Usually the <strong>Records Officer</strong>.</>],
  education: [<>Usually the division&apos;s <strong>Privacy Officer</strong>.</>],
  shipping: [<>Usually the <strong>Compliance Lead</strong>.</>],
  legal: [<>Usually the <strong>Conflicts Officer</strong> or records manager.</>],
  hr: [<>Usually the <strong>HR Records Lead</strong>.</>],
  general: [<>Usually an <strong>HR director</strong> or <strong>compliance officer</strong>.</>]
};

const ORG_EX: Record<HelpKind, (c: HelpCtx) => ReactNode[]> = {
  police: ({ L }) => [<>A police service: four levels ({L(U)} to {L(C)}), restricted cases on, for internal investigations and informant files.</>],
  education: ({ L }) => [<>A school division: two levels ({L(U)}, {L(A)}), confidential files on, for safeguarding and student support.</>],
  shipping: () => [<>A shipping company: three levels, restricted claims on, for cargo claims and theft inquiries.</>],
  legal: () => [<>A law firm: three levels up to privileged, walled matters on, for conflict walls.</>],
  hr: () => [<>An HR bureau: two levels, confidential files on, for workplace investigations.</>],
  general: () => [<>A small business: one level, one Staff role, restricted folders off.</>]
};

export function explain(topic: HelpTopic, c: HelpCtx): Explainer {
  const { w, L, kind } = c;
  const base = c.levels[0]?.code ?? U;
  const exampleTitle = EXAMPLE_TITLE[kind];
  switch (topic) {
    case "levels":
      return {
        title: `${cap(w.sensLevels)}: how sensitive a document is`,
        intro: (
          <>
            Every document gets <strong>one level</strong> when it is uploaded. A person sees it only if one of their
            roles can see that level. Levels go from least to most sensitive.
          </>
        ),
        points: [
          <>
            <strong>The base level ({L(base)}) is seen by everyone who signs in.</strong> Use it for everyday
            material.
          </>,
          <>
            <strong>A level that isn&apos;t in use</strong> is offered nowhere: not on upload and not on roles. You can
            turn it on later, and nothing already uploaded changes.
          </>,
          <>Seeing a higher level does not include the lower ones. A role sees exactly the levels ticked on it.</>,
          <>
            <strong>Not the same as topics.</strong> A level says <em>how sensitive</em> a document is; a topic says{" "}
            <em>what it is about</em>.
          </>,
          where(c),
          building(c)
        ],
        exampleTitle,
        examples: levelExamples(c)
      };
    case "roles":
      return {
        title: "Roles: what people can do and see",
        intro: <>A role is a job. Everyone in it gets the same three things:</>,
        points: [
          <>
            <strong>Permissions</strong>: what they can <em>do</em>, such as ask questions, upload documents or manage
            users.
          </>,
          <>
            <strong>{cap(w.sensLevels)}</strong>: which levels of document they can <em>see</em>.
          </>,
          <>
            <strong>Topics</strong>: which need-to-know topics they can see, on top of the level.
          </>,
          <>
            A person can have several roles and gets everything all of them give. To change what someone can see,
            change their roles, not the document.
          </>,
          <>
            <strong>Administrators</strong> run the appliance. They do not automatically see {w.rcases}, and they are
            never the {lc(w.custodian)}.
          </>
        ],
        exampleTitle,
        examples: ROLE_EX[kind](c)
      };
    case "labels":
      return {
        title: "Topics: need-to-know subjects",
        intro: (
          <>
            A level says <em>how sensitive</em> a document is. A topic says <em>what it is about</em>. To see a document
            with a topic, a person needs <strong>both</strong>: the document&apos;s level and the topic.
          </>
        ),
        points: [
          <>
            <strong>Either kind</strong>: a document with a topic reaches <strong>only the roles given that topic</strong>,
            even if others can see its level.
          </>,
          <>
            <strong>Unlisted</strong>: the topic&apos;s name is secret too. Only the people who have it, and
            administrators, know it exists.
          </>,
          <>
            <strong>Listed</strong>: the name is in everyone&apos;s list, so anyone who uploads can file a document under
            it, e.g. send a form to HR, but only HR then sees it.
          </>,
          <>A document with two topics needs both. Many organisations need no topics at all.</>,
          building(c)
        ],
        exampleTitle,
        examples: TOPIC_EX[kind](c)
      };
    case "caseTypes":
      return {
        title: `${w.caseTypes}: who may open ${w.rcases}`,
        intro: (
          <>
            A <strong>{w.rcase}</strong> is a short list of named people. Documents put into it are seen only by the
            people on it. Anyone else, including administrators and colleagues with the same role, gets &ldquo;{w.case}{" "}
            not found&rdquo;, exactly as if it did not exist.
          </>
        ),
        points: [
          <>
            A {lc(w.caseType)} sets its <strong>name</strong>, <strong>which roles may open one</strong> (they also need
            the &ldquo;create cases&rdquo; permission), and <strong>how often the people on it are reviewed</strong>.
          </>,
          <>
            Being on a {w.case} never lets anyone see a level they can&apos;t already see. Someone who can&apos;t see{" "}
            {L(B)} still can&apos;t see a {L(B)} document in the {w.case}.
          </>,
          <>
            Each {w.case} has a {lc(w.owner)} and can have a {lc(w.deputy)}. A <strong>{lc(w.custodian)}</strong> looks
            after all {w.rcases} without reading them.
          </>
        ],
        exampleTitle,
        examples: CASE_EX[kind]
      };
    case "users":
      return {
        title: "Users: the people who can sign in",
        intro: (
          <>
            Each person gets an account. What they can do and see comes <strong>only from their roles</strong>. After
            creating someone, give them a role on <strong>Roles &amp; permissions</strong>.
          </>
        ),
        points: [
          <>A new account gets a temporary password, which must be changed at first sign-in.</>,
          <>
            <strong>Deactivate</strong> instead of deleting. The account stops working at once, and its history stays in
            the audit log.
          </>,
          <>
            <strong>Reset password</strong> or <strong>reset authenticator</strong> when someone is locked out.
          </>
        ],
        exampleTitle,
        examples: USER_EX[kind](c)
      };
    case "custodian":
      return {
        title: `The ${lc(w.custodian)}: looks after ${w.rcases} without reading them`,
        intro: (
          <>
            The {lc(w.custodian)} sees each {w.case}&apos;s <strong>code and the people on it</strong>, never its name or
            documents. {cap(w.rcases)} can&apos;t be created until someone is the {lc(w.custodian)}.
          </>
        ),
        points: [
          <>They can archive or retire a {w.case}, and appoint a new {lc(w.owner)} when someone leaves.</>,
          <>They can add someone in an emergency. A written reason is required, and it is recorded in the audit log.</>,
          <>
            Administrators are deliberately <strong>not</strong> {lc(w.custodian)}s. Whoever runs the appliance should
            not also control the {w.cases}.
          </>
        ],
        exampleTitle,
        examples: CUSTODIAN_EX[kind]
      };
    case "organisation":
      return {
        title: "Organisation: what Kuloko shows",
        intro: (
          <>
            These settings decide which screens appear and which words they use. They <strong>never</strong> change who
            can see a document. That is decided by levels, topics, roles and {w.rcases}, on every request.
          </>
        ),
        points: [
          <>
            <strong>Name</strong>: shown beside KULOKO on every page and on the sign-in page.
          </>,
          <>
            <strong>{cap(w.rcases)}</strong>: turn off if you never need documents only named people may see. Those
            screens disappear. They can&apos;t be turned off while any {w.case} exists.
          </>,
          <>
            <strong>Run the set-up again</strong>: adds roles, topics and {w.caseTypes.toLowerCase()} from a starter
            set. It only adds; nothing already here is changed.
          </>
        ],
        exampleTitle,
        examples: ORG_EX[kind](c)
      };
  }
}
