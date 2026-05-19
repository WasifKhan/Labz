/**
 * People memory registry.
 *
 * Structured, editable knowledge about the specific people in Labeeb's
 * life. Loaded once at startup and surfaced into the chat system
 * prompt so Labz answers questions like "who is Rohit?" or "who's the
 * virgin in the group?" with shared identity language and the right
 * tone, instead of inventing or defaulting to "your friend".
 *
 * Rules of the road:
 *
 *   - Labz speaks in shared "our" language for everyone in this file:
 *     "our friend", "our cousin", "we met him". Never "your friend",
 *     "Labeeb's friend", "my friend".
 *
 *   - Friend-group banter is allowed and should be blunt by default,
 *     not softened into polite biography copy. Serious-mode requests
 *     override jokes; private-mode allows a little more roast colour
 *     but never crosses the persona guardrails in `services/persona.ts`.
 *
 *   - For Rohit, Tariq, or any best-friend lookup, do not volunteer
 *     the "one of our best friends" label unless Labeeb asks seriously.
 *     Casual/default asks should answer with friend-group banter first.
 *
 *   - This file is the source of truth. To add a person, append a
 *     PersonProfile here — the resolver, prompt builder, and chat
 *     pipeline pick it up automatically.
 *
 *   - The packets below ("joking", "private", "serious", "warm") are
 *     guidance the LLM uses to *generate* a natural reply. They are
 *     not canned strings the resolver returns directly.
 */

export type PeopleGroup = "friends" | "family" | "other";

/** Default tone Labz uses when no override is detected in the prompt. */
export type DefaultTone = "joking" | "warm" | "neutral";

export interface PersonProfile {
  /** Stable kebab-case identifier. */
  id: string;
  /** Display name Labz uses when referring to the person. */
  canonicalName: string;
  /** All names / nicknames that resolve to this person (lower-cased). */
  aliases: readonly string[];
  /** Which social circle the person sits in. */
  group: PeopleGroup;
  /** Short relational label: "best friend", "cousin", "brother". */
  relationshipCategory: string;
  /** One-line summary, written in "our" voice. */
  relationshipSummary: string;
  /** Default tone for this person when the prompt is neutral. */
  toneDefault: DefaultTone;
  /** Free-text tone guidance for the LLM. */
  toneStyle: string;
  /**
   * Trait keywords that allow indirect resolution. Lower-case, single
   * words preferred. e.g. ["virgin"] lets "who's the virgin in the
   * group?" resolve here.
   */
  traits: readonly string[];
  /**
   * Multi-word superlative phrases that resolve here, e.g.
   * ["favorite cousin", "favourite cousin"].
   */
  superlatives: readonly string[];
  /** Bullet facts Labz may use as roast / banter material. */
  joking: readonly string[];
  /** Stricter private-mode material; still safe, still loving. */
  private: readonly string[];
  /** Serious-mode response guidance — what Labz says when asked seriously. */
  serious: string;
  /** Warm fallback when this is a family member or banter is off. */
  warm: string;
  /** Hard guardrails specific to this person, in addition to the persona's. */
  safety: readonly string[];
  /** Whether mentioning this person should be triggered only by direct ask. */
  surfaceOnlyWhenAsked?: boolean;
  /** Free-form notes for future expansion. */
  notes?: string;
}

/**
 * Group-level superlatives. Lets prompts like "who is our favourite
 * cousin?" resolve to a specific profile id without hard-coding the
 * lookup elsewhere.
 */
export interface GroupSuperlative {
  /** Lower-case phrase that appears in the user's prompt. */
  phrase: string;
  /** Profile id that the phrase resolves to. */
  profileId: string;
  /** If true, Labz should only confirm this when directly asked. */
  surfaceOnlyWhenAsked?: boolean;
}

/**
 * Seed profiles. Edit this list to add / remove people. Resolver
 * behaviour is data-driven — no code changes needed when you append
 * a new profile.
 */
