/**
 * Layman vocabulary for the deterministic Ask engine.
 *
 * Everything here is a pure lookup table: no model, no network. The same
 * question always expands to the same canonical terms.
 */

export const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, fifty: 50, hundred: 100,
};

const HINGLISH: Record<string, string> = {
  kitna: "how much",
  kitne: "how many",
  kitni: "how much",
  mera: "my",
  meri: "my",
  mere: "my",
  mujhe: "me",
  meraa: "my",
  hai: "is",
  hain: "are",
  tha: "was",
  thi: "was",
  munafa: "profit",
  munafaa: "profit",
  nuksan: "loss",
  nuksaan: "loss",
  hissa: "holding",
  hisse: "holdings",
  paisa: "money",
  paise: "money",
  laga: "invested",
  lagaya: "invested",
  lagayi: "invested",
  kamai: "gain",
  kamaya: "gain",
  batao: "tell",
  bata: "tell",
  dikhao: "show",
  dikha: "show",
  kaun: "which",
  kaunsa: "which",
  kya: "what",
  kahan: "where",
  kab: "when",
  ka: "of",
  ke: "of",
  ki: "of",
  mein: "in",
  se: "from",
  aur: "and",
  abhi: "current",
  kul: "total",
  mota: "total",
  vasooli: "zeta",
  chalu: "active",
  risk: "risk",
  jokhim: "risk",
  badh: "gain",
  ghat: "loss",
  kharida: "bought",
  becha: "sold",
  bechna: "sell",
  kharidna: "buy",
  rakho: "hold",
  rakhna: "hold",
};

/** Normalises layman spelling, symbols and Hinglish into canonical English. */
export function normalizeQuestion(raw: string): string {
  let q = raw
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  q = q
    .replace(/\bp\s*&\s*l\b/g, "pnl")
    .replace(/\bp&l\b/g, "pnl")
    .replace(/\bv\/s\b/g, "vs")
    .replace(/\bvs\.?\b/g, "vs")
    .replace(/\bn\.?a\.?\b/g, "not available")
    .replace(/\bpe\s*ratio\b/g, "p/e ratio")
    .replace(/\bp\/e\b/g, "p/e")
    .replace(/\bdebt[-/ ]to[-/ ]equity\b/g, "debt to equity")
    .replace(/\bd\/e\b/g, "debt to equity")
    .replace(/\bqty\b/g, "quantity")
    .replace(/\bltp\b/g, "current price")
    .replace(/\bhhi\b/g, "hhi");
  q = q
    .split(/\s+/)
    .map((word) => {
      const bare = word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
      if (!bare) return word;
      const mapped = HINGLISH[bare];
      if (!mapped) return word;
      return word.replace(bare, mapped);
    })
    .join(" ");
  return q;
}

export const MATCH_STOPWORDS = new Set(
  (
    "vs versus compare comparing comparison diff difference between or and which what how is are was were " +
    "the a an of in on for to my our we you your i me stock stocks share shares holding holdings portfolio " +
    "company companies limited ltd about tell show list top biggest largest smallest better best worse worst " +
    "bigger larger smaller more less higher lower should buy sell hold invest invested investment value worth " +
    "price return returns performance sector industry have has own owns do does did can could would please " +
    "give explain mean meaning with from by as at this that these those it its their them there current " +
    "total overall all each any some many much number count percentage percent ratio debt equity market cap " +
    "capital gain gains loss losses profit profits pnl tax taxes stcg ltcg theme themes exposure weight " +
    "allocation allocation trend trends latest recent last quarter quarterly sales opm roe roce promoter " +
    "promoters pledge pledged selling buying dividend yield volume shares units average avg qty quantity " +
    "high low highest lowest best worst good bad risk risks risky safe safest big small largest smallest " +
    "increase decrease change changed if then when will would can could should may might just only also " +
    "than too very really basically actually like want need know see get got make made"
  ).split(/\s+/),
);

export const SECTOR_SYNONYMS: Record<string, string[]> = {
  "SOFTWARE SERVICES": ["software", "software services", "information technology", "it services", "tech", "technology", "it sector", "it exposure", "it stocks", "it holdings"],
  "FINANCIAL SERVICES": ["financial services", "financials", "finance", "banking", "banks", "bank", "nbfc", "lending"],
  "AUTOMOBILE": ["automobile", "auto sector", "auto", "cars", "passenger vehicles", "vehicles"],
  "AUTO ANCILLARY": ["auto ancillary", "auto parts", "ancillary", "auto components"],
  "FMCG": ["fmcg", "consumer staples", "fast moving consumer goods"],
  "PHARMACEUTICALS": ["pharma", "pharmaceutical", "pharmaceuticals", "healthcare", "drugs", "medicine"],
  "PHARMA": ["pharma", "pharmaceutical", "healthcare", "drugs"],
  "ENERGY": ["energy", "oil and gas", "petroleum", "oil gas", "refining"],
  "METALS": ["metals", "metal", "steel", "aluminium", "aluminum", "mining"],
  "CEMENT": ["cement"],
  "TELECOM": ["telecom", "telecommunications", "telecom services"],
  "RETAIL": ["retail", "retailing"],
  "ENGINEERING & CAPITAL GOODS": ["engineering", "capital goods", "industrials", "engineering and capital goods", "capital goods and engineering"],
  "BUILDING MATERIALS": ["building materials", "building material", "construction materials"],
  "CHEMICALS": ["chemicals", "chemical", "specialty chemicals"],
  "POWER": ["power", "utilities", "electricity"],
  "REALTY": ["realty", "real estate", "property"],
  "INFRASTRUCTURE": ["infrastructure", "infra"],
  "CONSUMER DURABLES": ["consumer durables", "durables", "consumer durables"],
  "HOTELS": ["hotels", "hospitality", "hotel"],
  "AVIATION": ["aviation", "airlines", "airline"],
  "TEXTILES": ["textiles", "textile"],
  "SUGAR": ["sugar"],
  "PAPER": ["paper"],
  "MEDIA": ["media", "entertainment"],
  "ETF": ["etf", "etfs", "exchange traded", "exchange traded funds"],
};

