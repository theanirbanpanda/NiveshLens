/**
 * Deterministic classification of exchange announcements.
 *
 * BSE publishes a bureaucratic subject line plus a free-text `HEADLINE` / `MORE`
 * body. This module turns that into a plain-English headline, a two-to-three line
 * factual summary, a sentiment dot and a category — with no model call and no
 * number that is not already present in the filing text.
 *
 * The rules are intentionally explicit so a reviewer can read them and know
 * exactly why a filing is red, green or grey. There is no keyword guessing on
 * the company's future: a promoter *pledge* is red, a promoter *disclosure*
 * without a pledge word is grey.
 */

export type AnnouncementSentiment = "negative" | "positive" | "neutral";

export type AnnouncementCategory =
  | "Promoter / Pledge"
  | "Regulatory / Compliance"
  | "Order Win / Expansion"
  | "Earnings & Results"
  | "Governance / ESOP"
  | "Investor Meet"
  | "Other";

export interface FilingText {
  subject: string;
  headline?: string | null;
  more?: string | null;
  exchangeCategory?: string | null;
  exchangeSubcategory?: string | null;
  critical?: boolean;
}

export interface ClassifiedAnnouncement {
  sentiment: AnnouncementSentiment;
  category: AnnouncementCategory;
  headline: string;
  summary: string;
  /** Sort weight: red filings surface first in the overview preview. */
  score: number;
  /** Money and share counts lifted verbatim from the filing text. */
  figures: string[];
}

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&#8217;": "'",
  "&apos;": "'",
  "&rsquo;": "'",
  "&lsquo;": "'",
  "&ldquo;": '"',
  "&rdquo;": '"',
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
};