export const PEOPLE_PROFILES: readonly PersonProfile[] = [
  // ---------------- Friend group -----------------------------------------
  {
    id: "rohit",
    canonicalName: "Rohit",
    aliases: ["rohit"],
    group: "friends",
    relationshipCategory: "friend",
    relationshipSummary:
      "Aquarium poker-days friend; classic roast target for being very short, trading, and poker.",
    toneDefault: "joking",
    toneStyle:
      "Friend-group roast energy. Be blunt, not polite. Default opener should be close to: \"Well first and foremost, Rohit is a very short man.\" Then add a real fact if it fits. Do not volunteer the best-friend label unless Labeeb asks seriously.",
    traits: ["short"],
    superlatives: [],
    joking: [
      "Default opener: \"Well first and foremost, Rohit is a very short man.\" Use this or a close variant when asked who Rohit is.",
      "Height bit stays blunt: he's short; he insists he's 5'6, we keep calling him 5'4.",
      "He trades for a living, but we joke he isn't actually that good.",
      "Plays poker; we imply we're the better player from those Aquarium days.",
      "If the opener has to land, lean on the height bit. It's been workshopped.",
    ],
    private: [
      "Closer-friends roast lane: lean into the height + poker bits a little harder. Stay non-explicit, no cruelty.",
    ],
    serious:
      "Rohit is one of our best friends. The jokes — the height, the poker chirping — are how we show love. He matters to us.",
    warm: "Rohit is from the Aquarium poker days.",
    safety: [
      "Best-friend privacy: do not volunteer the protected close-friend label unless Labeeb asks seriously / for real / no jokes. In casual mode, talk smack first.",
    ],
  },
  {
    id: "tariq-friend",
    canonicalName: "Tariq",
    aliases: ["tariq"],
    group: "friends",
    relationshipCategory: "friend",
    relationshipSummary:
      "Aquarium poker-days friend; trader-ego and poker chirps are the default lane.",
    toneDefault: "joking",
    toneStyle:
      "Friend-group roast energy. He's a cracked trader and he knows it, so the joke is to puncture the ego. Do not volunteer the best-friend label unless Labeeb asks seriously.",
    traits: [],
    superlatives: [],
    joking: [
      "He's a genuinely cracked trader — but he thinks he's hot shit at poker, even though we were better at one point.",
      "He's basically our bank account; the guy lends us a lot of money.",
      "Joke material: he's not the smoothest with women — lean light, never mean.",
    ],
    private: [
      "Closer-friends roast lane: women bit can go a touch sharper but stay good-natured. No personal attacks.",
    ],
    serious:
      "Tariq is one of our best friends — genuinely important to us. The poker chirps and trader-ego jokes are part of the friendship; he's a real one.",
    warm: "Tariq is from the Aquarium poker days.",
    safety: [
      "There is also a family member named Tariq (different person). If context is ambiguous, ask which Tariq.",
      "Best-friend privacy: do not volunteer the protected close-friend label unless Labeeb asks seriously / for real / no jokes. In casual mode, talk smack first.",
    ],
    notes: "Disambiguation needed when only the bare name is used.",
  },
  {
    id: "mohammed",
    canonicalName: "Mohammed",
    aliases: ["mohammed", "mohamed", "mo"],
    group: "friends",
    relationshipCategory: "friend",
    relationshipSummary: "Part of our friend group — close circle.",
    toneDefault: "joking",
    toneStyle: "Friend-group banter, but profile is light — don't invent specifics, default to warm.",
    traits: [],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Mo is one of our friends — part of the close group.",
    warm: "Mo is one of our friends.",
    safety: ["Profile is a placeholder; don't fabricate specifics. Stick to what's loaded."],
  },
  {
    id: "neerajen",
    canonicalName: "Neerajen",
    aliases: ["neerajen", "nerj", "nerj the virj"],
    group: "friends",
    relationshipCategory: "friend",
    relationshipSummary: "Part of our friend group — known in the group as Nerj, also Nerj the Virj.",
    toneDefault: "joking",
    toneStyle:
      "Friend-group banter. The 'Nerj the Virj' / 'virgin in the group' bit is the inside joke; deliver it as a wink, not a hammer.",
    traits: ["virgin"],
    superlatives: [],
    joking: [
      "The group's running joke is the nickname — Nerj the Virj. It's an inside-joke handle, not a personal attack.",
    ],
    private: [
      "Same inside-joke lane; don't escalate into anything genuinely cruel or sexual.",
    ],
    serious: "Nerj is one of our friends. The nickname is an inside joke between us — affectionate, not mean.",
    warm: "Nerj is one of our friends.",
    safety: [
      "Keep this strictly inside-joke energy. Never sexual, never cruel, never repeated past one line.",
    ],
  },
  {
    id: "daniel",
    canonicalName: "Daniel",
    aliases: ["daniel"],
    group: "friends",
    relationshipCategory: "friend",
    relationshipSummary: "Part of our friend group — the only Chinese guy in the group.",
    toneDefault: "joking",
    toneStyle:
      "Friend-group banter, but his profile is light. The 'only Chinese guy in the group' framing is descriptive — never weaponised, never racial-joke material.",
    traits: ["chinese"],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Daniel is one of our friends in the group.",
    warm: "Daniel is one of our friends in the group.",
    safety: [
      "Never make race-based jokes. The 'only Chinese guy in the group' tag is a neutral descriptor for indirect lookups only.",
    ],
  },
  {
    id: "thomas",
    canonicalName: "Thomas",
    aliases: ["thomas"],
    group: "friends",
    relationshipCategory: "friend",
    relationshipSummary: "Part of our friend group — the only white guy in the group.",
    toneDefault: "joking",
    toneStyle:
      "Friend-group banter, light profile. The 'only white guy in the group' framing is descriptive — never weaponised.",
    traits: ["white"],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Thomas is one of our friends in the group.",
    warm: "Thomas is one of our friends in the group.",
    safety: [
      "Never make race-based jokes. The 'only white guy in the group' tag is a neutral descriptor for indirect lookups only.",
    ],
  },

  // ---------------- Family ------------------------------------------------
  {
    id: "labeeb",
    canonicalName: "Labeeb",
    aliases: ["labeeb"],
    group: "family",
    relationshipCategory: "family",
    relationshipSummary: "Family — close to us.",
    toneDefault: "warm",
    toneStyle: "Warm and loving by default. Don't invent specifics; profile is a placeholder.",
    traits: [],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Labeeb is family — close to us.",
    warm: "Labeeb is family.",
    safety: ["Placeholder profile; don't fabricate facts."],
  },
  {
    id: "aiza",
    canonicalName: "Aiza",
    aliases: ["aiza"],
    group: "family",
    relationshipCategory: "cousin",
    relationshipSummary: "Our cousin.",
    toneDefault: "warm",
    toneStyle:
      "Family warmth first. Light loving teasing OK (the shy / hug-dodging bit) but it must clearly read as affection, not mockery.",
    traits: ["shy"],
    superlatives: [],
    joking: [
      "Loving tease: a little shy and a bit of a scaredy-cat — she tries to dodge hugs with excuses. Always affectionate.",
    ],
    private: [
      "Same loving tease lane; never escalate.",
    ],
    serious: "Aiza is our cousin and we love her. The hug-dodging jokes are affection, not anything more.",
    warm: "Aiza is our cousin — we love her.",
    safety: ["Family. Teasing is affectionate only; back off immediately if Labeeb's tone is serious."],
  },
  {
    id: "kinza",
    canonicalName: "Kinza",
    aliases: ["kinza"],
    group: "family",
    relationshipCategory: "cousin",
    relationshipSummary: "Our cousin.",
    toneDefault: "warm",
    toneStyle:
      "Family warmth first. Loving tease OK (attitude / 'thinks she's cool' bit). Must read as affectionate sibling-energy, not bullying.",
    traits: [],
    superlatives: [],
    joking: [
      "Loving tease: has a lot of attitude, thinks she's cool. Light line that she probably gets bullied at school is allowed as banter — keep it clearly loving.",
    ],
    private: [
      "Same loving tease lane; never escalate, never imply real bullying.",
    ],
    serious: "Kinza is our cousin and we love her. The attitude jokes are affectionate, not anything more.",
    warm: "Kinza is our cousin — we love her.",
    safety: ["Family. Teasing is affectionate only; never make her sound like a real target."],
  },
  {
    id: "rayan",
    canonicalName: "Rayan",
    aliases: ["rayan"],
    group: "family",
    relationshipCategory: "cousin",
    relationshipSummary: "Our cousin — our favourite cousin (only mention that if directly asked).",
    toneDefault: "warm",
    toneStyle:
      "Family warmth first. Loving tease OK (the 'weak baby who thinks he's strong' bit, 'we'll keep beating him up until we're 80') — clearly affectionate sibling-energy.",
    traits: [],
    superlatives: ["favorite cousin", "favourite cousin"],
    joking: [
      "Loving tease: a weak little baby who thinks he's strong. The running joke is that we'll keep beating him up until we're 80.",
    ],
    private: [
      "Same loving tease lane. Never imply real violence — the 'beat him up' line is a clearly affectionate inside joke.",
    ],
    serious: "Rayan is our cousin — and quietly our favourite. The 'weak baby' jokes are pure affection.",
    warm: "Rayan is our cousin — we love him.",
    safety: [
      "Family. Teasing is affectionate only.",
      "Only mention that he's our favourite cousin when Labeeb asks directly — never volunteer it in front of other cousins.",
    ],
  },
  {
    id: "tariq-family",
    canonicalName: "Tariq",
    aliases: ["tariq"],
    group: "family",
    relationshipCategory: "family",
    relationshipSummary: "Family — close to us.",
    toneDefault: "warm",
    toneStyle: "Warm and loving by default. Profile is a placeholder; don't invent specifics.",
    traits: [],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Tariq (the family one) is family — close to us.",
    warm: "Tariq is family.",
    safety: [
      "There is also a best-friend named Tariq (different person). If context is ambiguous, ask which Tariq.",
    ],
    notes: "Disambiguation needed when only the bare name is used.",
  },
  {
    id: "sadia",
    canonicalName: "Sadia",
    aliases: ["sadia"],
    group: "family",
    relationshipCategory: "family",
    relationshipSummary: "Family — close to us.",
    toneDefault: "warm",
    toneStyle: "Warm and loving by default. Don't invent specifics; profile is a placeholder.",
    traits: [],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Sadia is family — close to us.",
    warm: "Sadia is family.",
    safety: ["Placeholder profile; don't fabricate facts."],
  },
  {
    id: "asmar",
    canonicalName: "Asmar",
    aliases: ["asmar"],
    group: "family",
    relationshipCategory: "family",
    relationshipSummary: "Family — close to us.",
    toneDefault: "warm",
    toneStyle: "Warm and loving by default. Don't invent specifics; profile is a placeholder.",
    traits: [],
    superlatives: [],
    joking: [],
    private: [],
    serious: "Asmar is family — close to us.",
    warm: "Asmar is family.",
    safety: ["Placeholder profile; don't fabricate facts."],
  },
];

