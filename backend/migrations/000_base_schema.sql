-- Authoritative public schema DDL (schema-only, zero data) recovered from pg_catalog
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. TABLES
CREATE TABLE IF NOT EXISTS public.agent_knowledge (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  content text NOT NULL,
  source text NOT NULL,
  category text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  organization_id uuid,
  is_test boolean DEFAULT false NOT NULL
);

CREATE TABLE IF NOT EXISTS public.agent_logs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  agent_type text NOT NULL,
  action text NOT NULL,
  status text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  organization_id uuid,
  user_id uuid,
  session_id uuid,
  metadata jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS public.agent_outputs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  session_id uuid,
  agent_name text NOT NULL,
  module_name text,
  query text NOT NULL,
  output_data jsonb DEFAULT '{}'::jsonb NOT NULL,
  kpis jsonb,
  confidence_score numeric(5,2),
  execution_time_ms integer DEFAULT 0,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.alerts_notifications (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid,
  severity text NOT NULL,
  title text NOT NULL,
  message text NOT NULL,
  source_module text NOT NULL,
  probability numeric(5,2),
  timeline text,
  impact text,
  status text DEFAULT 'unread'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.background_news_jobs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  job_type text DEFAULT 'news_fetch'::text NOT NULL,
  status text NOT NULL,
  articles_fetched integer DEFAULT 0,
  articles_inserted integer DEFAULT 0,
  error_message text,
  started_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  completed_at timestamp with time zone
);

CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  plan text DEFAULT 'Free'::text NOT NULL,
  status text DEFAULT 'active'::text NOT NULL,
  current_period_start timestamp with time zone DEFAULT now() NOT NULL,
  current_period_end timestamp with time zone,
  cancel_at_period_end boolean DEFAULT false NOT NULL,
  max_seats integer DEFAULT 5 NOT NULL,
  monthly_token_quota bigint DEFAULT 10000000,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.business_dna_profiles (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  company_name text NOT NULL,
  company_website text,
  company_description text,
  industry text NOT NULL,
  team_size text,
  goals jsonb DEFAULT '[]'::jsonb NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.company_info (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  company_name text NOT NULL,
  website_url text,
  description text,
  industry text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.competitor_forecasts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id text NOT NULL,
  competitor_entity text NOT NULL,
  predicted_action text NOT NULL,
  probability_estimate double precision,
  historical_base_rate double precision,
  forecast_horizon text NOT NULL,
  version integer DEFAULT 1 NOT NULL,
  insufficient_evidence boolean DEFAULT false NOT NULL,
  observed_facts text[] DEFAULT ARRAY[]::text[] NOT NULL,
  assumptions text[] DEFAULT ARRAY[]::text[] NOT NULL,
  supporting_evidence jsonb DEFAULT '[]'::jsonb NOT NULL,
  alternative_explanations text[] DEFAULT ARRAY[]::text[] NOT NULL,
  invalidation_conditions text[] DEFAULT ARRAY[]::text[] NOT NULL,
  uncertainty_notes text NOT NULL,
  actual_outcome boolean,
  outcome_notes text,
  outcome_recorded_at timestamp with time zone,
  brier_score double precision,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.competitor_intelligence (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid,
  competitor_name text NOT NULL,
  industry text NOT NULL,
  threat_level text,
  market_velocity numeric(5,2),
  signals jsonb DEFAULT '[]'::jsonb NOT NULL,
  source_data jsonb DEFAULT '{}'::jsonb NOT NULL,
  last_detected_at timestamp with time zone DEFAULT now() NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.data_consent_audit_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid,
  user_id uuid NOT NULL,
  category text NOT NULL,
  action text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.data_consent_preferences (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  category text NOT NULL,
  granted boolean DEFAULT false NOT NULL,
  granted_at timestamp with time zone,
  revoked_at timestamp with time zone,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.data_source_configs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  name text NOT NULL,
  source_type text NOT NULL,
  status text DEFAULT 'configured'::text NOT NULL,
  host text,
  port integer,
  database_name text,
  schema_name text,
  warehouse text,
  username text,
  encrypted_credentials jsonb DEFAULT '{}'::jsonb,
  sync_interval_mins integer DEFAULT 60,
  last_sync_at timestamp with time zone,
  record_count bigint DEFAULT 0,
  error_message text,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.document_chunks (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  document_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  chunk_index integer NOT NULL,
  chunk_text text NOT NULL,
  chunk_sha256 text NOT NULL,
  token_estimate integer DEFAULT 0 NOT NULL,
  embedding vector(1536) NOT NULL,
  embedding_model text NOT NULL,
  embedding_dimensions integer NOT NULL,
  document_version text NOT NULL,
  page_number integer,
  section_reference text,
  source_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.document_ingestion_audit_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  document_id uuid,
  organization_id uuid NOT NULL,
  actor_user_id text NOT NULL,
  event_type text NOT NULL,
  outcome text NOT NULL,
  error_code text,
  details jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.enterprise_connector_audit_log (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  connector_id uuid,
  organization_id uuid NOT NULL,
  actor_user_id text NOT NULL,
  connector_type text,
  event_type text NOT NULL,
  outcome text NOT NULL,
  error_code text,
  details jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.enterprise_connectors (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  owner_user_id text NOT NULL,
  connector_type text NOT NULL,
  name text NOT NULL,
  host text,
  port integer,
  database_name text,
  schema_name text,
  warehouse text,
  credential_ref_id text NOT NULL,
  encrypted_credentials jsonb NOT NULL,
  status text DEFAULT 'configured'::text NOT NULL,
  read_only boolean DEFAULT true NOT NULL,
  timeout_ms integer DEFAULT 10000 NOT NULL,
  max_rows integer DEFAULT 200 NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.free_simulation_ledger (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  organization_id uuid,
  request_key text NOT NULL,
  source_endpoint text NOT NULL,
  status text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.free_simulation_usage (
  user_id uuid NOT NULL,
  organization_id uuid,
  completed_count integer DEFAULT 0 NOT NULL,
  in_flight_count integer DEFAULT 0 NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.ingested_documents (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  owner_user_id text NOT NULL,
  original_filename text NOT NULL,
  safe_storage_name text NOT NULL,
  storage_bucket text DEFAULT 'customer-uploads'::text NOT NULL,
  storage_path text NOT NULL,
  mime_type text NOT NULL,
  document_type text NOT NULL,
  file_size_bytes bigint NOT NULL,
  content_sha256 text NOT NULL,
  processing_status text DEFAULT 'pending'::text NOT NULL,
  processing_error text,
  section_count integer DEFAULT 0 NOT NULL,
  character_count integer DEFAULT 0 NOT NULL,
  provenance jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  embedding_status text DEFAULT 'pending'::text NOT NULL,
  embedding_error text,
  embedding_model text,
  embedding_dimensions integer,
  chunk_count integer DEFAULT 0 NOT NULL,
  document_version text,
  embedded_at timestamp with time zone
);

CREATE TABLE IF NOT EXISTS public.intelligence_feeds (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  feed_type text DEFAULT 'deep_research'::text NOT NULL,
  query text NOT NULL,
  depth text,
  mode text,
  status text DEFAULT 'running'::text NOT NULL,
  content jsonb,
  citations jsonb DEFAULT '[]'::jsonb NOT NULL,
  confidence_score numeric(5,2),
  coverage_score numeric(5,2),
  error_message text,
  expires_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.legal_consent_history (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  consent_record_id uuid NOT NULL,
  user_id uuid NOT NULL,
  consent_type text NOT NULL,
  action text NOT NULL,
  policy_version text NOT NULL,
  ip_address text,
  user_agent text,
  "timestamp" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.legal_consent_records (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  organization_id uuid,
  consent_type text NOT NULL,
  status text NOT NULL,
  policy_version text DEFAULT '1.0'::text NOT NULL,
  consent_source text DEFAULT 'web_app'::text NOT NULL,
  ip_address text,
  user_agent text,
  granted_at timestamp with time zone,
  withdrawn_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.llm_requests (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  user_id text NOT NULL,
  user_email text NOT NULL,
  company text,
  plan text DEFAULT 'Free'::text,
  module text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  prompt_tokens integer DEFAULT 0 NOT NULL,
  completion_tokens integer DEFAULT 0 NOT NULL,
  cost_usd numeric(10,6) DEFAULT 0.0 NOT NULL,
  latency_ms integer DEFAULT 0 NOT NULL,
  status text DEFAULT 'success'::text NOT NULL,
  organization_id uuid
);

CREATE TABLE IF NOT EXISTS public.market_event_simulations (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id text NOT NULL,
  event_id uuid NOT NULL,
  extracted_params jsonb DEFAULT '{}'::jsonb NOT NULL,
  simulation_result jsonb DEFAULT '{}'::jsonb NOT NULL,
  decision_score jsonb DEFAULT '{}'::jsonb NOT NULL,
  verification_report jsonb DEFAULT '{}'::jsonb NOT NULL,
  assumptions text[] DEFAULT ARRAY[]::text[] NOT NULL,
  evidence_references text[] DEFAULT ARRAY[]::text[] NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.market_events (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid,
  canonical_title text NOT NULL,
  summary text NOT NULL,
  category text DEFAULT 'market_news'::text NOT NULL,
  entities text[] DEFAULT ARRAY[]::text[] NOT NULL,
  event_date timestamp with time zone NOT NULL,
  ingested_at timestamp with time zone DEFAULT now() NOT NULL,
  source_count integer DEFAULT 1 NOT NULL,
  evidence_confidence double precision DEFAULT 0.5 NOT NULL,
  source_citations jsonb DEFAULT '[]'::jsonb NOT NULL,
  cluster_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  provenance jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.market_ingestion_jobs (
  source_name text NOT NULL,
  enabled boolean DEFAULT true NOT NULL,
  interval_minutes integer DEFAULT 60 NOT NULL,
  retention_days integer DEFAULT 90 NOT NULL,
  status text DEFAULT 'idle'::text NOT NULL,
  last_run_at timestamp with time zone,
  last_success_at timestamp with time zone,
  last_error text,
  cursor_state jsonb DEFAULT '{}'::jsonb NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.market_ingestion_runs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  source_name text NOT NULL,
  status text NOT NULL,
  started_at timestamp with time zone DEFAULT now() NOT NULL,
  completed_at timestamp with time zone,
  articles_fetched integer DEFAULT 0 NOT NULL,
  articles_deduplicated integer DEFAULT 0 NOT NULL,
  events_created integer DEFAULT 0 NOT NULL,
  error_message text,
  metadata jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS public.market_news_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  provider_name text NOT NULL,
  provider_item_id text,
  url text NOT NULL,
  normalized_url text NOT NULL,
  url_hash text NOT NULL,
  content_sha256 text NOT NULL,
  title text NOT NULL,
  summary text,
  source_domain text,
  category text DEFAULT 'market_news'::text NOT NULL,
  entities text[] DEFAULT ARRAY[]::text[] NOT NULL,
  published_at timestamp with time zone,
  ingested_at timestamp with time zone DEFAULT now() NOT NULL,
  canonical_event_id uuid,
  duplicate_of_id uuid,
  corroborating_sources jsonb DEFAULT '[]'::jsonb NOT NULL,
  verification_status text DEFAULT 'unverified'::text NOT NULL,
  provenance jsonb DEFAULT '{}'::jsonb NOT NULL,
  retention_expires_at timestamp with time zone
);

CREATE TABLE IF NOT EXISTS public.market_weak_signals (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  signal_type text NOT NULL,
  source text NOT NULL,
  entity text NOT NULL,
  title text NOT NULL,
  signal_timestamp timestamp with time zone,
  detected_at timestamp with time zone DEFAULT now() NOT NULL,
  evidence text NOT NULL,
  source_url text,
  relevance_score integer DEFAULT 0 NOT NULL,
  signal_strength integer DEFAULT 0 NOT NULL,
  explanation text NOT NULL,
  limitations text[] DEFAULT ARRAY[]::text[] NOT NULL,
  signal_hash text NOT NULL,
  provenance jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS public.news_articles (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  title text NOT NULL,
  summary text,
  content text,
  url text NOT NULL,
  url_hash text NOT NULL,
  source text NOT NULL,
  category text DEFAULT 'business'::text NOT NULL,
  topics jsonb DEFAULT '[]'::jsonb NOT NULL,
  published_at timestamp with time zone NOT NULL,
  retrieved_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb,
  verification_status text DEFAULT 'unverified'::text NOT NULL,
  source_domain text,
  is_verified boolean DEFAULT false NOT NULL,
  is_duplicate boolean DEFAULT false NOT NULL,
  validation_notes text
);

CREATE TABLE IF NOT EXISTS public.notification_delivery_records (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  notification_id uuid NOT NULL,
  status text NOT NULL,
  provider_response jsonb DEFAULT '{}'::jsonb,
  "timestamp" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  sms_enabled boolean DEFAULT false NOT NULL,
  whatsapp_enabled boolean DEFAULT false NOT NULL,
  marketing_enabled boolean DEFAULT false NOT NULL,
  phone_number text,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid,
  channel text NOT NULL,
  recipient text NOT NULL,
  template_id text,
  content text NOT NULL,
  status text NOT NULL,
  provider text DEFAULT 'twilio'::text NOT NULL,
  provider_message_id text,
  error_message text,
  retry_count integer DEFAULT 0,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.oauth_integrations (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  provider text NOT NULL,
  status text DEFAULT 'disconnected'::text NOT NULL,
  scopes text[] DEFAULT '{}'::text[] NOT NULL,
  account_email text,
  encrypted_tokens jsonb DEFAULT '{}'::jsonb NOT NULL,
  selected_resources jsonb DEFAULT '[]'::jsonb NOT NULL,
  token_expires_at timestamp with time zone,
  revoked_at timestamp with time zone,
  last_error text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.organization_memberships (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text DEFAULT 'member'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.organizations (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  slug text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.payment_transactions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  provider text NOT NULL,
  order_id text NOT NULL,
  payment_id text,
  amount numeric(12,2) NOT NULL,
  currency text DEFAULT 'INR'::text NOT NULL,
  status text NOT NULL,
  tier text DEFAULT 'pro'::text NOT NULL,
  idempotency_key text,
  receipt_email text,
  metadata jsonb DEFAULT '{}'::jsonb,
  error_message text,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  plan_code text,
  billing_cycle text,
  fulfilled_at timestamp with time zone,
  subscription_id uuid
);

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed boolean DEFAULT false NOT NULL,
  processed_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.privacy_deletion_logs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  status text NOT NULL,
  summary jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid NOT NULL,
  user_role text DEFAULT 'user'::text NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public.query_history (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  session_id uuid,
  query text NOT NULL,
  intent text,
  agents_used jsonb DEFAULT '[]'::jsonb NOT NULL,
  composite_score numeric(5,2),
  decision_rank text,
  feedback_score integer,
  notes text,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sessions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  query text NOT NULL,
  agent_mode text DEFAULT 'All Agents'::text NOT NULL,
  status text DEFAULT 'planning'::text NOT NULL,
  progress integer DEFAULT 0 NOT NULL,
  current_step integer DEFAULT '-1'::integer NOT NULL,
  plan jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.simulation_steps (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  session_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  step_order integer DEFAULT 0 NOT NULL,
  title text NOT NULL,
  description text,
  type text DEFAULT 'text'::text NOT NULL,
  data_source text,
  agent_name text,
  status text DEFAULT 'pending'::text NOT NULL,
  content jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.simulations (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  session_id uuid,
  simulation_type text DEFAULT 'morning_briefing'::text NOT NULL,
  title text NOT NULL,
  user_params jsonb DEFAULT '{}'::jsonb NOT NULL,
  market_score numeric(5,2),
  competitor_threat numeric(5,2),
  volatility_index numeric(5,2),
  system_stability numeric(5,2),
  composite_score numeric(5,2),
  decision_rank text,
  summary text,
  results jsonb DEFAULT '{}'::jsonb NOT NULL,
  mermaid_graph_code text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  is_simulated boolean DEFAULT true NOT NULL,
  data_classification text DEFAULT 'AI_SIMULATION'::text NOT NULL
);

CREATE TABLE IF NOT EXISTS public.uploaded_files (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  file_name text NOT NULL,
  file_size_bytes bigint NOT NULL,
  mime_type text NOT NULL,
  storage_path text NOT NULL,
  parsed_status text DEFAULT 'pending'::text NOT NULL,
  metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id uuid NOT NULL,
  email text NOT NULL,
  full_name text,
  role text DEFAULT 'user'::text NOT NULL,
  default_organization_id uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- 2. PRIMARY, UNIQUE, CHECK CONSTRAINTS
ALTER TABLE public.agent_knowledge ADD CONSTRAINT agent_knowledge_pkey PRIMARY KEY (id);
ALTER TABLE public.agent_logs ADD CONSTRAINT agent_logs_pkey PRIMARY KEY (id);
ALTER TABLE public.agent_outputs ADD CONSTRAINT agent_outputs_pkey PRIMARY KEY (id);
ALTER TABLE public.alerts_notifications ADD CONSTRAINT alerts_notifications_pkey PRIMARY KEY (id);
ALTER TABLE public.alerts_notifications ADD CONSTRAINT alerts_notifications_severity_check CHECK ((severity = ANY (ARRAY['critical'::text, 'high'::text, 'medium'::text, 'low'::text])));
ALTER TABLE public.alerts_notifications ADD CONSTRAINT alerts_notifications_status_check CHECK ((status = ANY (ARRAY['unread'::text, 'read'::text, 'dismissed'::text, 'resolved'::text])));
ALTER TABLE public.background_news_jobs ADD CONSTRAINT background_news_jobs_pkey PRIMARY KEY (id);
ALTER TABLE public.background_news_jobs ADD CONSTRAINT background_news_jobs_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text])));
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT billing_subscriptions_organization_id_key UNIQUE (organization_id);
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT billing_subscriptions_pkey PRIMARY KEY (id);
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT billing_subscriptions_plan_check CHECK ((plan = ANY (ARRAY['Free'::text, 'Basic'::text, 'Plus'::text, 'Pro'::text, 'Enterprise'::text])));
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT billing_subscriptions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'trial'::text, 'past_due'::text, 'canceled'::text])));
ALTER TABLE public.business_dna_profiles ADD CONSTRAINT business_dna_profiles_pkey PRIMARY KEY (id);
ALTER TABLE public.company_info ADD CONSTRAINT company_info_pkey PRIMARY KEY (id);
ALTER TABLE public.competitor_forecasts ADD CONSTRAINT competitor_forecasts_historical_base_rate_check CHECK (((historical_base_rate >= (0)::double precision) AND (historical_base_rate <= (1)::double precision)));
ALTER TABLE public.competitor_forecasts ADD CONSTRAINT competitor_forecasts_pkey PRIMARY KEY (id);
ALTER TABLE public.competitor_forecasts ADD CONSTRAINT competitor_forecasts_probability_estimate_check CHECK (((probability_estimate >= (0)::double precision) AND (probability_estimate <= (1)::double precision)));
ALTER TABLE public.competitor_intelligence ADD CONSTRAINT competitor_intelligence_pkey PRIMARY KEY (id);
ALTER TABLE public.competitor_intelligence ADD CONSTRAINT competitor_intelligence_threat_level_check CHECK ((threat_level = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'critical'::text])));
ALTER TABLE public.data_consent_audit_log ADD CONSTRAINT data_consent_audit_log_action_check CHECK ((action = ANY (ARRAY['granted'::text, 'revoked'::text])));
ALTER TABLE public.data_consent_audit_log ADD CONSTRAINT data_consent_audit_log_pkey PRIMARY KEY (id);
ALTER TABLE public.data_consent_preferences ADD CONSTRAINT data_consent_preferences_category_check CHECK ((category = ANY (ARRAY['uploaded_files'::text, 'google_drive'::text, 'google_sheets'::text, 'business_dna'::text, 'competitor_intelligence'::text, 'financial_data'::text, 'enterprise_connectors'::text])));
ALTER TABLE public.data_consent_preferences ADD CONSTRAINT data_consent_preferences_organization_id_user_id_category_key UNIQUE (organization_id, user_id, category);
ALTER TABLE public.data_consent_preferences ADD CONSTRAINT data_consent_preferences_pkey PRIMARY KEY (id);
ALTER TABLE public.data_source_configs ADD CONSTRAINT data_source_configs_pkey PRIMARY KEY (id);
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_chunk_index_check CHECK ((chunk_index >= 0));
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_chunk_text_check CHECK ((char_length(chunk_text) > 0));
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_embedding_dimensions_check CHECK ((embedding_dimensions > 0));
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_pkey PRIMARY KEY (id);
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_token_estimate_check CHECK ((token_estimate >= 0));
ALTER TABLE public.document_chunks ADD CONSTRAINT uq_document_chunks_doc_version_idx UNIQUE (document_id, document_version, chunk_index);
ALTER TABLE public.document_ingestion_audit_log ADD CONSTRAINT document_ingestion_audit_log_event_type_check CHECK ((event_type = ANY (ARRAY['upload_started'::text, 'upload_completed'::text, 'validation_failed'::text, 'processing_started'::text, 'processing_completed'::text, 'processing_failed'::text, 'document_downloaded'::text, 'document_deleted'::text, 'authorization_failure'::text, 'embedding_started'::text, 'embedding_completed'::text, 'embedding_failed'::text, 'semantic_search_executed'::text])));
ALTER TABLE public.document_ingestion_audit_log ADD CONSTRAINT document_ingestion_audit_log_outcome_check CHECK ((outcome = ANY (ARRAY['success'::text, 'failure'::text, 'denied'::text])));
ALTER TABLE public.document_ingestion_audit_log ADD CONSTRAINT document_ingestion_audit_log_pkey PRIMARY KEY (id);
ALTER TABLE public.enterprise_connector_audit_log ADD CONSTRAINT enterprise_connector_audit_log_event_type_check CHECK ((event_type = ANY (ARRAY['connector_created'::text, 'connection_attempt'::text, 'health_check'::text, 'schema_discovery'::text, 'query_execution_attempt'::text, 'authorization_failure'::text, 'connector_deleted'::text])));
ALTER TABLE public.enterprise_connector_audit_log ADD CONSTRAINT enterprise_connector_audit_log_outcome_check CHECK ((outcome = ANY (ARRAY['success'::text, 'failure'::text, 'denied'::text])));
ALTER TABLE public.enterprise_connector_audit_log ADD CONSTRAINT enterprise_connector_audit_log_pkey PRIMARY KEY (id);
ALTER TABLE public.enterprise_connectors ADD CONSTRAINT enterprise_connectors_connector_type_check CHECK ((connector_type = ANY (ARRAY['snowflake'::text, 'bigquery'::text, 'delta_lake'::text])));
ALTER TABLE public.enterprise_connectors ADD CONSTRAINT enterprise_connectors_max_rows_check CHECK (((max_rows >= 1) AND (max_rows <= 1000)));
ALTER TABLE public.enterprise_connectors ADD CONSTRAINT enterprise_connectors_pkey PRIMARY KEY (id);
ALTER TABLE public.enterprise_connectors ADD CONSTRAINT enterprise_connectors_status_check CHECK ((status = ANY (ARRAY['configured'::text, 'connected'::text, 'disconnected'::text, 'error'::text])));
ALTER TABLE public.enterprise_connectors ADD CONSTRAINT enterprise_connectors_timeout_ms_check CHECK (((timeout_ms >= 500) AND (timeout_ms <= 30000)));
ALTER TABLE public.free_simulation_ledger ADD CONSTRAINT free_simulation_ledger_pkey PRIMARY KEY (id);
ALTER TABLE public.free_simulation_ledger ADD CONSTRAINT free_simulation_ledger_request_key_key UNIQUE (request_key);
ALTER TABLE public.free_simulation_ledger ADD CONSTRAINT free_simulation_ledger_status_check CHECK ((status = ANY (ARRAY['in_flight'::text, 'completed'::text, 'released'::text])));
ALTER TABLE public.free_simulation_usage ADD CONSTRAINT free_simulation_usage_completed_count_check CHECK ((completed_count >= 0));
ALTER TABLE public.free_simulation_usage ADD CONSTRAINT free_simulation_usage_in_flight_count_check CHECK ((in_flight_count >= 0));
ALTER TABLE public.free_simulation_usage ADD CONSTRAINT free_simulation_usage_pkey PRIMARY KEY (user_id);
ALTER TABLE public.ingested_documents ADD CONSTRAINT ingested_documents_document_type_check CHECK ((document_type = ANY (ARRAY['pdf'::text, 'docx'::text, 'txt'::text, 'csv'::text, 'xlsx'::text])));
ALTER TABLE public.ingested_documents ADD CONSTRAINT ingested_documents_embedding_status_check CHECK ((embedding_status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text])));
ALTER TABLE public.ingested_documents ADD CONSTRAINT ingested_documents_file_size_bytes_check CHECK ((file_size_bytes > 0));
ALTER TABLE public.ingested_documents ADD CONSTRAINT ingested_documents_pkey PRIMARY KEY (id);
ALTER TABLE public.ingested_documents ADD CONSTRAINT ingested_documents_processing_status_check CHECK ((processing_status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text])));
ALTER TABLE public.intelligence_feeds ADD CONSTRAINT intelligence_feeds_feed_type_check CHECK ((feed_type = ANY (ARRAY['deep_research'::text, 'grounding_cache'::text, 'news_feed'::text])));
ALTER TABLE public.intelligence_feeds ADD CONSTRAINT intelligence_feeds_pkey PRIMARY KEY (id);
ALTER TABLE public.intelligence_feeds ADD CONSTRAINT intelligence_feeds_status_check CHECK ((status = ANY (ARRAY['running'::text, 'complete'::text, 'error'::text])));
ALTER TABLE public.legal_consent_history ADD CONSTRAINT legal_consent_history_action_check CHECK ((action = ANY (ARRAY['granted'::text, 'withdrawn'::text, 'updated'::text, 'version_upgrade'::text])));
ALTER TABLE public.legal_consent_history ADD CONSTRAINT legal_consent_history_pkey PRIMARY KEY (id);
ALTER TABLE public.legal_consent_records ADD CONSTRAINT legal_consent_records_consent_type_check CHECK ((consent_type = ANY (ARRAY['terms_of_service'::text, 'privacy_policy'::text, 'data_processing'::text, 'marketing'::text, 'sms'::text, 'whatsapp'::text])));
ALTER TABLE public.legal_consent_records ADD CONSTRAINT legal_consent_records_pkey PRIMARY KEY (id);
ALTER TABLE public.legal_consent_records ADD CONSTRAINT legal_consent_records_status_check CHECK ((status = ANY (ARRAY['granted'::text, 'withdrawn'::text, 'denied'::text])));
ALTER TABLE public.legal_consent_records ADD CONSTRAINT unq_user_consent_type UNIQUE (user_id, consent_type);
ALTER TABLE public.llm_requests ADD CONSTRAINT llm_requests_pkey PRIMARY KEY (id);
ALTER TABLE public.market_event_simulations ADD CONSTRAINT market_event_simulations_pkey PRIMARY KEY (id);
ALTER TABLE public.market_events ADD CONSTRAINT market_events_evidence_confidence_check CHECK (((evidence_confidence >= (0)::double precision) AND (evidence_confidence <= (1)::double precision)));
ALTER TABLE public.market_events ADD CONSTRAINT market_events_pkey PRIMARY KEY (id);
ALTER TABLE public.market_ingestion_jobs ADD CONSTRAINT market_ingestion_jobs_interval_minutes_check CHECK ((interval_minutes >= 5));
ALTER TABLE public.market_ingestion_jobs ADD CONSTRAINT market_ingestion_jobs_pkey PRIMARY KEY (source_name);
ALTER TABLE public.market_ingestion_jobs ADD CONSTRAINT market_ingestion_jobs_retention_days_check CHECK ((retention_days >= 1));
ALTER TABLE public.market_ingestion_jobs ADD CONSTRAINT market_ingestion_jobs_status_check CHECK ((status = ANY (ARRAY['idle'::text, 'running'::text, 'healthy'::text, 'degraded'::text, 'error'::text])));
ALTER TABLE public.market_ingestion_runs ADD CONSTRAINT market_ingestion_runs_pkey PRIMARY KEY (id);
ALTER TABLE public.market_ingestion_runs ADD CONSTRAINT market_ingestion_runs_status_check CHECK ((status = ANY (ARRAY['running'::text, 'completed'::text, 'failed'::text])));
ALTER TABLE public.market_news_items ADD CONSTRAINT market_news_items_pkey PRIMARY KEY (id);
ALTER TABLE public.market_weak_signals ADD CONSTRAINT market_weak_signals_pkey PRIMARY KEY (id);
ALTER TABLE public.market_weak_signals ADD CONSTRAINT market_weak_signals_relevance_score_check CHECK (((relevance_score >= 0) AND (relevance_score <= 100)));
ALTER TABLE public.market_weak_signals ADD CONSTRAINT market_weak_signals_signal_strength_check CHECK (((signal_strength >= 0) AND (signal_strength <= 100)));
ALTER TABLE public.market_weak_signals ADD CONSTRAINT market_weak_signals_signal_type_check CHECK ((signal_type = ANY (ARRAY['patent'::text, 'research'::text, 'hiring'::text])));
ALTER TABLE public.news_articles ADD CONSTRAINT chk_news_articles_verification_status CHECK ((verification_status = ANY (ARRAY['verified'::text, 'unverified'::text, 'rejected'::text, 'ai_summary'::text])));
ALTER TABLE public.news_articles ADD CONSTRAINT news_articles_pkey PRIMARY KEY (id);
ALTER TABLE public.news_articles ADD CONSTRAINT news_articles_url_hash_key UNIQUE (url_hash);
ALTER TABLE public.news_articles ADD CONSTRAINT news_articles_url_key UNIQUE (url);
ALTER TABLE public.notification_delivery_records ADD CONSTRAINT notification_delivery_records_pkey PRIMARY KEY (id);
ALTER TABLE public.notification_preferences ADD CONSTRAINT notification_preferences_pkey PRIMARY KEY (id);
ALTER TABLE public.notification_preferences ADD CONSTRAINT unq_org_user_notif_prefs UNIQUE (organization_id, user_id);
ALTER TABLE public.notifications ADD CONSTRAINT notifications_channel_check CHECK ((channel = ANY (ARRAY['sms'::text, 'whatsapp'::text, 'in_app'::text])));
ALTER TABLE public.notifications ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);
ALTER TABLE public.notifications ADD CONSTRAINT notifications_provider_check CHECK ((provider = ANY (ARRAY['twilio'::text, 'whatsapp_cloud'::text, 'system'::text])));
ALTER TABLE public.notifications ADD CONSTRAINT notifications_status_check CHECK ((status = ANY (ARRAY['CREATED'::text, 'QUEUED'::text, 'SENT'::text, 'DELIVERED'::text, 'FAILED'::text, 'CANCELLED'::text])));
ALTER TABLE public.oauth_integrations ADD CONSTRAINT oauth_integrations_organization_id_user_id_provider_key UNIQUE (organization_id, user_id, provider);
ALTER TABLE public.oauth_integrations ADD CONSTRAINT oauth_integrations_pkey PRIMARY KEY (id);
ALTER TABLE public.oauth_integrations ADD CONSTRAINT oauth_integrations_provider_check CHECK ((provider = ANY (ARRAY['google_drive'::text, 'google_sheets'::text])));
ALTER TABLE public.oauth_integrations ADD CONSTRAINT oauth_integrations_status_check CHECK ((status = ANY (ARRAY['connected'::text, 'disconnected'::text, 'revoked'::text, 'error'::text])));
ALTER TABLE public.organization_memberships ADD CONSTRAINT organization_memberships_pkey PRIMARY KEY (id);
ALTER TABLE public.organization_memberships ADD CONSTRAINT organization_memberships_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text, 'viewer'::text])));
ALTER TABLE public.organization_memberships ADD CONSTRAINT uq_org_user UNIQUE (organization_id, user_id);
ALTER TABLE public.organizations ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);
ALTER TABLE public.organizations ADD CONSTRAINT organizations_slug_key UNIQUE (slug);
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_amount_check CHECK ((amount > (0)::numeric));
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_idempotency_key_key UNIQUE (idempotency_key);
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_order_id_key UNIQUE (order_id);
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_pkey PRIMARY KEY (id);
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_provider_check CHECK ((provider = ANY (ARRAY['stripe'::text, 'razorpay'::text])));
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_status_check CHECK ((status = ANY (ARRAY['created'::text, 'pending'::text, 'authorized'::text, 'captured'::text, 'succeeded'::text, 'failed'::text, 'refunded'::text])));
ALTER TABLE public.payment_webhook_events ADD CONSTRAINT payment_webhook_events_event_id_key UNIQUE (event_id);
ALTER TABLE public.payment_webhook_events ADD CONSTRAINT payment_webhook_events_pkey PRIMARY KEY (id);
ALTER TABLE public.privacy_deletion_logs ADD CONSTRAINT privacy_deletion_logs_pkey PRIMARY KEY (id);
ALTER TABLE public.privacy_deletion_logs ADD CONSTRAINT privacy_deletion_logs_status_check CHECK ((status = ANY (ARRAY['completed'::text, 'partial_failure'::text, 'failed'::text])));
ALTER TABLE public.profiles ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);
ALTER TABLE public.profiles ADD CONSTRAINT profiles_user_role_check CHECK ((user_role = ANY (ARRAY['admin'::text, 'user'::text, 'agent'::text])));
ALTER TABLE public.query_history ADD CONSTRAINT query_history_pkey PRIMARY KEY (id);
ALTER TABLE public.sessions ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);
ALTER TABLE public.sessions ADD CONSTRAINT sessions_status_check CHECK ((status = ANY (ARRAY['idle'::text, 'planning'::text, 'ready'::text, 'executing'::text, 'done'::text, 'error'::text])));
ALTER TABLE public.simulation_steps ADD CONSTRAINT simulation_steps_pkey PRIMARY KEY (id);
ALTER TABLE public.simulation_steps ADD CONSTRAINT simulation_steps_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'executing'::text, 'done'::text, 'error'::text])));
ALTER TABLE public.simulations ADD CONSTRAINT simulations_pkey PRIMARY KEY (id);
ALTER TABLE public.uploaded_files ADD CONSTRAINT uploaded_files_parsed_status_check CHECK ((parsed_status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text])));
ALTER TABLE public.uploaded_files ADD CONSTRAINT uploaded_files_pkey PRIMARY KEY (id);
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_pkey PRIMARY KEY (id);
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'user'::text])));

