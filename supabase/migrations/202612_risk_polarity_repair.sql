-- Repair legacy demand-factor polarity in stored risk graphs.
--
-- The extractor's documented convention is: polarity is the sign of the
-- business impact when the factor moves in its *adverse* direction. For demand
-- factors the adverse direction is a fall in demand, so a company whose
-- revenue grows with India capex, digital/AI demand or credit growth is
-- "negative" under that shock. Early extraction runs stored some of those
-- growth beneficiaries as "positive", which made the capex/credit shock cards
-- show gains where the same filings describe revenue tied to those factors.
--
-- The prompt now states the convention explicitly. This migration repairs the
-- rows written before that fix. Crude/bullion are deliberately untouched:
-- "positive" there legitimately means a producer benefits from a price spike.

update company_risk_graph g
set edges_json = (
  select jsonb_agg(
    case
      when e->>'polarity' = 'positive'
        and e->>'factor_id' in (
          'india_capex_power_ai_infra',
          'telecom_digital_ai',
          'govt_epc_water_infra',
          'global_exports_tariffs',
          'it_services_west_demand',
          'financial_services_credit_growth',
          'rbi_unsecured_credit_rates'
        )
      then jsonb_set(e, '{polarity}', '"negative"')
      else e
    end
    order by ord
  )
  from jsonb_array_elements(g.edges_json) with ordinality as t(e, ord)
)
where jsonb_array_length(g.edges_json) > 0
  and exists (
    select 1
    from jsonb_array_elements(g.edges_json) as e
    where e->>'polarity' = 'positive'
      and e->>'factor_id' in (
        'india_capex_power_ai_infra',
        'telecom_digital_ai',
        'govt_epc_water_infra',
        'global_exports_tariffs',
        'it_services_west_demand',
        'financial_services_credit_growth',
        'rbi_unsecured_credit_rates'
      )
  );
