// データベースの作り（PostgreSQL）。番号順に1回だけ流す。すでに入っている番号は飛ばす。
// 列を足すときは、新しい番号の移行を足す（前の移行は書きかえない）。
export const MIGRATIONS = [
  {
    id: 1,
    name: 'init',
    sql: `
create table if not exists users (
  id bigserial primary key,
  email text not null unique,
  name text not null,
  role text not null check (role in ('owner','admin','supervisor','viewer')),
  pass_hash text not null,
  totp_secret text,
  totp_pending text,
  disabled boolean not null default false,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists sessions (
  id text primary key,
  kind text not null check (kind in ('console','agent','device')),
  user_id bigint references users(id) on delete cascade,
  agent_id bigint,
  device_id bigint,
  label text,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  last_seen_at timestamptz,
  ip text,
  ua text,
  revoked boolean not null default false
);
create index if not exists sessions_agent on sessions(agent_id) where kind = 'agent';
create index if not exists sessions_device on sessions(device_id) where kind = 'device';

create table if not exists agents (
  id bigserial primary key,
  name text not null,
  pin text,
  email text,
  team text,
  status text not null default 'active' check (status in ('active','retired')),
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create unique index if not exists agents_pin on agents(pin) where pin is not null and status = 'active';

create table if not exists link_codes (
  code_hash text primary key,
  purpose text not null check (purpose in ('agent','device')),
  agent_id bigint not null references agents(id) on delete cascade,
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  attempts int not null default 0
);

create table if not exists devices (
  id bigserial primary key,
  agent_id bigint references agents(id) on delete set null,
  name text,
  model text,
  os text,
  app_version text,
  app_version_code int,
  sims jsonb not null default '[]'::jsonb,
  default_slot int,
  online boolean not null default false,
  last_seen_at timestamptz,
  battery int,
  charging boolean,
  signal int,
  network text,
  perms jsonb not null default '{}'::jsonb,
  rec jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  busy_call_id bigint,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists calls (
  id bigserial primary key,
  uid text not null unique,
  direction text not null default 'out' check (direction in ('out','in')),
  agent_id bigint references agents(id) on delete set null,
  device_id bigint references devices(id) on delete set null,
  to_number text,
  from_number text,
  sim_slot int,
  line_number text,
  lead jsonb not null default '{}'::jsonb,
  project text,
  pref text,
  region text,
  number_kind text,
  state text not null,
  requested_at timestamptz not null default now(),
  sent_at timestamptz,
  dial_at timestamptz,
  offhook_at timestamptz,
  ended_at timestamptz,
  ring_sec int,
  talk_sec int,
  answered boolean,
  end_reason text,
  disposition text,
  disposition_label text,
  memo text,
  disposed_at timestamptz,
  acw_sec int,
  source text,
  client_ref text,
  auto boolean not null default false,
  recording_id bigint,
  meta jsonb not null default '{}'::jsonb
);
create index if not exists calls_req on calls(requested_at desc);
create index if not exists calls_agent on calls(agent_id, requested_at desc);
create index if not exists calls_num on calls(to_number, requested_at desc);
create index if not exists calls_from on calls(from_number, requested_at desc);
create index if not exists calls_device on calls(device_id, requested_at desc);
create index if not exists calls_client_ref on calls(client_ref);

create table if not exists call_events (
  id bigserial primary key,
  call_id bigint not null references calls(id) on delete cascade,
  at timestamptz not null default now(),
  type text not null,
  data jsonb not null default '{}'::jsonb
);
create index if not exists call_events_call on call_events(call_id, id);

create table if not exists commands (
  id bigserial primary key,
  uid text not null unique,
  device_id bigint not null references devices(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  delivered_at timestamptz,
  acked_at timestamptz,
  result jsonb
);
create index if not exists commands_pending on commands(device_id) where acked_at is null;

create table if not exists recordings (
  id bigserial primary key,
  uid text not null unique,
  call_id bigint references calls(id) on delete set null,
  agent_id bigint references agents(id) on delete set null,
  device_id bigint references devices(id) on delete set null,
  file_name text,
  size bigint not null default 0,
  mime text,
  sha256 text,
  storage_key text,
  recorded_at timestamptz,
  created_at timestamptz not null default now(),
  gas_status text,
  gas_message text,
  gas_at timestamptz,
  ai_status text,
  ai jsonb,
  ai_at timestamptz,
  deleted_at timestamptz
);
create index if not exists recordings_call on recordings(call_id);
create unique index if not exists recordings_dedupe on recordings(device_id, file_name, size) where deleted_at is null;

create table if not exists sms (
  id bigserial primary key,
  uid text not null unique,
  agent_id bigint references agents(id) on delete set null,
  device_id bigint references devices(id) on delete set null,
  call_id bigint references calls(id) on delete set null,
  to_number text not null,
  body text not null,
  template text,
  status text not null default 'queued',
  error text,
  sim_slot int,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  delivered_at timestamptz
);

create table if not exists dnc (
  phone text primary key,
  reason text,
  created_at timestamptz not null default now(),
  created_by text
);

create table if not exists settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text,
  action text not null,
  target text,
  detail jsonb not null default '{}'::jsonb,
  ip text
);
create index if not exists audit_at on audit(at desc);

create table if not exists jobs (
  id bigserial primary key,
  kind text not null,
  ref text,
  payload jsonb not null default '{}'::jsonb,
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  last_error text,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists jobs_due on jobs(next_at) where done_at is null;

create table if not exists app_releases (
  id bigserial primary key,
  version_code int not null,
  version_name text not null,
  size bigint not null,
  sha256 text not null,
  storage_key text not null,
  notes text,
  source text,
  created_at timestamptz not null default now()
);
`,
  },
  {
    id: 2,
    name: 'agent-status-and-presence',
    sql: `
alter table agents add column if not exists presence text not null default 'offline';
alter table agents add column if not exists presence_at timestamptz;
alter table agents add column if not exists presence_note text;
create table if not exists presence_log (
  id bigserial primary key,
  agent_id bigint not null references agents(id) on delete cascade,
  at timestamptz not null default now(),
  state text not null
);
create index if not exists presence_log_agent on presence_log(agent_id, at desc);
`,
  },
  {
    id: 3,
    name: 'recording-archive-pc',
    sql: `
create table if not exists archivers (
  id bigserial primary key,
  name text not null,
  token_hash text not null unique,
  created_by text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  last_ip text,
  status jsonb not null default '{}'::jsonb,
  revoked boolean not null default false
);
create table if not exists archive_codes (
  code_hash text primary key,
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  attempts int not null default 0
);
alter table recordings add column if not exists archived_at timestamptz;
alter table recordings add column if not exists archive_path text;
alter table recordings add column if not exists archiver_id bigint;
create index if not exists recordings_unarchived on recordings(id) where archived_at is null and deleted_at is null;
`,
  },
];