-- 3. FOREIGN KEYS
ALTER TABLE public.agent_knowledge ADD CONSTRAINT agent_knowledge_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id);
ALTER TABLE public.agent_logs ADD CONSTRAINT agent_logs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id);
ALTER TABLE public.agent_logs ADD CONSTRAINT agent_logs_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE public.agent_outputs ADD CONSTRAINT agent_outputs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.agent_outputs ADD CONSTRAINT agent_outputs_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE public.agent_outputs ADD CONSTRAINT agent_outputs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.alerts_notifications ADD CONSTRAINT alerts_notifications_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.alerts_notifications ADD CONSTRAINT alerts_notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.billing_subscriptions ADD CONSTRAINT billing_subscriptions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.business_dna_profiles ADD CONSTRAINT business_dna_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.competitor_forecasts ADD CONSTRAINT competitor_forecasts_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.competitor_intelligence ADD CONSTRAINT competitor_intelligence_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.competitor_intelligence ADD CONSTRAINT competitor_intelligence_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.data_consent_audit_log ADD CONSTRAINT data_consent_audit_log_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE public.data_consent_preferences ADD CONSTRAINT data_consent_preferences_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.data_source_configs ADD CONSTRAINT data_source_configs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_document_id_fkey FOREIGN KEY (document_id) REFERENCES ingested_documents(id) ON DELETE CASCADE;
ALTER TABLE public.document_chunks ADD CONSTRAINT document_chunks_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.enterprise_connectors ADD CONSTRAINT enterprise_connectors_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.free_simulation_ledger ADD CONSTRAINT free_simulation_ledger_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE public.free_simulation_usage ADD CONSTRAINT free_simulation_usage_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE public.ingested_documents ADD CONSTRAINT ingested_documents_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.intelligence_feeds ADD CONSTRAINT intelligence_feeds_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.intelligence_feeds ADD CONSTRAINT intelligence_feeds_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.legal_consent_history ADD CONSTRAINT legal_consent_history_consent_record_id_fkey FOREIGN KEY (consent_record_id) REFERENCES legal_consent_records(id) ON DELETE CASCADE;
ALTER TABLE public.legal_consent_records ADD CONSTRAINT legal_consent_records_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.llm_requests ADD CONSTRAINT llm_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id);
ALTER TABLE public.market_event_simulations ADD CONSTRAINT market_event_simulations_event_id_fkey FOREIGN KEY (event_id) REFERENCES market_events(id) ON DELETE CASCADE;
ALTER TABLE public.market_event_simulations ADD CONSTRAINT market_event_simulations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.market_events ADD CONSTRAINT market_events_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.market_ingestion_runs ADD CONSTRAINT market_ingestion_runs_source_name_fkey FOREIGN KEY (source_name) REFERENCES market_ingestion_jobs(source_name) ON DELETE CASCADE;
ALTER TABLE public.market_news_items ADD CONSTRAINT market_news_items_canonical_event_id_fkey FOREIGN KEY (canonical_event_id) REFERENCES market_events(id) ON DELETE SET NULL;
ALTER TABLE public.market_news_items ADD CONSTRAINT market_news_items_duplicate_of_id_fkey FOREIGN KEY (duplicate_of_id) REFERENCES market_news_items(id) ON DELETE SET NULL;
ALTER TABLE public.market_weak_signals ADD CONSTRAINT market_weak_signals_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.notification_delivery_records ADD CONSTRAINT notification_delivery_records_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE public.notification_preferences ADD CONSTRAINT notification_preferences_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.oauth_integrations ADD CONSTRAINT oauth_integrations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.organization_memberships ADD CONSTRAINT organization_memberships_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.organization_memberships ADD CONSTRAINT organization_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES billing_subscriptions(id) ON DELETE SET NULL;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.query_history ADD CONSTRAINT query_history_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.query_history ADD CONSTRAINT query_history_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE public.query_history ADD CONSTRAINT query_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.sessions ADD CONSTRAINT sessions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.sessions ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.simulation_steps ADD CONSTRAINT simulation_steps_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.simulation_steps ADD CONSTRAINT simulation_steps_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE public.simulations ADD CONSTRAINT simulations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.simulations ADD CONSTRAINT simulations_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE public.simulations ADD CONSTRAINT simulations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.uploaded_files ADD CONSTRAINT uploaded_files_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE public.uploaded_files ADD CONSTRAINT uploaded_files_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_default_organization_id_fkey FOREIGN KEY (default_organization_id) REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- 4. INDEXES
CREATE UNIQUE INDEX uq_billing_sub_org ON public.billing_subscriptions USING btree (organization_id);
CREATE INDEX idx_organizations_slug ON public.organizations USING btree (slug);
CREATE INDEX idx_payment_tx_org ON public.payment_transactions USING btree (organization_id);
CREATE INDEX idx_payment_tx_order ON public.payment_transactions USING btree (order_id);
CREATE INDEX idx_payment_tx_status ON public.payment_transactions USING btree (status);
CREATE INDEX idx_payment_tx_created ON public.payment_transactions USING btree (created_at DESC);
CREATE UNIQUE INDEX uq_payment_tx_provider_order ON public.payment_transactions USING btree (provider, order_id) WHERE (order_id IS NOT NULL);
CREATE UNIQUE INDEX uq_payment_tx_provider_payment ON public.payment_transactions USING btree (provider, payment_id) WHERE (payment_id IS NOT NULL);
CREATE UNIQUE INDEX uq_payment_tx_org_idempotency ON public.payment_transactions USING btree (organization_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX idx_payment_tx_org_user_created ON public.payment_transactions USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_payment_webhook_event ON public.payment_webhook_events USING btree (event_id);
CREATE INDEX idx_payment_webhook_created ON public.payment_webhook_events USING btree (created_at DESC);
CREATE UNIQUE INDEX uq_payment_webhook_provider_event ON public.payment_webhook_events USING btree (provider, event_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_agent_logs_type ON public.agent_logs USING btree (agent_type);
CREATE INDEX idx_agent_logs_status ON public.agent_logs USING btree (status);
CREATE INDEX idx_agent_logs_created_at ON public.agent_logs USING btree (created_at DESC);
CREATE INDEX idx_llm_requests_created_at ON public.llm_requests USING btree (created_at DESC);
CREATE INDEX idx_llm_requests_user_id ON public.llm_requests USING btree (user_id);
CREATE INDEX idx_llm_requests_provider ON public.llm_requests USING btree (provider);
CREATE INDEX idx_llm_requests_org_created ON public.llm_requests USING btree (organization_id, created_at DESC);
CREATE INDEX idx_user_profiles_email ON public.user_profiles USING btree (email);
CREATE INDEX idx_user_profiles_default_org ON public.user_profiles USING btree (default_organization_id);
CREATE INDEX idx_simulations_org_created ON public.simulations USING btree (organization_id, created_at DESC);
CREATE INDEX idx_simulations_user ON public.simulations USING btree (user_id);
CREATE INDEX idx_simulations_org_user_created ON public.simulations USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_oauth_integrations_org_user ON public.oauth_integrations USING btree (organization_id, user_id, provider);
CREATE INDEX idx_consent_audit_org_user ON public.data_consent_audit_log USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_privacy_deletion_org_user ON public.privacy_deletion_logs USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_free_sim_ledger_user_status ON public.free_simulation_ledger USING btree (user_id, status);
CREATE INDEX idx_news_jobs_started ON public.background_news_jobs USING btree (started_at DESC);
CREATE INDEX idx_news_jobs_status ON public.background_news_jobs USING btree (status);
CREATE INDEX idx_delivery_records_notif ON public.notification_delivery_records USING btree (notification_id);
CREATE INDEX idx_consent_hist_record ON public.legal_consent_history USING btree (consent_record_id);
CREATE INDEX idx_consent_hist_user ON public.legal_consent_history USING btree (user_id);
CREATE INDEX idx_consent_hist_time ON public.legal_consent_history USING btree ("timestamp" DESC);
CREATE INDEX idx_profiles_user_role ON public.profiles USING btree (user_role);
CREATE INDEX idx_profiles_is_active ON public.profiles USING btree (is_active);
CREATE INDEX idx_company_info_name ON public.company_info USING btree (company_name);
CREATE INDEX idx_org_memberships_user ON public.organization_memberships USING btree (user_id);
CREATE INDEX idx_org_memberships_org ON public.organization_memberships USING btree (organization_id);
CREATE INDEX idx_org_memberships_user_org ON public.organization_memberships USING btree (user_id, organization_id);
CREATE INDEX idx_business_dna_user ON public.business_dna_profiles USING btree (user_id);
CREATE UNIQUE INDEX uq_business_dna_active_user ON public.business_dna_profiles USING btree (user_id) WHERE (is_active = true);
CREATE INDEX idx_steps_session_order ON public.simulation_steps USING btree (session_id, step_order);
CREATE INDEX idx_steps_org ON public.simulation_steps USING btree (organization_id);
CREATE INDEX idx_simulation_steps_session_order ON public.simulation_steps USING btree (session_id, step_order);
CREATE INDEX idx_agent_outputs_org ON public.agent_outputs USING btree (organization_id, created_at DESC);
CREATE INDEX idx_agent_outputs_agent ON public.agent_outputs USING btree (agent_name);
CREATE INDEX idx_agent_outputs_org_session ON public.agent_outputs USING btree (organization_id, session_id, created_at DESC);
CREATE INDEX idx_query_history_org ON public.query_history USING btree (organization_id, created_at DESC);
CREATE INDEX idx_query_history_user ON public.query_history USING btree (user_id);
CREATE INDEX idx_query_history_org_user_created ON public.query_history USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_intel_feeds_org ON public.intelligence_feeds USING btree (organization_id, created_at DESC);
CREATE INDEX idx_intel_feeds_type ON public.intelligence_feeds USING btree (feed_type);
CREATE INDEX idx_intelligence_feeds_org_user_created ON public.intelligence_feeds USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_agent_knowledge_category ON public.agent_knowledge USING btree (category);
CREATE INDEX idx_agent_knowledge_source ON public.agent_knowledge USING btree (source);
CREATE INDEX idx_agent_knowledge_created_at ON public.agent_knowledge USING btree (created_at DESC);
CREATE INDEX idx_alerts_org_status ON public.alerts_notifications USING btree (organization_id, status);
CREATE INDEX idx_notifications_org ON public.notifications USING btree (organization_id);
CREATE INDEX idx_notifications_channel ON public.notifications USING btree (channel);
CREATE INDEX idx_notifications_status ON public.notifications USING btree (status);
CREATE INDEX idx_notifications_created ON public.notifications USING btree (created_at DESC);
CREATE INDEX idx_notif_prefs_user ON public.notification_preferences USING btree (user_id);
CREATE INDEX idx_competitor_org ON public.competitor_intelligence USING btree (organization_id);
CREATE INDEX idx_competitor_intel_org_created ON public.competitor_intelligence USING btree (organization_id, created_at DESC);
CREATE INDEX idx_legal_consent_user ON public.legal_consent_records USING btree (user_id);
CREATE INDEX idx_legal_consent_type ON public.legal_consent_records USING btree (consent_type);
CREATE INDEX idx_legal_consent_status ON public.legal_consent_records USING btree (status);
CREATE INDEX idx_sessions_org_created ON public.sessions USING btree (organization_id, created_at DESC);
CREATE INDEX idx_sessions_user ON public.sessions USING btree (user_id);
CREATE INDEX idx_sessions_status ON public.sessions USING btree (status);
CREATE INDEX idx_sessions_org_user_created ON public.sessions USING btree (organization_id, user_id, created_at DESC);
CREATE INDEX idx_news_published ON public.news_articles USING btree (published_at DESC);
CREATE INDEX idx_news_category ON public.news_articles USING btree (category);
CREATE INDEX idx_news_url_hash ON public.news_articles USING btree (url_hash);
CREATE UNIQUE INDEX uq_news_articles_url_hash ON public.news_articles USING btree (url_hash) WHERE ((is_duplicate = false) AND (url_hash IS NOT NULL));
CREATE INDEX idx_news_articles_verified_published ON public.news_articles USING btree (verification_status, published_at DESC);
CREATE INDEX idx_data_sources_org ON public.data_source_configs USING btree (organization_id);
CREATE INDEX idx_data_sources_type ON public.data_source_configs USING btree (organization_id, source_type);
CREATE INDEX idx_uploaded_files_org ON public.uploaded_files USING btree (organization_id);
CREATE INDEX idx_uploaded_files_org_created ON public.uploaded_files USING btree (organization_id, created_at DESC);
CREATE INDEX idx_consent_org_user ON public.data_consent_preferences USING btree (organization_id, user_id);
CREATE INDEX idx_enterprise_connectors_org ON public.enterprise_connectors USING btree (organization_id, created_at DESC);
CREATE INDEX idx_enterprise_audit_org_created ON public.enterprise_connector_audit_log USING btree (organization_id, created_at DESC);
CREATE INDEX idx_ingested_documents_org_created ON public.ingested_documents USING btree (organization_id, created_at DESC);
CREATE INDEX idx_ingested_documents_org_sha256 ON public.ingested_documents USING btree (organization_id, content_sha256);
CREATE INDEX idx_ingested_documents_org_embedding_status ON public.ingested_documents USING btree (organization_id, embedding_status);
CREATE INDEX idx_document_chunks_org_doc ON public.document_chunks USING btree (organization_id, document_id, chunk_index);
CREATE INDEX idx_document_chunks_doc_version ON public.document_chunks USING btree (document_id, document_version);
CREATE INDEX idx_document_chunks_embedding_hnsw ON public.document_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_document_audit_org_created ON public.document_ingestion_audit_log USING btree (organization_id, created_at DESC);
CREATE INDEX idx_market_ingestion_runs_source_started ON public.market_ingestion_runs USING btree (source_name, started_at DESC);
CREATE INDEX idx_market_events_org_date ON public.market_events USING btree (organization_id, event_date DESC);
CREATE UNIQUE INDEX uq_market_news_url_hash ON public.market_news_items USING btree (url_hash);
CREATE INDEX idx_market_news_content_sha256 ON public.market_news_items USING btree (content_sha256);
CREATE INDEX idx_market_news_event_id ON public.market_news_items USING btree (canonical_event_id);
CREATE INDEX idx_market_event_sims_org_created ON public.market_event_simulations USING btree (organization_id, created_at DESC);
CREATE UNIQUE INDEX uq_market_weak_signals_org_hash ON public.market_weak_signals USING btree (organization_id, signal_hash);
CREATE INDEX idx_competitor_forecasts_org_entity ON public.competitor_forecasts USING btree (organization_id, competitor_entity, created_at DESC);

-- 5. RLS ENABLEMENT
ALTER TABLE public.agent_knowledge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alerts_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_news_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_dna_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_info ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competitor_forecasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competitor_intelligence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_consent_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_consent_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_source_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_ingestion_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.enterprise_connector_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.enterprise_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.free_simulation_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.free_simulation_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingested_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intelligence_feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_consent_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.llm_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_event_simulations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_ingestion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_ingestion_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_news_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_weak_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.news_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_delivery_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_deletion_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.query_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.simulation_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.simulations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uploaded_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- 5b. FUNCTIONS
CREATE OR REPLACE FUNCTION public.complete_free_simulation_slot(p_user_id uuid, p_request_key text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            DECLARE
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                v_ledger public.free_simulation_ledger%ROWTYPE;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                BEGIN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    SELECT * INTO v_ledger
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        FROM public.free_simulation_ledger
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            WHERE request_key = p_request_key AND user_id = p_user_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                FOR UPDATE;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    IF NOT FOUND OR v_ledger.status <> 'in_flight' THEN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            RETURN;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                END IF;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    UPDATE public.free_simulation_ledger
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        SET status = 'completed', updated_at = now()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            WHERE id = v_ledger.id;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                UPDATE public.free_simulation_usage
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    SET completed_count = completed_count + 1,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            in_flight_count = GREATEST(0, in_flight_count - 1),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    updated_at = now()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        WHERE user_id = p_user_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        END;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        $function$
;

CREATE OR REPLACE FUNCTION public.activate_paid_subscription_atomic(p_tx_id uuid, p_payment_id text, p_plan text, p_max_seats integer, p_monthly_token_quota bigint, p_period_days integer, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(transaction_id uuid, transaction_status text, subscription_id uuid, already_fulfilled boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                DECLARE
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    v_tx public.payment_transactions%ROWTYPE;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        v_sub_id uuid;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            v_now timestamptz := now();
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                v_period_end timestamptz := v_now + make_interval(days => GREATEST(1, COALESCE(p_period_days, 30)));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                BEGIN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    SELECT * INTO v_tx
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        FROM public.payment_transactions
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            WHERE id = p_tx_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                FOR UPDATE;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    IF NOT FOUND THEN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            RAISE EXCEPTION 'Payment transaction % not found', p_tx_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                END IF;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    IF v_tx.status = 'captured' AND v_tx.fulfilled_at IS NOT NULL THEN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            RETURN QUERY SELECT v_tx.id, v_tx.status, v_tx.subscription_id, true;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    RETURN;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        END IF;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            IF v_tx.status IN ('refunded', 'failed') THEN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    RAISE EXCEPTION 'Cannot capture a terminal (%) transaction %', v_tx.status, p_tx_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        END IF;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            INSERT INTO public.billing_subscriptions (
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    organization_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            plan,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    status,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            current_period_start,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    current_period_end,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            cancel_at_period_end,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    max_seats,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            monthly_token_quota,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    updated_at
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        )
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            VALUES (
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    v_tx.organization_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            p_plan,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    'active',
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            v_now,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    v_period_end,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            false,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    p_max_seats,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            p_monthly_token_quota,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    v_now
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        )
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            ON CONFLICT (organization_id) DO UPDATE SET
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    plan = EXCLUDED.plan,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            status = 'active',
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    current_period_start = v_now,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            current_period_end = v_period_end,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    cancel_at_period_end = false,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            max_seats = EXCLUDED.max_seats,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    monthly_token_quota = EXCLUDED.monthly_token_quota,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            updated_at = v_now
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                RETURNING id INTO v_sub_id;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    UPDATE public.payment_transactions
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        SET
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                status = 'captured',
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        payment_id = COALESCE(NULLIF(p_payment_id, ''), payment_id),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                subscription_id = v_sub_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        fulfilled_at = COALESCE(fulfilled_at, v_now),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                error_message = NULL,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                updated_at = v_now
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    WHERE id = p_tx_id;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        RETURN QUERY SELECT p_tx_id, 'captured'::text, v_sub_id, false;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        END;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        $function$
;

CREATE OR REPLACE FUNCTION public.is_org_admin(lookup_org_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ SELECT EXISTS (SELECT 1 FROM public.organization_memberships WHERE organization_id = lookup_org_id AND user_id = auth.uid() AND role IN ('owner', 'admin')); $function$
;

CREATE OR REPLACE FUNCTION public.is_org_member(lookup_org_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ SELECT EXISTS (SELECT 1 FROM public.organization_memberships WHERE organization_id = lookup_org_id AND user_id = auth.uid()); $function$
;

CREATE OR REPLACE FUNCTION public.release_free_simulation_slot(p_user_id uuid, p_request_key text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                DECLARE
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    v_ledger public.free_simulation_ledger%ROWTYPE;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    BEGIN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        SELECT * INTO v_ledger
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            FROM public.free_simulation_ledger
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                WHERE request_key = p_request_key AND user_id = p_user_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    FOR UPDATE;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        IF NOT FOUND OR v_ledger.status <> 'in_flight' THEN
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                RETURN;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    END IF;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        UPDATE public.free_simulation_ledger
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            SET status = 'released', updated_at = now()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                WHERE id = v_ledger.id;

                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    UPDATE public.free_simulation_usage
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        SET in_flight_count = GREATEST(0, in_flight_count - 1),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                updated_at = now()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    WHERE user_id = p_user_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    END;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    $function$
;

CREATE OR REPLACE FUNCTION public.create_atomic_session_with_steps(p_session jsonb, p_steps jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$ DECLARE v_session_id UUID; v_org_id UUID; v_user_id UUID; v_query TEXT; v_agent_mode TEXT; v_status TEXT; v_progress INTEGER; v_current_step INTEGER; v_plan JSONB; v_created_at TIMESTAMPTZ; v_step JSONB; v_step_id UUID; v_step_order INT; v_step_title TEXT; v_step_desc TEXT; v_step_type TEXT; v_step_source TEXT; v_step_agent TEXT; v_step_status TEXT; v_step_content JSONB; v_inserted_steps INT := 0; BEGIN IF p_session IS NULL THEN RAISE EXCEPTION 'Session data cannot be null'; END IF; IF NOT (p_session ? 'id') OR (p_session->>'id') IS NULL OR (p_session->>'id') = '' THEN RAISE EXCEPTION 'Session id is required'; END IF; v_session_id := (p_session->>'id')::UUID; IF NOT (p_session ? 'organization_id') OR (p_session->>'organization_id') IS NULL OR (p_session->>'organization_id') = '' THEN RAISE EXCEPTION 'organization_id is required for multi-tenant isolation'; END IF; v_org_id := (p_session->>'organization_id')::UUID; IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_org_id) THEN RAISE EXCEPTION 'Invalid organization_id: % does not exist', v_org_id; END IF; v_user_id := COALESCE(NULLIF(p_session->>'user_id', '')::UUID, '00000000-0000-0000-0000-000000000000'::UUID); v_query := COALESCE(p_session->>'query', ''); IF length(trim(v_query)) = 0 THEN RAISE EXCEPTION 'query cannot be empty'; END IF; v_agent_mode := COALESCE(p_session->>'agent_mode', 'All Agents'); v_status := COALESCE(p_session->>'status', 'planning'); v_progress := COALESCE((p_session->>'progress')::INTEGER, 0); v_current_step := COALESCE((p_session->>'current_step')::INTEGER, -1); v_plan := p_session->'plan'; v_created_at := COALESCE(NULLIF(p_session->>'created_at', '')::TIMESTAMPTZ, NOW()); INSERT INTO public.sessions ( id, organization_id, user_id, query, agent_mode, status, progress, current_step, plan, created_at, updated_at ) VALUES ( v_session_id, v_org_id, v_user_id, v_query, v_agent_mode, v_status, v_progress, v_current_step, v_plan, v_created_at, v_created_at ); IF p_steps IS NOT NULL AND jsonb_typeof(p_steps) = 'array' THEN FOR v_step IN SELECT * FROM jsonb_array_elements(p_steps) LOOP IF NOT (v_step ? 'id') OR (v_step->>'id') IS NULL OR (v_step->>'id') = '' THEN RAISE EXCEPTION 'Each step must have a valid id'; END IF; v_step_id := (v_step->>'id')::UUID; IF (v_step ? 'organization_id') AND (v_step->>'organization_id') IS NOT NULL AND (v_step->>'organization_id') != '' THEN IF (v_step->>'organization_id')::UUID != v_org_id THEN RAISE EXCEPTION 'Step organization_id % does not match session organization_id %', (v_step->>'organization_id'), v_org_id; END IF; END IF; v_step_order := COALESCE((v_step->>'step_order')::INT, (v_step->>'stepOrder')::INT, v_inserted_steps); v_step_title := COALESCE(v_step->>'title', 'Untitled Step'); v_step_desc := COALESCE(v_step->>'description', ''); v_step_type := COALESCE(v_step->>'type', 'custom'); v_step_source := COALESCE(v_step->>'data_source', v_step->>'dataSource', ''); v_step_agent := COALESCE(v_step->>'agent_name', v_step->>'agentName', NULL); v_step_status := COALESCE(v_step->>'status', 'pending'); v_step_content := v_step->'content'; IF length(trim(v_step_title)) = 0 THEN RAISE EXCEPTION 'Step title cannot be empty for step %', v_step_id; END IF; INSERT INTO public.simulation_steps ( id, session_id, organization_id, step_order, title, description, type, data_source, agent_name, status, content, created_at, updated_at ) VALUES ( v_step_id, v_session_id, v_org_id, v_step_order, v_step_title, v_step_desc, v_step_type, v_step_source, v_step_agent, v_step_status, v_step_content, v_created_at, v_created_at ); v_inserted_steps := v_inserted_steps + 1; END LOOP; END IF; RETURN jsonb_build_object( 'success', true, 'session_id', v_session_id, 'organization_id', v_org_id, 'steps_count', v_inserted_steps ); EXCEPTION WHEN OTHERS THEN RAISE; END; $function$
;

CREATE OR REPLACE FUNCTION public.match_document_chunks(p_organization_id uuid, p_query_embedding vector, p_match_count integer DEFAULT 8, p_similarity_threshold double precision DEFAULT 0.2, p_document_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(chunk_id uuid, document_id uuid, organization_id uuid, chunk_index integer, chunk_text text, embedding_model text, embedding_dimensions integer, document_version text, page_number integer, section_reference text, source_metadata jsonb, similarity double precision)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        SELECT
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                c.id AS chunk_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        c.document_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                c.organization_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        c.chunk_index,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                c.chunk_text,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        c.embedding_model,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                c.embedding_dimensions,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        c.document_version,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                c.page_number,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        c.section_reference,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                c.source_metadata,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        (1.0 - (c.embedding <=> p_query_embedding))::DOUBLE PRECISION AS similarity
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            FROM public.document_chunks c
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                INNER JOIN public.ingested_documents d
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        ON d.id = c.document_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               AND d.organization_id = c.organization_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   WHERE c.organization_id = p_organization_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         AND d.organization_id = p_organization_id
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               AND d.processing_status = 'completed'
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     AND d.embedding_status = 'completed'
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           AND (p_document_ids IS NULL OR c.document_id = ANY(p_document_ids))
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 AND (1.0 - (c.embedding <=> p_query_embedding)) >= p_similarity_threshold
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     ORDER BY c.embedding <=> p_query_embedding ASC
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         LIMIT LEAST(GREATEST(COALESCE(p_match_count, 8), 1), 50);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         $function$
;

CREATE OR REPLACE FUNCTION public.reserve_free_simulation_slot(p_user_id uuid, p_organization_id uuid, p_request_key text, p_source_endpoint text, p_max_free integer DEFAULT 3)
 RETURNS TABLE(allowed boolean, completed_count integer, in_flight_count integer, already_reserved boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

                                                                                                    IF v_existing_status IN ('in_flight', 'completed') THEN
                                                                                                            RETURN QUERY SELECT true, v_completed, v_in_flight, true;
                                                                                                                    RETURN;
                                                                                                                        ELSIF v_existing_status = 'released' THEN
                                                                                                                                RETURN QUERY SELECT false, v_completed, v_in_flight, false;
                                                                                                                                        RETURN;
                                                                                                                                            END IF;

                                                                                                                                                IF (v_completed + v_in_flight) >= p_max_free THEN
                                                                                                                                                        RETURN QUERY SELECT false, v_completed, v_in_flight, false;
                                                                                                                                                                RETURN;
                                                                                                                                                                    END IF;

                                                                                                                                                                        INSERT INTO public.free_simulation_ledger (
                                                                                                                                                                                user_id, organization_id, request_key, source_endpoint, status
                                                                                                                                                                                    ) VALUES (
                                                                                                                                                                                            p_user_id, p_organization_id, p_request_key, p_source_endpoint, 'in_flight'
                                                                                                                                                                                                );

                                                                                                                                                                                                    UPDATE public.free_simulation_usage u
                                                                                                                                                                                                        SET in_flight_count = u.in_flight_count + 1,
                                                                                                                                                                                                                updated_at = now()
                                                                                                                                                                                                                    WHERE u.user_id = p_user_id;

                                                                                                                                                                                                                        RETURN QUERY SELECT true, v_completed, v_in_flight + 1, false;
                                                                                                                                                                                                                        END;
                                                                                                                                                                                                                        $function$
;

CREATE OR REPLACE FUNCTION public.sync_user_profile_to_minimal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$ BEGIN INSERT INTO public.profiles (id, user_role, is_active, created_at, updated_at) VALUES (NEW.id, COALESCE(NEW.role, 'user'), true, NEW.created_at, NEW.updated_at) ON CONFLICT (id) DO UPDATE SET user_role = EXCLUDED.user_role, updated_at = EXCLUDED.updated_at; RETURN NEW; END; $function$
;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
            SELECT 1
                    FROM public.user_profiles up
                            WHERE up.id = (select auth.uid())
                                      AND up.role IN ('admin', 'superadmin')
                                          );
                                          $function$
;

-- 6. RLS POLICIES
CREATE POLICY billing_subs_select_org_or_admin ON public.billing_subscriptions AS PERMISSIVE FOR SELECT TO authenticated USING ((is_org_member(organization_id) OR is_platform_admin()));
CREATE POLICY organizations_select_member_or_admin ON public.organizations AS PERMISSIVE FOR SELECT TO authenticated USING ((is_org_member(id) OR is_platform_admin()));
CREATE POLICY payment_tx_select_owner_or_admin ON public.payment_transactions AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY payment_webhooks_select_admin ON public.payment_webhook_events AS PERMISSIVE FOR SELECT TO authenticated USING (is_platform_admin());
CREATE POLICY agent_logs_select_admin ON public.agent_logs AS PERMISSIVE FOR SELECT TO authenticated USING (is_platform_admin());
CREATE POLICY llm_requests_select_self_or_admin ON public.llm_requests AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid))::text = user_id) OR is_platform_admin()));
CREATE POLICY user_profiles_select_self_or_admin ON public.user_profiles AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = id) OR is_platform_admin()));
CREATE POLICY user_profiles_update_self ON public.user_profiles AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = id)) WITH CHECK (((( SELECT auth.uid() AS uid) = id) AND (role = ( SELECT up.role
   FROM user_profiles up
  WHERE (up.id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY simulations_select_owner_or_admin ON public.simulations AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY oauth_select_admin ON public.oauth_integrations AS PERMISSIVE FOR SELECT TO authenticated USING (is_platform_admin());
CREATE POLICY consent_audit_select_own ON public.data_consent_audit_log AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY privacy_deletion_select_own ON public.privacy_deletion_logs AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY free_sim_usage_select_self ON public.free_simulation_usage AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY free_sim_ledger_select_self ON public.free_simulation_ledger AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY background_news_jobs_select_admin ON public.background_news_jobs AS PERMISSIVE FOR SELECT TO authenticated USING (is_platform_admin());
CREATE POLICY notif_delivery_select_admin ON public.notification_delivery_records AS PERMISSIVE FOR SELECT TO authenticated USING (is_platform_admin());
CREATE POLICY legal_history_select_self_or_admin ON public.legal_consent_history AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY profiles_legacy_select_self_or_admin ON public.profiles AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = id) OR is_platform_admin()));
CREATE POLICY company_info_legacy_select_admin ON public.company_info AS PERMISSIVE FOR SELECT TO authenticated USING (is_platform_admin());
CREATE POLICY org_memberships_select_self_or_org_admin ON public.organization_memberships AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_org_admin(organization_id) OR is_platform_admin()));
CREATE POLICY dna_insert_owner ON public.business_dna_profiles AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY dna_select_owner_or_admin ON public.business_dna_profiles AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY dna_update_owner ON public.business_dna_profiles AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY simulation_steps_select_owner_or_admin ON public.simulation_steps AS PERMISSIVE FOR SELECT TO authenticated USING (((EXISTS ( SELECT 1
   FROM sessions s
  WHERE ((s.id = simulation_steps.session_id) AND (s.user_id = ( SELECT auth.uid() AS uid)) AND is_org_member(s.organization_id)))) OR is_platform_admin()));
