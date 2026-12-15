-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 019: Billing Addresses, GST Invoices & Web Push Alerts
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.billing_addresses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    billing_name TEXT NOT NULL,
    company_name TEXT,
    billing_email TEXT,
    phone TEXT,
    address_line_1 TEXT NOT NULL,
    address_line_2 TEXT,
    city TEXT NOT NULL,
    state TEXT NOT NULL,
    postal_code TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT 'IN',
    gstin TEXT,
    is_default BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_addresses_org ON public.billing_addresses (organization_id, updated_at DESC);

ALTER TABLE public.billing_addresses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_addresses_tenant_isolation ON public.billing_addresses;
CREATE POLICY billing_addresses_tenant_isolation ON public.billing_addresses
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));

CREATE TABLE IF NOT EXISTS public.gst_invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_number TEXT NOT NULL UNIQUE,
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    transaction_id TEXT NOT NULL UNIQUE,
    plan_code TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'INR',
    subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
    cgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
    sgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
    igst_paise INTEGER NOT NULL DEFAULT 0 CHECK (igst_paise >= 0),
    total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
    billing_snapshot JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'void')),
    issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gst_invoices_org ON public.gst_invoices (organization_id, issued_at DESC);

ALTER TABLE public.gst_invoices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS gst_invoices_tenant_isolation ON public.gst_invoices;
CREATE POLICY gst_invoices_tenant_isolation ON public.gst_invoices
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth_key TEXT NOT NULL,
    target_role TEXT NOT NULL DEFAULT 'user',
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_org ON public.push_subscriptions (organization_id, active);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS push_subscriptions_tenant_isolation ON public.push_subscriptions;
CREATE POLICY push_subscriptions_tenant_isolation ON public.push_subscriptions
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));
