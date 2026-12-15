import { create } from 'zustand';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { getAuthHeaders, readStoredSession, clearStoredSession } from '../lib/authHeaders';
import { getPaymentEntitlementApi, type OrganizationEntitlement } from '../api/client';

export type UserRole = 'admin' | 'superadmin' | 'user';

export interface AuthUser {
    email: string;
    displayName: string;
    phone?: string;
    uid: string;
    role: UserRole;
    organizationId?: string;
    company?: string;
}

export interface BusinessDNA {
    companyName: string;
    companyWebsite: string;
    companyDescription: string;
    industry: string;
    teamSize: string;
    goals: string[];
    annualRevenue?: string;
    riskTolerance?: string;
    targetRegion?: string;
    customerType?: string;
    monthlyRevenue?: string;
    monthlyBurn?: string;
    growthRate?: string;
    aiFocus?: string;
}

interface AuthState {
    user: AuthUser | null;
    isLoading: boolean;
    onboardingComplete: boolean;
    businessDNA: BusinessDNA | null;
    entitlement: OrganizationEntitlement | null;
    initialize: () => void;
    login: (email: string, password: string) => Promise<void>;
    signup: (email: string, password: string, name?: string, company?: string) => Promise<void>;
    signInWithGoogle: () => Promise<void>;
    logout: () => Promise<void>;
    completeOnboarding: (dna: BusinessDNA) => Promise<void>;
    resetOnboarding: () => Promise<void>;
    refreshEntitlement: () => Promise<OrganizationEntitlement | null>;
}

const API_BASE =
    import.meta.env.VITE_API_BASE ||
    (import.meta.env.PROD ? 'https://new-avixr.onrender.com/api' : 'http://localhost:3100/api');

function userFromSupabase(
    sbUser: { id: string; email?: string; phone?: string; user_metadata?: Record<string, string> },
    serverRole?: UserRole,
    organizationId?: string
): AuthUser {
    const email = sbUser.email ?? '';
    const meta = sbUser.user_metadata ?? {};
    const phone = (sbUser.phone || meta.phone || '').trim() || undefined;
    return {
        uid: sbUser.id,
        email,
        displayName: meta.full_name || meta.name || email.split('@')[0],
        phone,
        // NEVER derive admin role from email text — only from verified backend/DB user_profiles.role
        role: serverRole ?? 'user',
        organizationId,
        company: meta.company,
    };
}

async function fetchBackendProfile(): Promise<{
    role: UserRole;
    organizationId?: string;
    dna: BusinessDNA | null;
    onboardingComplete: boolean;
} | null> {
    try {
        const res = await fetch(`${API_BASE}/auth/me`, { headers: await getAuthHeaders() });
        if (!res.ok) return null;
        const data = await res.json();
        return {
            role: data.role === 'superadmin' || data.role === 'admin' ? data.role : 'user',
            organizationId: data.organizationId,
            dna: data.dna ?? null,
            onboardingComplete: !!data.onboardingComplete,
        };
    } catch {
        return null;
    }
}

