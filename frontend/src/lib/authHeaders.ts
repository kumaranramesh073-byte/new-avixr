import { supabase } from './supabase';

export interface StoredSupabaseSession {
    accessToken: string;
    user?: {
        id: string;
        email?: string;
        phone?: string;
        user_metadata?: Record<string, string>;
    };
}

function isTokenValid(accessToken: string, expiresAtSec?: number): boolean {
    if (!accessToken) return false;
    if (typeof expiresAtSec === 'number' && expiresAtSec * 1000 <= Date.now() + 5000) {
        return false;
    }
    try {
        const parts = accessToken.split('.');
        if (parts.length === 3) {
            const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
            if (typeof payload?.exp === 'number' && payload.exp * 1000 <= Date.now() + 5000) {
                return false;
            }
        }
    } catch { /* ignore decode error */ }
    return true;
}

export function readStoredSession(): StoredSupabaseSession | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                const raw = localStorage.getItem(key);
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                const token = parsed?.access_token;
                if (typeof token === 'string' && isTokenValid(token, parsed?.expires_at)) {
                    return {
                        accessToken: token,
                        user: parsed?.user?.id ? parsed.user : undefined,
                    };
                }
            }
        }
    } catch { /* ignore storage errors */ }
    return null;
}

export function clearStoredSession(): void {
    try {
        if (typeof localStorage === 'undefined') return;
        const toRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                toRemove.push(key);
            }
        }
        for (const k of toRemove) localStorage.removeItem(k);
    } catch { /* ignore */ }
}

function readStoredAccessToken(): string | undefined {
    return readStoredSession()?.accessToken;
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let token: string | undefined;
    try {
        const res = await Promise.race([
            supabase.auth.getSession(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        token = res?.data?.session?.access_token;
    } catch { /* fallback to storage */ }

    if (!token) {
        token = readStoredAccessToken();
    }
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
}
