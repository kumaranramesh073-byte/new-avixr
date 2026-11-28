-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON / AVIXR — Migration 007: Fix ambiguous column in reserve_free_simulation_slot
--
-- Fixes PostgreSQL 42702 ("column reference 'in_flight_count' is ambiguous")
-- caused by `RETURNS TABLE (... in_flight_count integer ...)` conflicting with
-- `free_simulation_usage.in_flight_count` inside PL/pgSQL.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION public.reserve_free_simulation_slot(
    p_user_id uuid,
    p_organization_id uuid,
    p_request_key text,
    p_source_endpoint text,
    p_max_free integer DEFAULT 3
)
RETURNS TABLE(
    allowed boolean,
    completed_count integer,
    in_flight_count integer,
    already_reserved boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
    v_completed integer := 0;
    v_in_flight integer := 0;
    v_existing_status text;
BEGIN
    INSERT INTO public.free_simulation_usage (user_id, organization_id, completed_count, in_flight_count)
    VALUES (p_user_id, p_organization_id, 0, 0)
    ON CONFLICT (user_id) DO NOTHING;

    SELECT u.completed_count, u.in_flight_count
    INTO v_completed, v_in_flight
    FROM public.free_simulation_usage u
    WHERE u.user_id = p_user_id
    FOR UPDATE;

    SELECT l.status
    INTO v_existing_status
    FROM public.free_simulation_ledger l
    WHERE l.user_id = p_user_id AND l.request_key = p_request_key;

    IF v_existing_status IS NOT NULL THEN
        RETURN QUERY SELECT true, v_completed, v_in_flight, true;
        RETURN;
    END IF;

    IF (v_completed + v_in_flight) >= p_max_free THEN
        RETURN QUERY SELECT false, v_completed, v_in_flight, false;
        RETURN;
    END IF;

    INSERT INTO public.free_simulation_ledger (
        user_id, organization_id, request_key, source_endpoint, status
    ) VALUES (
        p_user_id, p_organization_id, p_request_key, p_source_endpoint, 'reserved'
    );

    UPDATE public.free_simulation_usage u
    SET in_flight_count = u.in_flight_count + 1,
        updated_at = now()
    WHERE u.user_id = p_user_id;

    RETURN QUERY SELECT true, v_completed, v_in_flight + 1, false;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_free_simulation_slot(uuid, uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_free_simulation_slot(uuid, uuid, text, text, integer) FROM anon;
REVOKE ALL ON FUNCTION public.reserve_free_simulation_slot(uuid, uuid, text, text, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_free_simulation_slot(uuid, uuid, text, text, integer) TO service_role;

COMMIT;