export const useAuthStore = create<AuthState>((set) => ({
    user: null,
    isLoading: true,
    onboardingComplete: false,
    businessDNA: null,
    entitlement: null,

    refreshEntitlement: async () => {
        try {
            const res = await getPaymentEntitlementApi();
            set({ entitlement: res.entitlement ?? null });
            return res.entitlement ?? null;
        } catch {
            return null;
        }
    },

    initialize: () => {
        if (!isSupabaseConfigured) {
            set({ user: null, businessDNA: null, onboardingComplete: false, entitlement: null, isLoading: false });
            return;
        }
        Promise.race([
            supabase.auth.getSession(),
            new Promise<{ data: { session: null } }>((resolve) =>
                setTimeout(() => resolve({ data: { session: null } }), 2500)
            ),
        ]).then(async ({ data }) => {
            const stored = !data.session ? readStoredSession() : null;
            const sbUser = data.session?.user ?? stored?.user;
            const token = data.session?.access_token ?? stored?.accessToken;
            if (!sbUser || !token) {
                set({ user: null, businessDNA: null, onboardingComplete: false, entitlement: null, isLoading: false });
                return;
            }

            let profile: Awaited<ReturnType<typeof fetchBackendProfile>> = null;
            try {
                const res = await fetch(`${API_BASE}/auth/me`, {
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                    signal: AbortSignal.timeout(8000),
                });
                if (res.ok) {
                    const p = await res.json();
                    profile = {
                        role: p.role === 'superadmin' || p.role === 'admin' ? p.role : 'user',
                        organizationId: p.organizationId,
                        dna: p.dna ?? null,
                        onboardingComplete: !!p.onboardingComplete,
                    };
                }
            } catch { /* non-fatal */ }

            const ent = await getPaymentEntitlementApi().then(r => r.entitlement).catch(() => null);
            const dna = profile?.dna ?? null;
            const complete = !!profile?.onboardingComplete;

            set({
                user: userFromSupabase(sbUser, profile?.role, profile?.organizationId),
                businessDNA: dna,
                onboardingComplete: complete,
                entitlement: ent,
                isLoading: false,
            });
        }).catch(() => {
            set({ user: null, businessDNA: null, onboardingComplete: false, entitlement: null, isLoading: false });
        });

        supabase.auth.onAuthStateChange((_event, session) => {
            const sbUser = session?.user;
            if (!sbUser) {
                set({ user: null, businessDNA: null, onboardingComplete: false, entitlement: null });
                return;
            }
            const token = session?.access_token;
            setTimeout(async () => {
                let profile: Awaited<ReturnType<typeof fetchBackendProfile>> = null;
                if (token) {
                    try {
                        const res = await fetch(`${API_BASE}/auth/me`, {
                            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                            signal: AbortSignal.timeout(8000),
                        });
                        if (res.ok) {
                            const p = await res.json();
                            profile = {
                                role: p.role === 'superadmin' || p.role === 'admin' ? p.role : 'user',
                                organizationId: p.organizationId,
                                dna: p.dna ?? null,
                                onboardingComplete: !!p.onboardingComplete,
                            };
                        }
                    } catch { /* non-fatal */ }
                }
                set(state => ({
                    user: userFromSupabase(sbUser, profile?.role ?? state.user?.role, profile?.organizationId ?? state.user?.organizationId),
                    businessDNA: profile ? profile.dna : state.businessDNA,
                    onboardingComplete: profile ? profile.onboardingComplete : state.onboardingComplete,
                }));
            }, 0);
        });
    },

    login: async (email, password) => {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw new Error(error.message);
        if (!data.user) throw new Error('No user returned');
        const token = data.session?.access_token;
        let profile: Awaited<ReturnType<typeof fetchBackendProfile>> = null;
        if (token) {
            try {
                const res = await fetch(`${API_BASE}/auth/me`, {
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                    signal: AbortSignal.timeout(8000),
                });
                if (res.ok) {
                    const p = await res.json();
                    profile = {
                        role: p.role === 'superadmin' || p.role === 'admin' ? p.role : 'user',
                        organizationId: p.organizationId,
                        dna: p.dna ?? null,
                        onboardingComplete: !!p.onboardingComplete,
                    };
                }
            } catch { /* non-fatal */ }
        }
        set({
            user: userFromSupabase(data.user, profile?.role, profile?.organizationId),
            businessDNA: profile?.dna ?? null,
            onboardingComplete: !!profile?.onboardingComplete,
        });
    },

    signup: async (email, password, name, company) => {
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                data: {
                    full_name: name ?? '',
                    company: company ?? '',
                },
            },
        });
        if (error) throw new Error(error.message);
        if (data.user && !data.session) {
            throw new Error('Account created! Please check your email to confirm your account, then sign in.');
        }
        if (data.user && data.session) {
            const profile = await fetchBackendProfile();
            set({
                user: userFromSupabase(data.user, profile?.role, profile?.organizationId),
                businessDNA: profile?.dna ?? null,
                onboardingComplete: !!profile?.onboardingComplete,
            });
        }
    },

    signInWithGoogle: async () => {
        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: `${window.location.origin}/auth`
            }
        });
        if (error) throw new Error(error.message);
    },

    logout: async () => {
        clearStoredSession();
        await Promise.race([
            supabase.auth.signOut(),
            new Promise((resolve) => setTimeout(resolve, 1500)),
        ]).catch(() => {});
        set({ user: null, businessDNA: null, onboardingComplete: false, entitlement: null });
    },

    completeOnboarding: async (dna) => {
        const res = await fetch(`${API_BASE}/dna`, {
            method: 'PUT',
            headers: await getAuthHeaders(),
            body: JSON.stringify(dna),
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
            throw new Error(err.error || 'Failed to save Business DNA');
        }
        const saved = await res.json();
        const persistedDna: BusinessDNA = saved.dna ?? dna;
        set({ onboardingComplete: true, businessDNA: persistedDna });
    },

    resetOnboarding: async () => {
        const res = await fetch(`${API_BASE}/dna`, {
            method: 'DELETE',
            headers: await getAuthHeaders(),
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
            throw new Error(err.error || 'Failed to reset Business DNA');
        }
        set({ onboardingComplete: false, businessDNA: null });
    },
}));
