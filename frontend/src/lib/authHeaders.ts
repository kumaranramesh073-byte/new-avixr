import { supabase } from './supabase';

function readStoredAccessToken(): string | undefined {
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                const raw = localStorage.getItem(key);
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                if (typeof parsed?.access_token === 'string' && parsed.access_token) {
                    return parsed.access_token;
                }
            }
        }
    } catch { /* ignore storage errors */ }
    return undefined;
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
