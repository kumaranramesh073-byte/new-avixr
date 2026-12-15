-- Additive migration to persist all 7-section Business DNA onboarding fields
ALTER TABLE public.business_dna_profiles
    ADD COLUMN IF NOT EXISTS annual_revenue text,
    ADD COLUMN IF NOT EXISTS risk_tolerance text,
    ADD COLUMN IF NOT EXISTS target_region text,
    ADD COLUMN IF NOT EXISTS customer_type text,
    ADD COLUMN IF NOT EXISTS monthly_revenue text,
    ADD COLUMN IF NOT EXISTS monthly_burn text,
    ADD COLUMN IF NOT EXISTS growth_rate text,
    ADD COLUMN IF NOT EXISTS ai_focus text;