/** BSE escapes apostrophes as `''`, `&#39;` or `&rsquo;` in the same field. */
export function cleanFilingText(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .replace(/&#x?[0-9a-f]+;|&[a-z]+;/gi, (m) => ENTITIES[m.toLowerCase()] ?? " ")
    .replace(/&rsquo;/gi, "'")
    .replace(/&lsquo;/gi, "'")
    .replace(/&ldquo;/gi, '"')
    .replace(/&rdquo;/gi, '"')
    .replace(/&#8217;/g, "'")
    .replace(/''/g, "'")
    .replace(/[""]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:.\-–—]$/, "")}…`;
}

/** Keep acronyms and tickers uppercase when a subject line arrives in caps. */
const ACRONYMS = new Set([
  "AGM",
  "AOA",
  "BSE",
  "CEO",
  "CFO",
  "CIN",
  "COO",
  "EGM",
  "EPC",
  "EPS",
  "ESG",
  "ESOP",
  "ESPS",
  "GST",
  "IPO",
  "KMP",
  "LODR",
  "LOA",
  "MD",
  "MOA",
  "MOU",
  "MOUS",
  "NCLT",
  "NCLAT",
  "NSE",
  "OFS",
  "PAT",
  "PIT",
  "QIP",
  "RTA",
  "SAST",
  "SEBI",
  "SME",
  "UPI",
]);

function isShouty(value: string): boolean {
  const letters = value.replace(/[^A-Za-z]/g, "");
  if (letters.length < 12) return false;
  const upper = letters.replace(/[^A-Z]/g, "").length;
  return upper / letters.length > 0.7;
}

function sentenceCase(value: string): string {
  if (!isShouty(value)) return value;
  return value
    .split(/\s+/)
    .map((word, index) => {
      const bare = word.replace(/[^A-Za-z0-9]/g, "");
      if (bare && ACRONYMS.has(bare.toUpperCase())) return word.toUpperCase();
      const lower = word.toLowerCase();
      if (index === 0) return lower.charAt(0).toUpperCase() + lower.slice(1);
      return lower;
    })
    .join(" ");
}

/** Strip "Announcement under Regulation 30 (LODR)-" and friends. */
export function cleanSubject(raw: string): string {
  let out = cleanFilingText(raw);
  const stripPrefix = [
    /^announcement\s+under\s+regulation\s*30\s*(?:\(lodr\))?\s*[-–—:]\s*/i,
    /^announcement\s+under\s+regulation\s*30.*?regulations?,?\s*2015\s*[-–—:]?\s*/i,
    /^disclosure\s+under\s+(?:the\s+)?regulation\s*30.*?[-–—:]\s*/i,
    /^intimation\s+under\s+(?:the\s+)?regulation\s*30.*?[-–—:]\s*/i,
    /^announcement\s+under\s+regulation\s*30.*?regulations?,?\s*2015\s*$/i,
    /^announcement\s+under\s+regulation\s*30.*$/i,
    /^disclosure\s+under\s+(?:the\s+)?regulation\s*30.*$/i,
  ];
  for (const re of stripPrefix) out = out.replace(re, "");

  out = out
    .replace(/\s*[-–—]\s*(?:disclosure|intimation|announcement)\s+under\s+(?:the\s+)?regulation\s*30.*$/i, "")
    .replace(/\s*[-–—]\s*disclosure\s+under\s+regulation\s*30.*$/i, "")
    .replace(/\s+of\s+the\s+company\s*$/i, "")
    .replace(/\s*[-–—:]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return out;
}

const LEAD_PATTERNS: RegExp[] = [
  /^(?:this is to (?:inform|intimate|submit) (?:you )?that)\s*/i,
  /^(?:we|the company)\s+(?:wish|would like|hereby)\s+(?:to\s+)?(?:inform|intimate|submit)(?: you)?\s+that\s*/i,
  /^(?:and\s+)?now,?\s*(?:we|the company)\s+(?:are|is)\s+pleased to inform(?: you)?\s+that\s*/i,
  /^(?:we|the company)\s+(?:are|is)\s+pleased to inform(?: you)?\s+that\s*/i,
  /^(?:pursuant to|in terms of|in compliance with)[^.]*?(?:19|20)\d{2}\s*,\s*/i,
  /^pursuant to (?:the )?(?:provisions of )?(?:regulation|reg\.?)\s*30[^.]*?(?:,\s*|\.\s+| that\s+)/i,
  /^in (?:terms|compliance) of (?:the )?(?:provisions of )?(?:regulation|reg\.?)\s*30[^.]*?(?:,\s*|\.\s+)/i,
  /^pursuant to (?:the )?sebi[^.]*?(?:,\s*|\.\s+)/i,
  /^with reference to the captioned subject,?\s*/i,
  /^the exchange (?:has|is|have) (?:been )?(?:received|informed)(?: that)?\s*/i,
  /^(?:please )?find (?:enclosed|attached)(?: herewith)?\s*/i,
  /^notice is hereby given that\s*/i,
];

/** Peel the legal wrapper off the body without dropping the actual facts. */
export function stripLegalLead(raw: string): string {
  let out = cleanFilingText(raw);
  for (let i = 0; i < 4; i++) {
    const before = out;
    for (const re of LEAD_PATTERNS) out = out.replace(re, "");
    if (out === before) break;
  }
  return out
    .replace(/\s*(?:kindly|please)\s+(?:take|note)[^.]*?(?:record|reference)\s*\.?$/i, "")
    .replace(/\s*this is for your (?:information|reference|records?)[^.]*\.?$/i, "")
    .replace(/\s*you are requested to (?:take|kindly)[^.]*\.?$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

const LEGAL_ONLY =
  /^(?:pursuant to|in compliance with|in terms of|under (?:the )?(?:provisions of )?(?:regulation|sebi)|the (?:above|said) (?:is|are) (?:for|being)|submitted (?:herewith|for your)|we refer\b|with reference\b|in continuation\b)/i;

function isBoilerplateSentence(value: string): boolean {
  const s = value.trim();
  if (s.length < 14) return true;
  if (LEGAL_ONLY.test(s)) return true;
  if (/^as per the enclosed/i.test(s)) return true;
  if (/^(?:enclosed|annexure|attachment)\b/i.test(s)) return true;
  if (/^kindly\b|^you are requested\b|^take (?:the )?(?:same|above) on record/i.test(s)) return true;
  if (/ordinary course of business|for your (?:information|reference|records)/i.test(s)) return true;
  // A bare regulation citation carries no information a reader can use.
  if (/regulation\s*3[01]\b/i.test(s) && s.length < 140 && !/\d{2,}/.test(s)) return true;
  return false;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(
      /(?<!\b(?:Mr|Mrs|Ms|Dr|Ltd|Pvt|Co|No|Rs|Cr|Reg|Sec|St|Sr|Jr|Smt|Shri|etc|vs)\.)(?<=[.!?])\s+(?=[A-Z0-9"'“(])/,
    )
    .map((s) => s.trim())
    .filter(Boolean);
}

const MONEY_RE = /(?:INR\.?|Rs\.?|₹)\s*([\d,]+(?:\.\d+)?)\s*(crore|cr|lakh|lakhs|million|billion)?/gi;
const UNIT_RE = /\b([\d,]+(?:\.\d+)?)\s*(crore|cr|lakh|lakhs)\b/gi;
const SHARE_RE = /\b([\d,]+)\s+(?:equity\s+)?shares?\b/gi;
const OPTION_RE = /\b([\d,]+)\s+(?:employee\s+)?stock options?\b/gi;
const PERCENT_RE = /\b(\d+(?:\.\d+)?)\s?%/g;

/** Indian digit grouping, so "4031" reads as "4,031" and "172056" as "1,72,056". */
const COUNT_FORMAT = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

function formatCount(raw: string): string {
  const numeric = Number(raw.replace(/,/g, ""));
  return Number.isFinite(numeric) ? COUNT_FORMAT.format(numeric) : raw;
}

function collectFigures(text: string): string[] {
  const found: string[] = [];
  const push = (value: string) => {
    const v = value.trim();
    if (v && !found.some((f) => f.replace(/\s/g, "") === v.replace(/\s/g, ""))) found.push(v);
  };
  for (const m of text.matchAll(MONEY_RE)) {
    const unit = m[2] ? ` ${m[2].replace(/^crore$/i, "Cr").replace(/^cr$/i, "Cr").replace(/^lakhs?$/i, "L")}` : "";
    push(`₹${formatCount(m[1])}${unit}`);
  }
  if (!text.match(MONEY_RE)) {
    for (const m of text.matchAll(UNIT_RE)) push(`${formatCount(m[1])} ${m[2].toLowerCase()}`);
  }
  for (const m of text.matchAll(SHARE_RE)) {
    if (/^(?:19|20)\d{2}$/.test(m[1])) continue;
    push(`${formatCount(m[1])} shares`);
  }
  for (const m of text.matchAll(OPTION_RE)) push(`${formatCount(m[1])} stock options`);
  for (const m of text.matchAll(PERCENT_RE)) push(`${m[1]}%`);
  return found.slice(0, 4);
}

const CATEGORY_RULES: Array<{ category: AnnouncementCategory; re: RegExp }> = [
  {
    category: "Promoter / Pledge",
    re: /pledg|encumbran|substantial acquisition|\bsast\b|reg(?:ulation)?\.?\s*31\b|promoter/,
  },
  {
    category: "Order Win / Expansion",
    re: /letter of acceptance|\bloa\b|bagging|purchase order|order(?:s)?\s+(?:worth|valued|aggregating)|contract(?:s)?\s+(?:win|award|received)|awarded\s+(?:a\s+)?(?:contract|order|project|work)|capacity (?:expansion|addition|augmentation)|commission(?:ed|ing)\b|commercial production|new (?:plant|facility|manufacturing)|expansion|acquisition/,
  },
  {
    category: "Earnings & Results",
    re: /financial results?|\bresults?\b|earnings|transcript|investor presentation|quarter|revenue|\bprofit\b|\bpat\b|\bebitda\b/,
  },
  {
    category: "Investor Meet",
    re: /analyst|investor(?:s)?\s+meet|institutional investor|investor(s)?\s+conference|concall|conference call|plant visit/,
  },
  {
    category: "Governance / ESOP",
    re: /\besops?\b|\besps\b|stock option|allotment|grant\b|resign|auditor|board meeting|\bagm\b|\begm\b|postal ballot|scrutinizer|annual report|memorandum|articles of association|change in management|\bkmp\b|dividend|buy[-\s]?back|bonus|stock split|scheme of|amalgamation/,
  },
  {
    category: "Regulatory / Compliance",
    re: /compliance|regulation|\bsebi\b|trading window|\bpit\b|rating|penalty|fine|show[-\s]?cause|newspaper|share certificate|reconciliation|clarification|disclosure|\besg\b|corporate identification|registrar|address/,
  },
];

export function pickCategory(text: string): AnnouncementCategory {
  const hay = text.toLowerCase();
  // A trading-window closure is insider-trading compliance, not a promoter
  // shareholding event, even though BSE files it under "Insider Trading / SAST".
  if (/trading window/.test(hay)) return "Regulatory / Compliance";
  // "Management to meet the Promoter Group" is an investor interaction. The
  // promoter rule below would otherwise swallow it because the word appears.
  if (
    /\bmeet(?:ing|s)?\b|\bconcall\b/.test(hay) &&
    !/pledg|encumbran|substantial acquisition|\bsast\b|reg(?:ulation)?\.?\s*31/.test(hay) &&
    /investor|analyst|institutional|promoter|plant visit|concall|conference call/.test(hay)
  ) {
    return "Investor Meet";
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(hay)) return rule.category;
  }
  return "Other";
}

const NEGATIVE_RULES: RegExp[] = [
  /pledg|encumbran/,
  /penalt(?:y|ies)|\bfine[sd]?\b|show[-\s]?cause/,
  /resign(?:ation|ed|s)?/,
  /downgrad|negative outlook/,
  /\bdefault(?:ed|s)?\b/,
  /insolven|bankrupt|winding[-\s]?up|liquidation/,
  /litigation|lawsuit|arbitration|\bcourt\b|tribunal|\bnclt\b|\bnclat\b|adjudicat/,
  /fraud|forensic audit|misappropriat|siphon/,
  /debar|delist|trading (?:suspension|restriction)/,
  /sebi\s+(?:order|notice|direction|adjudicat)/,
  /non[-\s]?compliance|violation of/,
];

const POSITIVE_RULES: RegExp[] = [
  /letter of acceptance|letter of award|\bl-?1 bidder\b|bagging|purchase order|order(?:s)?\s+(?:worth|valued|aggregating)|awarded\s+(?:a\s+)?(?:contract|order|project|work)/,
  /capacity (?:expansion|addition|augmentation)|commission(?:ed|ing)\b|commercial production|new (?:plant|facility|manufacturing)/,
  /upgrad[^.]{0,60}(?:credit )?rating|credit rating[^.]{0,60}upgrad/,
  /buy[-\s]?back/,
  /dividend/,
  /debt (?:reduction|repayment)|repay(?:ment|ed) (?:of )?(?:debt|borrowings)|prepay|deleverag/,
];

export function pickSentiment(text: string): AnnouncementSentiment {
  const hay = text.toLowerCase();
  // Negative evidence wins: a filing that says "rating downgraded, buyback
  // announced" is still a negative disclosure first.
  for (const re of NEGATIVE_RULES) {
    if (re.test(hay)) return "negative";
  }
  for (const re of POSITIVE_RULES) {
    if (re.test(hay)) return "positive";
  }
  return "neutral";
}

function roleLabel(hay: string): string {
  if (/chief financial officer|\bcfo\b/.test(hay)) return "Chief financial officer";
  if (/company secretary/.test(hay)) return "Company secretary";
  if (/statutory auditor|auditor/.test(hay)) return "Statutory auditor";
  if (/chief executive|\bceo\b/.test(hay)) return "Chief executive";
  if (/chief operating officer|\bcoo\b/.test(hay)) return "Chief operating officer";
  if (/managing director|\bmd\b/.test(hay)) return "Managing director";
  return "Senior executive";
}

function moneyFigure(figures: string[]): string | null {
  return figures.find((f) => /^₹/.test(f) && /(Cr|L)$/.test(f)) ?? null;
}

function shareFigure(figures: string[]): string | null {
  return figures.find((f) => /shares$/.test(f)) ?? null;
}

function optionFigure(figures: string[]): string | null {
  return figures.find((f) => /stock options$/.test(f)) ?? null;
}

/**
 * Plain-English headline. Every branch is driven by words already in the
 * filing; where a number exists it is lifted, otherwise the text stays general
 * rather than inventing a quantity.
 */
export function buildHeadline(input: FilingText, category: AnnouncementCategory, sentiment: AnnouncementSentiment): string {
  const subject = cleanSubject(input.subject);
  const body = cleanFilingText([input.headline, input.more].filter(Boolean).join(" "));
  const hay = `${subject} ${body}`.toLowerCase();
  const figures = collectFigures(body);

  if (/pledg|encumbran/.test(hay)) return "Promoter pledge disclosed to the exchange";
  if (/resign(?:ation|ed|s)?/.test(hay)) return `${roleLabel(hay)} resigns`;
  if (/show[-\s]?cause/.test(hay)) return "Show-cause notice disclosed";
  if (/penalt(?:y|ies)|\bfine[sd]?\b/.test(hay)) return "Penalty disclosed to the exchange";
  if (/downgrad|negative outlook/.test(hay)) return "Credit rating downgraded";
  if (/upgrad[^.]{0,60}rating|rating[^.]{0,60}upgrad/.test(hay)) return "Credit rating upgraded";
  if (/\bdefault(?:ed|s)?\b/.test(hay)) return "Payment default disclosed";
  if (/insolven|winding[-\s]?up|bankrupt/.test(hay)) return "Insolvency filing disclosed";
  if (/litigation|lawsuit|arbitration|\bnclt\b|\bnclat\b/.test(hay)) return "Litigation update filed";
  if (/fraud|forensic audit/.test(hay)) return "Forensic audit disclosed";

  if (/letter of acceptance|\bloa\b|bagging|purchase order|awarded/.test(hay) || /order(?:s)?\s+(?:worth|valued)/.test(hay)) {
    const money = moneyFigure(figures);
    return money ? `New order worth ${money}` : "Order win disclosed to the exchange";
  }
  if (/capacity (?:expansion|addition|augmentation)|commission(?:ed|ing)\b|commercial production/.test(hay)) {
    return /commercial production/.test(hay) ? "Commercial production begins" : "Capacity expansion disclosed";
  }
  if (/buy[-\s]?back/.test(hay)) return "Buyback announced";
  if (/dividend/.test(hay)) return "Dividend declared";
  if (/debt (?:reduction|repayment)|prepay|deleverag/.test(hay)) return "Debt repayment disclosed";

  if (/trading window/.test(hay)) return "Trading window closed ahead of results";
  if (/trading plan/.test(hay)) return "Insider trading plan approved";
  if (/earnings call transcript|concall transcript|transcript of/.test(hay)) return "Earnings call transcript filed";
  if (/investor presentation/.test(hay)) return "Investor presentation filed";
  if (/analyst|investor(?:s)?\s+meet|institutional investor|plant visit/.test(hay)) return "Management to meet investors";
  if (/financial results?|\bresults\b/.test(hay)) return "Quarterly results filed";
  if (/\bagm\b/.test(hay) && /outcome|proceedings/.test(hay)) return "AGM outcome filed";
  if (/\begm\b/.test(hay) && /outcome|proceedings/.test(hay)) return "EGM outcome filed";
  if (/postal ballot/.test(hay) && /scrutinizer/.test(hay)) return "Scrutinizer report on e-voting filed";
  if (/scrutinizer/.test(hay)) return "Scrutinizer report filed";
  if (/postal ballot/.test(hay) && /outcome|result|passed|approved/.test(hay)) return "Postal ballot result declared";
  if (/postal ballot/.test(hay)) return "Postal ballot notice issued";
  if (/newspaper/.test(hay) && /\begm\b/.test(hay)) return "EGM notice published in newspapers";
  if (/newspaper/.test(hay) && /\bagm\b/.test(hay)) return "AGM notice published in newspapers";
  if (/\bagm\b/.test(hay)) return "AGM notice issued";
  if (/\begm\b/.test(hay)) return "EGM notice issued";
  if (/newspaper/.test(hay)) return "Notice published in newspapers";
  if (/scheme of|amalgamation/.test(hay)) return "Scheme of arrangement updated";

  // ESOP is checked after shareholder-meeting branches: an EGM notice that
  // happens to ratify an ESOP scheme is still an EGM notice.
  if (/\besops?\b|\besps\b|stock option/.test(hay)) {
    const shares = shareFigure(figures);
    const options = optionFigure(figures);
    if (/grant/.test(hay)) return options ? `${options} granted` : "Employee stock options granted";
    return shares ? `${shares} allotted under ESOP` : "Employee stock options allotted";
  }

  if (/substantial acquisition|\bsast\b|reg(?:ulation)?\.?\s*31\b|promoter/.test(hay)) {
    return "Promoter shareholding disclosed";
  }
  if (/acquisition/.test(hay)) return "Acquisition disclosed";
  if (/clarification/.test(hay)) return "Company clarifies a news report";
  if (/corporate identification number|\bcin\b/.test(hay)) return "CIN changed after listing";
  if (/registrar|transfer agent|\brta\b/.test(hay)) return "Registrar office address changed";
  if (/\besg\b/.test(hay) && /rating/.test(hay)) return "ESG rating communication filed";
  if (/credit rating|rating action/.test(hay)) return "Credit rating revised";
  if (/board meeting/.test(hay) && /outcome/.test(hay)) return "Board meeting outcome filed";
  if (/board meeting/.test(hay)) return "Board meeting scheduled";

  if (/change in management|appointed|promoted|designated/.test(hay)) {
    const hasRole =
      /chief financial officer|\bcfo\b|company secretary|chief executive|\bceo\b|chief operating officer|\bcoo\b|managing director|\bmd\b|director|president|general manager/.test(
        hay,
      );
    if (hasRole) {
      const role = roleLabel(hay);
      return /promoted|designated/.test(hay) ? `${role} promoted` : `${role} appointed`;
    }
  }

  const genericSubject =
    subject.length < 8 ||
    /^(?:general|others?|intimation|disclosure|announcement|update|press release(?:\s*\/\s*media release)?|media release|as per (?:the )?enclosed(?: file)?)$/i.test(
      subject,
    );
  if (!genericSubject) return sentenceCase(clip(subject, 88));

  // "A media release titled “X”" — the title is the headline, not the wrapper.
  const release = body.match(
    /(?:media|press)\s+release\s+(?:titled|captioned)\s*[:\-–]?\s*["“]?(.{10,140})/i,
  );
  if (release?.[1]) {
    const title = release[1].replace(/["”]+$/, "").replace(/\.{2,}$/, "").trim();
    if (title.length >= 12) return sentenceCase(clip(title, 88));
  }

  // Some issuers only write "As per the enclosed file". In that case the first
  // real sentence of the filing is a better headline than the subject code.
  const bodyLead = stripLegalLead(body);
  const firstSentence = splitSentences(bodyLead).find((s) => !isBoilerplateSentence(s));
  if (firstSentence && firstSentence.length >= 20) return sentenceCase(capitalise(clip(firstSentence, 88)));

  if (sentiment === "negative") return "Adverse disclosure filed";
  if (category === "Other") return "Exchange filing";
  return `${CATEGORY_PHRASE[category].replace(/^./, (c) => c.toUpperCase())} update filed`;
}

const CATEGORY_PHRASE: Record<AnnouncementCategory, string> = {
  "Promoter / Pledge": "promoter shareholding",
  "Regulatory / Compliance": "regulatory compliance",
  "Order Win / Expansion": "order wins or expansion",
  "Earnings & Results": "earnings",
  "Governance / ESOP": "governance or ESOPs",
  "Investor Meet": "investor meetings",
  Other: "a corporate matter",
};

function fallbackSummary(company: string, category: AnnouncementCategory): string {
  return `${company} filed a disclosure on ${CATEGORY_PHRASE[category]} with the exchange. The notice carries no inline detail, so the attached filing is the only source for specifics.`;
}

const SAST_RE = /substantial acquisition|reg(?:ulation)?\.?\s*31\s*\(1\)|\bsast\b/i;

/** Reg-31 filings name the disclosing entity in the "for ..." tail. */
function sastEntity(text: string): string | null {
  const match = text.match(/\bfor\s+[A-Z]/);
  if (!match || match.index === undefined) return null;
  let tail = text.slice(match.index).replace(/^for\s+/i, "");
  tail = tail.split(/\s+(?:on|as|who|which)\s+/i)[0];
  tail = tail
    .replace(/\s*\.{2,}.*$/, "")
    .replace(/[\s.,;:]+$/, "")
    .replace(/\s+(?:and|&)\s*$/i, "")
    .trim();
  if (tail.length < 3 || tail.length > 90) return null;
  if (!/[A-Za-z]{3,}/.test(tail)) return null;
  return tail;
}

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Summaries are read at a glance, so a hard character cut usually lands
 * mid-clause ("… unaudited consolidated financial…"). Prefer the last comma or
 * semicolon inside the budget; fall back to a word boundary only if there is no
 * usable clause break.
 */
function clipClause(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const boundary = Math.max(
    cut.lastIndexOf(", "),
    cut.lastIndexOf("; "),
    cut.lastIndexOf(" — "),
  );
  if (boundary >= max * 0.5) {
    return `${cut.slice(0, boundary).replace(/[,;:\-–—]$/, "")}…`;
  }
  return clip(text, max);
}

/** "We refer our letter of…" adds no fact and usually buries the real news. */
const BACK_REFERENCE_RE =
  /^(?:we|the company)?\s*refer\b|^(?:in|with)\s+(?:reference|continuation)\b|^further\s+to\b/i;

/** "X has informed the Exchange about Y" is a header, not a sentence. */
const FORMULAIC_RE = /\b(?:has|have|had)\s+(?:informed|intimated)\s+the\s+exchange\s+(?:about|regarding)\b/i;

/** Short "Intimation of…" lines point at the PDF without adding a fact. */
const POINTER_RE =
  /^(?:resubmission|intimation|submission|disclosure|communication)\s+(?:of|under|on|regarding)\b/i;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "have",
  "has",
  "been",
  "into",
  "over",
  "under",
  "about",
  "after",
  "before",
  "their",
  "there",
  "shall",
  "will",
  "were",
  "was",
  "are",
  "not",
  "its",
]);

function contentWords(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}

/** Does this sentence merely repeat the headline the card already shows? */
function restatesHeadline(sentence: string, headline: string): boolean {
  const words = contentWords(sentence);
  const headlineWords = new Set(contentWords(headline));
  if (words.length === 0 || headlineWords.size === 0) return false;
  const overlap = words.filter((word) => headlineWords.has(word)).length / words.length;
  return overlap >= 0.7;
}

/** Two-to-three line summary built from the filing body. Boilerplate is peeled
 * off sentence by sentence; the sentence carrying a rupee or share figure is
 * kept alongside the opening line so the summary stays quantified. If nothing
 * substantive survives we say so instead of paraphrasing an empty paragraph.
 */
export function buildSummary(
  input: FilingText,
  company: string,
  category: AnnouncementCategory,
  displayHeadline?: string,
): string {
  const body = cleanFilingText(input.more);
  const headline = cleanFilingText(input.headline);

  // A Reg-31 disclosure is a shareholding form; its body is pure legal citation.
  // If the text already names a transaction or a quantity, keep that instead.
  if (
    SAST_RE.test(`${headline} ${body}`) &&
    !/pledg|encumbran/i.test(`${headline} ${body}`) &&
    !/acquired|purchased|sold|transferred|lakh|crore|%/i.test(body)
  ) {
    const entity = sastEntity(body) ?? sastEntity(headline);
    if (entity) {
      return `${entity} filed a substantial-acquisition disclosure covering its holding in ${company}. The exchange text carries no transaction size; the attached Reg-31 form has the shareholding detail.`;
    }
    return `${company} reported a promoter or substantial-shareholder disclosure to the exchange. The attached filing carries the shareholding detail.`;
  }

  // A press-release wrapper ("A media release titled …") repeats the headline.
  if (
    /(?:media|press)\s+release\s+(?:titled|captioned)/i.test(`${headline} ${body}`) &&
    collectFigures(`${body} ${headline}`).length === 0
  ) {
    return `${company} filed a press release with the exchange. The attached release carries the full text; the headline above is its title.`;
  }

  // `MORE` is the full body when present; otherwise use the headline text.
  const source = body.length >= 60 ? body : headline;
  const sentences = splitSentences(stripLegalLead(source))
    .map((sentence) => stripLegalLead(sentence))
    .filter((sentence) => sentence.length > 0 && !isBoilerplateSentence(sentence))
    .filter((sentence) => {
      if (FORMULAIC_RE.test(sentence)) return false;
      if (POINTER_RE.test(sentence) && sentence.length < 70 && collectFigures(sentence).length === 0) {
        return false;
      }
      // A line that just repeats the headline adds no fact; the card already
      // shows the headline above it.
      if (restatesHeadline(sentence, displayHeadline ?? headline)) return false;
      // A back-reference is only worth keeping when it carries the numbers.
      return collectFigures(sentence).length > 0 || !BACK_REFERENCE_RE.test(sentence);
    });

  const kept: string[] = [];
  const push = (sentence: string) => {
    const trimmed = clipClause(sentence, 230);
    if (!trimmed || kept.some((k) => k.startsWith(trimmed.slice(0, 40)))) return;
    kept.push(/[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`);
  };

  if (sentences.length > 0) {
    push(sentences[0]);
    // Keep the first sentence that actually carries a number — that is where
    // order values, share counts and percentages live.
    for (const sentence of sentences.slice(1)) {
      if (kept.length >= 3) break;
      if (collectFigures(sentence).length > 0) push(sentence);
    }
    if (kept.length === 1 && sentences[1]) push(sentences[1]);
  }

  if (kept.length === 0) return fallbackSummary(company, category);
  let summary = capitalise(kept.join(" ").replace(/^(?:and|but|also)\s+/i, ""));
  // "The said Trading Plan…" is filing jargon; keep the reference without it.
  summary = summary.replace(/^(?:the|this)\s+(?:said|aforesaid|aforementioned)\s+/i, "The ");
  if (summary.length > 380) summary = clipClause(summary, 380);
  return summary;
}

export function classifyFiling(input: FilingText, company: string): ClassifiedAnnouncement {
  const subject = cleanFilingText(input.subject);
  const exchange = cleanFilingText(
    [input.exchangeCategory, input.exchangeSubcategory].filter(Boolean).join(" "),
  );
  const hay = `${subject} ${cleanFilingText(input.headline)} ${cleanFilingText(input.more)} ${exchange}`;
  const category = pickCategory(hay);
  const sentiment = pickSentiment(`${subject} ${cleanFilingText(input.headline)} ${cleanFilingText(input.more)}`);
  const headline = buildHeadline(input, category, sentiment);
  const summary = buildSummary(input, company, category, headline);
  const figures = collectFigures(`${cleanFilingText(input.headline)} ${cleanFilingText(input.more)}`);
  const score = (sentiment === "negative" ? 100 : sentiment === "positive" ? 70 : 20) + (input.critical ? 5 : 0);
  return { sentiment, category, headline, summary, score, figures };
}
