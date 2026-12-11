/**
 * Fixed 20-factor macro taxonomy.
 *
 * The extractor may only emit one of these ids; a free-text theme is rejected.
 * Keeping the vocabulary closed is what makes the contagion engine
 * deterministic and comparable across companies.
 */

export const MACRO_FACTORS = [
  "precious_metals_bullion",
  "broad_nifty_beta",
  "india_capex_power_ai_infra",
  "global_exports_tariffs",
  "rbi_unsecured_credit_rates",
  "crude_oil_petrochem",
  "ev_mobility_battery",
  "govt_epc_water_infra",
  "telecom_digital_ai",
  "domestic_consumer_rural",
  "real_estate_housing_cycle",
  "agri_rural_income_monsoon",
  "healthcare_pharma_regulation",
  "financial_services_credit_growth",
  "auto_ancillary_components",
  "metals_steel_commodity_cycle",
  "cement_building_materials",
  "aviation_travel_demand",
  "it_services_west_demand",
  "fmcg_input_costs",
] as const;

export type MacroFactorId = (typeof MACRO_FACTORS)[number];

export const MACRO_FACTOR_LABELS: Record<MacroFactorId, string> = {
  precious_metals_bullion: "Precious metals & bullion",
  broad_nifty_beta: "Broad Nifty beta",
  india_capex_power_ai_infra: "India power, grid & AI data-centre capex",
  global_exports_tariffs: "Global exports & US/EU tariffs",
  rbi_unsecured_credit_rates: "RBI unsecured credit & rates",
  crude_oil_petrochem: "Crude oil & petrochemicals",
  ev_mobility_battery: "EV mobility & battery",
  govt_epc_water_infra: "Government EPC, water & infra",
  telecom_digital_ai: "Telecom, digital & AI",
  domestic_consumer_rural: "Domestic consumer & rural demand",
  real_estate_housing_cycle: "Real estate & housing cycle",
  agri_rural_income_monsoon: "Agri income & monsoon",
  healthcare_pharma_regulation: "Healthcare & pharma regulation",
  financial_services_credit_growth: "Financial services credit growth",
  auto_ancillary_components: "Auto & ancillary components",
  metals_steel_commodity_cycle: "Metals & steel commodity cycle",
  cement_building_materials: "Cement & building materials",
  aviation_travel_demand: "Aviation & travel demand",
  it_services_west_demand: "IT services & Western demand",
  fmcg_input_costs: "FMCG input costs",
};

export const MACRO_FACTOR_SET: ReadonlySet<string> = new Set(MACRO_FACTORS);

export function isMacroFactor(value: unknown): value is MacroFactorId {
  return typeof value === "string" && MACRO_FACTOR_SET.has(value);
}

export function factorLabel(id: string): string {
  return MACRO_FACTOR_LABELS[id as MacroFactorId] ?? id;
}

/**
 * Deterministic mapping for exchange-traded commodity/index funds. ETFs never
 * go to the LLM: there is no concall, and their exposure is mechanical.
 */
export interface EtfRule {
  match: RegExp;
  factor: MacroFactorId;
  label: string;
}

export const ETF_RULES: EtfRule[] = [
  { match: /GOLD|GOLDIETF|GOLDBEES/i, factor: "precious_metals_bullion", label: "Gold ETF" },
  { match: /SILVER|SILVERIETF|SILVERBEES/i, factor: "precious_metals_bullion", label: "Silver ETF" },
  { match: /NIFTY|NIFTYBEES|BANKBEES|JUNIORBEES/i, factor: "broad_nifty_beta", label: "Index ETF" },
  { match: /LIQUID|OVERNIGHT/i, factor: "rbi_unsecured_credit_rates", label: "Liquid ETF" },
];

export function etfRuleFor(symbol: string, companyName?: string | null): EtfRule | null {
  const hay = `${symbol} ${companyName ?? ""}`;
  return ETF_RULES.find((r) => r.match.test(hay)) ?? null;
}