CREATE POLICY agent_outputs_select_owner_or_admin ON public.agent_outputs AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY query_history_select_owner_or_admin ON public.query_history AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY intelligence_feeds_select_owner_or_admin ON public.intelligence_feeds AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY agent_knowledge_select_scoped ON public.agent_knowledge AS PERMISSIVE FOR SELECT TO authenticated USING ((((is_test = false) AND ((organization_id IS NULL) OR is_org_member(organization_id))) OR is_platform_admin()));
CREATE POLICY alerts_select_org_member ON public.alerts_notifications AS PERMISSIVE FOR SELECT TO authenticated USING ((is_org_member(organization_id) OR is_platform_admin()));
CREATE POLICY notifications_select_self_or_admin ON public.notifications AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY notif_prefs_select_self ON public.notification_preferences AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY competitor_intel_delete_org_member ON public.competitor_intelligence AS PERMISSIVE FOR DELETE TO authenticated USING ((is_org_member(organization_id) OR is_platform_admin()));
CREATE POLICY competitor_intel_insert_org_member ON public.competitor_intelligence AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((is_org_member(organization_id) AND ((user_id IS NULL) OR ((user_id)::text = (( SELECT auth.uid() AS uid))::text))));
CREATE POLICY competitor_intel_select_org_member ON public.competitor_intelligence AS PERMISSIVE FOR SELECT TO authenticated USING ((is_org_member(organization_id) OR is_platform_admin()));
CREATE POLICY competitor_intel_update_org_member ON public.competitor_intelligence AS PERMISSIVE FOR UPDATE TO authenticated USING ((is_org_member(organization_id) OR is_platform_admin())) WITH CHECK ((is_org_member(organization_id) OR is_platform_admin()));
CREATE POLICY legal_consent_select_self_or_admin ON public.legal_consent_records AS PERMISSIVE FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR is_platform_admin()));
CREATE POLICY sessions_select_owner_or_admin ON public.sessions AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY news_articles_select_verified_or_admin ON public.news_articles AS PERMISSIVE FOR SELECT TO authenticated USING (((is_verified = true) OR is_platform_admin()));
CREATE POLICY data_source_configs_select_org_member ON public.data_source_configs AS PERMISSIVE FOR SELECT TO authenticated USING ((is_org_member(organization_id) OR is_platform_admin()));
CREATE POLICY uploaded_files_delete_org_member ON public.uploaded_files AS PERMISSIVE FOR DELETE TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY uploaded_files_insert_org_member ON public.uploaded_files AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)));
CREATE POLICY uploaded_files_select_org_member ON public.uploaded_files AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY consent_select_own ON public.data_consent_preferences AS PERMISSIVE FOR SELECT TO authenticated USING ((((( SELECT auth.uid() AS uid) = user_id) AND is_org_member(organization_id)) OR is_platform_admin()));
CREATE POLICY enterprise_connectors_delete_owner_or_admin ON public.enterprise_connectors AS PERMISSIVE FOR DELETE TO authenticated USING ((((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = enterprise_connectors.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin()));
CREATE POLICY enterprise_connectors_insert_org ON public.enterprise_connectors AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = enterprise_connectors.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))));
CREATE POLICY enterprise_connectors_select_org ON public.enterprise_connectors AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = enterprise_connectors.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));
CREATE POLICY enterprise_connectors_update_owner_or_admin ON public.enterprise_connectors AS PERMISSIVE FOR UPDATE TO authenticated USING ((((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = enterprise_connectors.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin())) WITH CHECK ((((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = enterprise_connectors.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin()));
CREATE POLICY enterprise_audit_select_org ON public.enterprise_connector_audit_log AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = enterprise_connector_audit_log.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));
CREATE POLICY ingested_documents_delete_owner_or_admin ON public.ingested_documents AS PERMISSIVE FOR DELETE TO authenticated USING ((((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = ingested_documents.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin()));
CREATE POLICY ingested_documents_insert_org ON public.ingested_documents AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = ingested_documents.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))));
CREATE POLICY ingested_documents_select_org ON public.ingested_documents AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = ingested_documents.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));
CREATE POLICY ingested_documents_update_owner_or_admin ON public.ingested_documents AS PERMISSIVE FOR UPDATE TO authenticated USING ((((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = ingested_documents.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin())) WITH CHECK ((((owner_user_id = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = ingested_documents.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin()));
CREATE POLICY document_chunks_delete_owner_or_admin ON public.document_chunks AS PERMISSIVE FOR DELETE TO authenticated USING ((((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = document_chunks.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))) AND (EXISTS ( SELECT 1
   FROM ingested_documents d
  WHERE ((d.id = document_chunks.document_id) AND (d.organization_id = document_chunks.organization_id) AND (d.owner_user_id = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin()));
CREATE POLICY document_chunks_insert_owner_or_admin ON public.document_chunks AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = document_chunks.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))) AND (EXISTS ( SELECT 1
   FROM ingested_documents d
  WHERE ((d.id = document_chunks.document_id) AND (d.organization_id = document_chunks.organization_id) AND ((d.owner_user_id = (( SELECT auth.uid() AS uid))::text) OR is_platform_admin()))))));
CREATE POLICY document_chunks_select_org ON public.document_chunks AS PERMISSIVE FOR SELECT TO authenticated USING (((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = document_chunks.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))) AND (EXISTS ( SELECT 1
   FROM ingested_documents d
  WHERE ((d.id = document_chunks.document_id) AND (d.organization_id = document_chunks.organization_id))))));
