-- Compute the next scheduled instant in WIB; strictly after the supplied time.
-- This helper never mutates schedules or starts jobs.
CREATE OR REPLACE FUNCTION ca_studio.c1_native_schedule_next_fire(p_definition jsonb,p_after timestamptz)
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $next$
DECLARE
    v_frequency text;v_local timestamp;v_day date;v_time time;v_candidate timestamp;
    v_interval integer;v_repeat integer;v_mask integer;v_monthday integer;v_month date;v_last date;
    i integer;n integer;
BEGIN
    IF p_after IS NULL OR jsonb_typeof(p_definition) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
    v_frequency:=p_definition->>'frequency';v_local:=p_after AT TIME ZONE 'Asia/Jakarta';
    IF v_frequency='INTERVAL' THEN
        v_interval:=(p_definition->>'interval_minutes')::integer;
        IF v_interval IS NULL OR v_interval NOT BETWEEN 5 AND 10080 THEN RETURN NULL; END IF;
        RETURN p_after+make_interval(mins=>v_interval);
    END IF;
    IF v_frequency IS NULL OR v_frequency NOT IN ('DAILY','WEEKLY','MONTHLY') OR coalesce(p_definition->>'time_of_day','') !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' THEN RETURN NULL; END IF;
    v_time:=(p_definition->>'time_of_day')::time;
    IF v_frequency='DAILY' THEN
        IF p_definition->>'repeat_minutes' IS NOT NULL THEN
            v_repeat:=(p_definition->>'repeat_minutes')::integer;
            IF v_repeat NOT BETWEEN 5 AND 1440 THEN RETURN NULL; END IF;
        END IF;
        FOR i IN 0..1 LOOP
            v_day:=v_local::date+i;v_candidate:=v_day+v_time;
            IF v_repeat IS NULL THEN
                IF v_candidate>v_local THEN RETURN v_candidate AT TIME ZONE 'Asia/Jakarta'; END IF;
            ELSE
                FOR n IN 0..287 LOOP
                    IF v_candidate::date<>v_day THEN EXIT; END IF;
                    IF v_candidate>v_local THEN RETURN v_candidate AT TIME ZONE 'Asia/Jakarta'; END IF;
                    v_candidate:=v_candidate+make_interval(mins=>v_repeat);
                END LOOP;
            END IF;
        END LOOP;
    ELSIF v_frequency='WEEKLY' THEN
        v_mask:=(p_definition->>'week_days_mask')::integer;
        IF v_mask IS NULL OR v_mask NOT BETWEEN 1 AND 127 THEN RETURN NULL; END IF;
        FOR i IN 0..7 LOOP
            v_day:=v_local::date+i;v_candidate:=v_day+v_time;
            IF (v_mask & (1 << (extract(isodow FROM v_day)::integer-1)))<>0 AND v_candidate>v_local THEN
                RETURN v_candidate AT TIME ZONE 'Asia/Jakarta';
            END IF;
        END LOOP;
    ELSE
        v_monthday:=(p_definition->>'month_day')::integer;
        IF v_monthday IS NULL OR v_monthday NOT BETWEEN 1 AND 31 THEN RETURN NULL; END IF;
        FOR i IN 0..12 LOOP
            v_month:=(date_trunc('month',v_local)+make_interval(months=>i))::date;
            v_last:=(v_month+interval '1 month - 1 day')::date;
            v_day:=least(v_month+(v_monthday-1),v_last);v_candidate:=v_day+v_time;
            IF v_candidate>v_local THEN RETURN v_candidate AT TIME ZONE 'Asia/Jakarta'; END IF;
        END LOOP;
    END IF;
    RETURN NULL;
EXCEPTION WHEN data_exception THEN RETURN NULL;
END
$next$;
REVOKE ALL ON FUNCTION ca_studio.c1_native_schedule_next_fire(jsonb,timestamptz) FROM PUBLIC,coreanalytics_app;