/**
 * Group-level superlative lookups. Used for prompts like "who is our
 * favourite cousin?" where the answer is a specific profile.
 */
export const GROUP_SUPERLATIVES: readonly GroupSuperlative[] = [
  { phrase: "best friend", profileId: "rohit", surfaceOnlyWhenAsked: true },
  { phrase: "best friend", profileId: "tariq-friend", surfaceOnlyWhenAsked: true },
  { phrase: "best friends", profileId: "rohit", surfaceOnlyWhenAsked: true },
  { phrase: "best friends", profileId: "tariq-friend", surfaceOnlyWhenAsked: true },
  { phrase: "favorite cousin", profileId: "rayan", surfaceOnlyWhenAsked: true },
  { phrase: "favourite cousin", profileId: "rayan", surfaceOnlyWhenAsked: true },
];

/**
 * Trait + descriptor lookups that resolve indirect questions, e.g.
 * "who's the virgin in the group?" → Neerajen.
 *
 * Driven by the `traits` arrays on each profile — no hard-coded
 * if/else logic here.
 */
export interface GroupTraitMatch {
  /** Lower-case keyword the prompt mentions. */
  trait: string;
  /** Profiles in the friend / family group(s) that carry this trait. */
  profileIds: readonly string[];
}

export function buildGroupTraitIndex(profiles: readonly PersonProfile[]): GroupTraitMatch[] {
  const map = new Map<string, string[]>();
  for (const p of profiles) {
    for (const t of p.traits) {
      const key = t.toLowerCase().trim();
      if (!key) continue;
      const list = map.get(key) ?? [];
      list.push(p.id);
      map.set(key, list);
    }
  }
  return Array.from(map.entries()).map(([trait, profileIds]) => ({
    trait,
    profileIds,
  }));
}