CREATE POLICY document_chunks_update_owner_or_admin ON public.document_chunks AS PERMISSIVE FOR UPDATE TO authenticated USING ((((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = document_chunks.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))) AND (EXISTS ( SELECT 1
   FROM ingested_documents d
  WHERE ((d.id = document_chunks.document_id) AND (d.organization_id = document_chunks.organization_id) AND (d.owner_user_id = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin())) WITH CHECK ((((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = document_chunks.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))) AND (EXISTS ( SELECT 1
   FROM ingested_documents d
  WHERE ((d.id = document_chunks.document_id) AND (d.organization_id = document_chunks.organization_id) AND (d.owner_user_id = (( SELECT auth.uid() AS uid))::text))))) OR is_platform_admin()));
CREATE POLICY document_audit_select_org ON public.document_ingestion_audit_log AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = document_ingestion_audit_log.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));
CREATE POLICY market_events_select_auth ON public.market_events AS PERMISSIVE FOR SELECT TO authenticated USING (((organization_id IS NULL) OR (EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = market_events.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text))))));
CREATE POLICY market_news_select_auth ON public.market_news_items AS PERMISSIVE FOR SELECT TO authenticated USING (true);
CREATE POLICY market_event_sims_org ON public.market_event_simulations AS PERMISSIVE FOR ALL TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = market_event_simulations.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));
CREATE POLICY market_weak_signals_org ON public.market_weak_signals AS PERMISSIVE FOR ALL TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = market_weak_signals.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));
CREATE POLICY competitor_forecasts_org ON public.competitor_forecasts AS PERMISSIVE FOR ALL TO authenticated USING ((EXISTS ( SELECT 1
   FROM organization_memberships m
  WHERE ((m.organization_id = competitor_forecasts.organization_id) AND ((m.user_id)::text = (( SELECT auth.uid() AS uid))::text)))));