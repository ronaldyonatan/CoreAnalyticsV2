-- Control database only. No access to tenant databases from the web role.
BEGIN;
CREATE TABLE IF NOT EXISTS ca_saas.platform_metrics (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    sampled_at timestamptz NOT NULL DEFAULT now(),
    sample jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS ca_saas.plan_history (
    org_id uuid NOT NULL REFERENCES ca_saas.organization(id) ON DELETE CASCADE,
    revision integer NOT NULL CHECK (revision > 0),
    plan text NOT NULL CHECK (plan IN ('Trial','Team','Enterprise')),
    seats integer NOT NULL CHECK (seats BETWEEN 1 AND 1000000),
    gib integer NOT NULL CHECK (gib BETWEEN 1 AND 1000000),
    changed_by uuid NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id,revision)
);
REVOKE ALL ON ca_saas.platform_metrics, ca_saas.plan_history FROM PUBLIC,coreanalytics_pipeline_worker,coreanalytics_app;
GRANT SELECT ON ca_saas.plan_history TO coreanalytics_app;
GRANT INSERT (org_id,revision,plan,seats,gib,changed_by) ON ca_saas.plan_history TO coreanalytics_app;

CREATE OR REPLACE VIEW ca_saas.platform_overview AS
SELECT o.id, o.name, o.slug, o.created_at, i.state, i.deployment, i.attempts,
       coalesce(m.members,0) AS members, coalesce(m.sessions,0) AS sessions,
       p.plan,p.seats,p.gib,coalesce(p.revision,0) AS revision,
       CASE WHEN i.state='ready' AND s.sample->'usage'->(i.slot::text)->>'tenant'=o.id::text
            THEN (s.sample->'usage'->(i.slot::text))-'tenant' END AS usage
FROM ca_saas.organization o
LEFT JOIN ca_saas.studio_instance i ON i.tenant=o.id
LEFT JOIN ca_saas.platform_metrics s ON s.singleton
LEFT JOIN (
    SELECT m.org_id, count(DISTINCT m.account_id) members,count(s.digest) sessions
    FROM ca_saas.membership m LEFT JOIN ca_saas.login_session s
    ON s.org_id=m.org_id AND s.account_id=m.account_id AND s.expires_at>now()
    WHERE m.enabled GROUP BY m.org_id
) m ON m.org_id=o.id
LEFT JOIN LATERAL (
  SELECT * FROM ca_saas.plan_history WHERE org_id=o.id ORDER BY revision DESC LIMIT 1
) p ON true;
CREATE OR REPLACE VIEW ca_saas.platform_resources AS
SELECT sampled_at, sample->'resources' AS resources FROM ca_saas.platform_metrics;
REVOKE ALL ON ca_saas.platform_overview,ca_saas.platform_resources FROM PUBLIC,coreanalytics_pipeline_worker;
GRANT SELECT ON ca_saas.platform_overview,ca_saas.platform_resources TO coreanalytics_app;
COMMIT;