/** Sector groups whose common layman word covers more than one broker tag. */
export const SECTOR_GROUPS: Array<{ id: string; re: RegExp; sectors: string[] }> = [
  {
    id: "auto",
    re: /\bauto\b|\bautomobile\b|\bautomotive\b/,
    sectors: ["AUTOMOBILE", "AUTO ANCILLARY"],
  },
];

export const SECTOR_ALIAS_KEYS = Object.keys(SECTOR_SYNONYMS);

export const FILING_TOPIC_CATEGORIES: Array<{ re: RegExp; category: string; keywords: string[] }> = [
  { re: /\b(margin|margins|opm|ebitda|profitability|cost|costs|input cost|raw material|inflation)\b/, category: "Margins & costs", keywords: ["margin", "margins", "opm", "ebitda", "cost", "costs", "input", "raw material"] },
  { re: /\b(demand|growth|revenue|sales|order|orders|order book|volume|volumes|customer|export)\b/, category: "Demand & growth", keywords: ["demand", "growth", "revenue", "sales", "order", "orders", "volume", "volumes", "customer", "export"] },
  { re: /\b(capex|capacity|expansion|plant|commission|execution|delay|delayed|ramp|supply chain)\b/, category: "Execution & delays", keywords: ["capex", "capacity", "expansion", "plant", "commission", "execution", "delay", "ramp", "supply"] },
  { re: /\b(competition|competitor|competitive|pricing|price war|market share|discount)\b/, category: "Competition & pricing", keywords: ["competition", "competitor", "pricing", "price", "market share", "discount"] },
  { re: /\b(regulation|regulatory|approval|approvals|licen[cs]e|compliance|sebi|rbi|tariff|duty|litigation|legal|tax)\b/, category: "Regulation & approvals", keywords: ["regulation", "regulatory", "approval", "approvals", "license", "compliance", "tariff", "duty", "litigation", "tax"] },
  { re: /\b(capex|capital allocation|buyback|dividend|acquisition|debt|borrowing|working capital|cash flow|fundraise|qip)\b/, category: "Capital allocation", keywords: ["capex", "capital", "buyback", "dividend", "acquisition", "debt", "borrowing", "working capital", "cash", "fundraise", "qip"] },
  { re: /\b(receivable|receivables|inventory|payable|provision|impairment|write off|net debt|cash balance|pledge|promoter)\b/, category: "Balance sheet", keywords: ["receivable", "receivables", "inventory", "payable", "provision", "impairment", "write", "net debt", "cash", "pledge", "promoter"] },
  { re: /\b(hiring|headcount|attrition|employee|employees|talent|leadership|ceo|cfo|management change|resignation|appoint)\b/, category: "People & leadership", keywords: ["hiring", "headcount", "attrition", "employee", "employees", "talent", "leadership", "ceo", "cfo", "resignation", "appoint"] },
  { re: /\b(guidance|guided|outlook|target|targets|forecast|plan|plans)\b/, category: "Guidance", keywords: ["guidance", "guided", "outlook", "target", "targets", "forecast", "plan", "plans"] },
];

export const STOP_TOPIC_WORDS = new Set(
  (
    "what did does do has have management company say said mention mentioned discuss discussed comment commented " +
    "about on in the a an of to for any all across portfolio stocks holdings holding latest quarter quarterly " +
    "filing filings transcript call earnings concall presentation report reports share shares"
  ).split(/\s+/),
);

export function parseCount(q: string, fallback: number): number {
  const m = q.match(
    /\b(?:top|first|largest|biggest|best|worst|bottom|smallest|lowest|last|show|list|give|get)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty)\b/,
  );
  if (!m) {
    const n = q.match(/\b(?:top|first|largest|biggest|best|worst|bottom|smallest|lowest)\s+(\d{1,2})\b/);
    if (n) return Math.max(1, Math.min(50, Number(n[1])));
    return fallback;
  }
  const raw = m[1];
  const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
  return Math.max(1, Math.min(50, n ?? fallback));
}

export function parsePercentage(q: string): number | null {
  const m = q.match(/(\d+(?:\.\d+)?)\s*(?:%|percent|per cent)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : null;
}

export function parseThresholdPct(q: string): number | null {
  const m = q.match(/\b(?:more than|above|over|greater than|at least|>=|>|down|below|less than|under)\s*(\d+(?:\.\d+)?)\s*(?:%|percent\b|per\s+cent\b)/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= 100) return n;
  }
  return null;
}
