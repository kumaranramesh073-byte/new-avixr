/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Phase 10C & 10D: Billing Address & GST Invoice Service
   - Validates billing address (name, address, city, state, postalCode, GSTIN)
   - Immutable billing_snapshot on GST invoices (address edits never alter
     historical invoices)
   - 18% GST calculation (9% CGST + 9% SGST intra-state, 18% IGST inter-state)
   - Strict organization isolation
   ═══════════════════════════════════════════════════════════════════════════ */

import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';

export interface BillingAddress {
    id: string;
    organizationId: string;
    userId: string;
    billingName: string;
    companyName?: string;
    billingEmail?: string;
    phone?: string;
    addressLine1: string;
    addressLine2?: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
    gstin?: string;
    isDefault: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface GstInvoice {
    id: string;
    invoiceNumber: string;
    organizationId: string;
    userId: string;
    transactionId: string;
    planCode: string;
    currency: string;
    subtotalPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalPaise: number;
    billingSnapshot: BillingAddress;
    status: 'issued' | 'void';
    issuedAt: string;
    createdAt: string;
}

export class BillingServiceError extends Error {
    public readonly statusCode: number;
    public readonly code: string;

    constructor(statusCode: number, code: string, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const SUPPLIER_STATE = 'karnataka';

export function validateBillingAddressInput(input: Partial<BillingAddress>): void {
    if (!input.billingName?.trim()) {
        throw new BillingServiceError(400, 'INVALID_ADDRESS', 'Billing name is required.');
    }
    if (!input.addressLine1?.trim()) {
        throw new BillingServiceError(400, 'INVALID_ADDRESS', 'Address line 1 is required.');
    }
    if (!input.city?.trim() || !input.state?.trim() || !input.postalCode?.trim()) {
        throw new BillingServiceError(400, 'INVALID_ADDRESS', 'City, state, and postal code are required.');
    }
    if (input.gstin && input.gstin.trim().length > 0 && !GSTIN_REGEX.test(input.gstin.trim().toUpperCase())) {
        throw new BillingServiceError(400, 'INVALID_GSTIN', 'Invalid 15-character GSTIN format.');
    }
}

export function computeGstBreakdown(totalPaise: number, customerState: string): {
    subtotalPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalPaise: number;
} {
    // 18% GST inclusive in totalPaise
    const subtotalPaise = Math.round(totalPaise / 1.18);
    const gstPaise = totalPaise - subtotalPaise;
    const isIntraState = customerState.trim().toLowerCase() === SUPPLIER_STATE;
    if (isIntraState) {
        const cgstPaise = Math.floor(gstPaise / 2);
        const sgstPaise = gstPaise - cgstPaise;
        return { subtotalPaise, cgstPaise, sgstPaise, igstPaise: 0, totalPaise };
    }
    return { subtotalPaise, cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise, totalPaise };
}

export interface BillingStore {
    upsertAddress(address: BillingAddress): Promise<BillingAddress>;
    listAddresses(organizationId: string): Promise<BillingAddress[]>;
    getAddress(id: string, organizationId: string): Promise<BillingAddress | null>;
    createInvoice(invoice: GstInvoice): Promise<GstInvoice>;
    getInvoiceByTransaction(transactionId: string, organizationId: string): Promise<GstInvoice | null>;
    getInvoice(id: string, organizationId: string): Promise<GstInvoice | null>;
    listInvoices(organizationId: string): Promise<GstInvoice[]>;
}

export class InMemoryBillingStore implements BillingStore {
    private readonly addresses = new Map<string, BillingAddress>();
    private readonly invoices = new Map<string, GstInvoice>();

    async upsertAddress(address: BillingAddress): Promise<BillingAddress> {
        this.addresses.set(address.id, { ...address });
        return { ...address };
    }

    async listAddresses(organizationId: string): Promise<BillingAddress[]> {
        return Array.from(this.addresses.values())
            .filter((a) => a.organizationId === organizationId)
            .map((a) => ({ ...a }));
    }

    async getAddress(id: string, organizationId: string): Promise<BillingAddress | null> {
        const a = this.addresses.get(id);
        return a && a.organizationId === organizationId ? { ...a } : null;
    }

    async createInvoice(invoice: GstInvoice): Promise<GstInvoice> {
        const copy = JSON.parse(JSON.stringify(invoice)) as GstInvoice;
        this.invoices.set(copy.id, copy);
        return JSON.parse(JSON.stringify(copy)) as GstInvoice;
    }

    async getInvoiceByTransaction(transactionId: string, organizationId: string): Promise<GstInvoice | null> {
        for (const inv of this.invoices.values()) {
            if (inv.transactionId === transactionId && inv.organizationId === organizationId) {
                return JSON.parse(JSON.stringify(inv)) as GstInvoice;
            }
        }
        return null;
    }

    async getInvoice(id: string, organizationId: string): Promise<GstInvoice | null> {
        const inv = this.invoices.get(id);
        return inv && inv.organizationId === organizationId ? (JSON.parse(JSON.stringify(inv)) as GstInvoice) : null;
    }

    async listInvoices(organizationId: string): Promise<GstInvoice[]> {
        return Array.from(this.invoices.values())
            .filter((i) => i.organizationId === organizationId)
            .map((i) => JSON.parse(JSON.stringify(i)) as GstInvoice);
    }
}

export class SupabaseBillingStore implements BillingStore {
    private mapAddress(row: any): BillingAddress {
        return {
            id: row.id,
            organizationId: row.organization_id,
            userId: row.user_id,
            billingName: row.billing_name,
            companyName: row.company_name ?? undefined,
            billingEmail: row.billing_email ?? undefined,
            phone: row.phone ?? undefined,
            addressLine1: row.address_line_1,
            addressLine2: row.address_line_2 ?? undefined,
            city: row.city,
            state: row.state,
            postalCode: row.postal_code,
            country: row.country ?? 'IN',
            gstin: row.gstin ?? undefined,
            isDefault: Boolean(row.is_default),
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }

    private mapInvoice(row: any): GstInvoice {
        return {
            id: row.id,
            invoiceNumber: row.invoice_number,
            organizationId: row.organization_id,
            userId: row.user_id,
            transactionId: row.transaction_id,
            planCode: row.plan_code,
            currency: row.currency,
            subtotalPaise: Number(row.subtotal_paise),
            cgstPaise: Number(row.cgst_paise),
            sgstPaise: Number(row.sgst_paise),
            igstPaise: Number(row.igst_paise),
            totalPaise: Number(row.total_paise),
            billingSnapshot: row.billing_snapshot,
            status: row.status,
            issuedAt: row.issued_at,
            createdAt: row.created_at,
        };
    }

    async upsertAddress(address: BillingAddress): Promise<BillingAddress> {
        if (!supabaseAdmin) throw new BillingServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { data, error } = await supabaseAdmin
            .from('billing_addresses')
            .upsert({
                id: address.id,
                organization_id: address.organizationId,
                user_id: address.userId,
                billing_name: address.billingName,
                company_name: address.companyName ?? null,
                billing_email: address.billingEmail ?? null,
                phone: address.phone ?? null,
                address_line_1: address.addressLine1,
                address_line_2: address.addressLine2 ?? null,
                city: address.city,
                state: address.state,
                postal_code: address.postalCode,
                country: address.country,
                gstin: address.gstin ?? null,
                is_default: address.isDefault,
                created_at: address.createdAt,
                updated_at: address.updatedAt,
            })
            .select('*')
            .single();
        if (error || !data) throw new BillingServiceError(500, 'DB_ERROR', error?.message ?? 'Failed to save billing address.');
        return this.mapAddress(data);
    }

    async listAddresses(organizationId: string): Promise<BillingAddress[]> {
        if (!supabaseAdmin) return [];
        const { data } = await supabaseAdmin
            .from('billing_addresses')
            .select('*')
            .eq('organization_id', organizationId)
            .order('updated_at', { ascending: false });
        return (data ?? []).map((r: any) => this.mapAddress(r));
    }

    async getAddress(id: string, organizationId: string): Promise<BillingAddress | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('billing_addresses')
            .select('*')
            .eq('id', id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        return data ? this.mapAddress(data) : null;
    }

    async createInvoice(invoice: GstInvoice): Promise<GstInvoice> {
        if (!supabaseAdmin) throw new BillingServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { data, error } = await supabaseAdmin
            .from('gst_invoices')
            .insert({
                id: invoice.id,
                invoice_number: invoice.invoiceNumber,
                organization_id: invoice.organizationId,
                user_id: invoice.userId,
                transaction_id: invoice.transactionId,
                plan_code: invoice.planCode,
                currency: invoice.currency,
                subtotal_paise: invoice.subtotalPaise,
                cgst_paise: invoice.cgstPaise,
                sgst_paise: invoice.sgstPaise,
                igst_paise: invoice.igstPaise,
                total_paise: invoice.totalPaise,
                billing_snapshot: invoice.billingSnapshot,
                status: invoice.status,
                issued_at: invoice.issuedAt,
                created_at: invoice.createdAt,
            })
            .select('*')
            .single();
        if (error || !data) throw new BillingServiceError(500, 'DB_ERROR', error?.message ?? 'Failed to create GST invoice.');
        return this.mapInvoice(data);
    }

    async getInvoiceByTransaction(transactionId: string, organizationId: string): Promise<GstInvoice | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('gst_invoices')
            .select('*')
            .eq('transaction_id', transactionId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        return data ? this.mapInvoice(data) : null;
    }

    async getInvoice(id: string, organizationId: string): Promise<GstInvoice | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('gst_invoices')
            .select('*')
            .eq('id', id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        return data ? this.mapInvoice(data) : null;
    }

    async listInvoices(organizationId: string): Promise<GstInvoice[]> {
        if (!supabaseAdmin) return [];
        const { data } = await supabaseAdmin
            .from('gst_invoices')
            .select('*')
            .eq('organization_id', organizationId)
            .order('issued_at', { ascending: false });
        return (data ?? []).map((r: any) => this.mapInvoice(r));
    }
}

export class BillingService {
    private readonly store: BillingStore;

    constructor(store: BillingStore = new SupabaseBillingStore()) {
        this.store = store;
    }

    async saveBillingAddress(
        organizationId: string,
        userId: string,
        input: Partial<BillingAddress> & { id?: string }
    ): Promise<BillingAddress> {
        validateBillingAddressInput(input);
        const now = new Date().toISOString();
        let existing: BillingAddress | null = null;
        if (input.id) {
            existing = await this.store.getAddress(input.id, organizationId);
            if (!existing) throw new BillingServiceError(404, 'ADDRESS_NOT_FOUND', 'Billing address not found.');
        }

        const record: BillingAddress = {
            id: existing?.id ?? randomUUID(),
            organizationId,
            userId,
            billingName: input.billingName!.trim(),
            companyName: input.companyName?.trim() || undefined,
            billingEmail: input.billingEmail?.trim() || undefined,
            phone: input.phone?.trim() || undefined,
            addressLine1: input.addressLine1!.trim(),
            addressLine2: input.addressLine2?.trim() || undefined,
            city: input.city!.trim(),
            state: input.state!.trim(),
            postalCode: input.postalCode!.trim(),
            country: input.country?.trim() || 'IN',
            gstin: input.gstin?.trim() ? input.gstin.trim().toUpperCase() : undefined,
            isDefault: input.isDefault ?? true,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        return this.store.upsertAddress(record);
    }

    async listBillingAddresses(organizationId: string): Promise<BillingAddress[]> {
        return this.store.listAddresses(organizationId);
    }

    async generateGstInvoice(
        organizationId: string,
        userId: string,
        input: { transactionId: string; planCode: string; totalPaise: number; currency?: string; addressId?: string }
    ): Promise<GstInvoice> {
        const existing = await this.store.getInvoiceByTransaction(input.transactionId, organizationId);
        if (existing) return existing;

        const address = input.addressId
            ? await this.store.getAddress(input.addressId, organizationId)
            : (await this.store.listAddresses(organizationId))[0] ?? null;

        if (!address) {
            throw new BillingServiceError(400, 'BILLING_ADDRESS_REQUIRED', 'A billing address is required before generating a GST invoice.');
        }

        const breakdown = computeGstBreakdown(input.totalPaise, address.state);
        const now = new Date();
        const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const invoiceNumber = `INV-${ym}-${randomUUID().slice(0, 6).toUpperCase()}`;

        const invoice: GstInvoice = {
            id: randomUUID(),
            invoiceNumber,
            organizationId,
            userId,
            transactionId: input.transactionId,
            planCode: input.planCode,
            currency: input.currency ?? 'INR',
            ...breakdown,
            billingSnapshot: JSON.parse(JSON.stringify(address)) as BillingAddress,
            status: 'issued',
            issuedAt: now.toISOString(),
            createdAt: now.toISOString(),
        };

        return this.store.createInvoice(invoice);
    }

    async listInvoices(organizationId: string): Promise<GstInvoice[]> {
        return this.store.listInvoices(organizationId);
    }

    async getInvoice(id: string, organizationId: string): Promise<GstInvoice> {
        const inv = await this.store.getInvoice(id, organizationId);
        if (!inv) throw new BillingServiceError(404, 'INVOICE_NOT_FOUND', 'GST invoice not found.');
        return inv;
    }
}
