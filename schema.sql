-- =====================================================================
-- МультиПлан — схема базы данных (Supabase / PostgreSQL)
-- Как применить: Supabase → SQL Editor → New query → вставить весь файл → Run
-- Скрипт можно запускать повторно: он ничего не ломает.
-- =====================================================================

-- 1. Работы пользователя (работодатели / клиенты)
create table if not exists public.jobs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (char_length(trim(name)) between 1 and 40),
  color       text not null default '#4f7cff',
  is_demo     boolean not null default false,          -- учебная (демо) запись
  created_at  timestamptz not null default now()
);

-- 2. Задачи
create table if not exists public.tasks (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  job_id             uuid not null references public.jobs(id) on delete cascade,
  title              text not null check (char_length(trim(title)) between 1 and 120),
  deadline           date not null,                      -- срок сдачи
  plan_date          date not null,                      -- в какой день делаю
  hours              numeric(4,1) not null check (hours > 0 and hours <= 24),
  done               boolean not null default false,
  is_demo            boolean not null default false,     -- учебная (демо) запись
  client_request_id  uuid unique,                        -- защита от двойного нажатия
  created_at         timestamptz not null default now(),
  constraint plan_before_deadline check (plan_date <= deadline)
);

-- 3. События (для панели метрик)
create table if not exists public.events (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null,                             -- session_start, task_created, ...
  props       jsonb not null default '{}'::jsonb,
  is_demo     boolean not null default false,
  created_at  timestamptz not null default now()
);

-- 1а. Карточка работы (добавлено 6 декабря 2026): заметки и оплата.
--     Если база уже создана по старой версии файла — достаточно выполнить только этот блок.
--     Зарплату видит только хозяин работы (RLS ниже), в панель метрик она не попадает.
alter table public.jobs add column if not exists notes      text check (char_length(notes) <= 1000);
alter table public.jobs add column if not exists pay_type   text check (pay_type in ('month', 'hour', 'project'));
alter table public.jobs add column if not exists pay_amount numeric(12,2)
  check (pay_amount >= 0 and pay_amount <= 100000000);
notify pgrst, 'reload schema';   -- чтобы REST API Supabase сразу увидел новые колонки

-- 1б. Оплата «за результат» (добавлено 6 декабря 2026): сумма пишется у каждой задачи.
--     Если блок 1а уже выполняли — выполните только этот блок. Повторный запуск ничего не ломает.
alter table public.jobs drop constraint if exists jobs_pay_type_check;
alter table public.jobs add constraint jobs_pay_type_check
  check (pay_type in ('month', 'hour', 'project'));        -- оклад / ставка за час / за результат
alter table public.tasks add column if not exists price numeric(12,2)
  check (price >= 0 and price <= 100000000);               -- оплата за задачу (у работ «за результат»)
notify pgrst, 'reload schema';

create index if not exists tasks_user_plan_idx on public.tasks (user_id, plan_date);
create index if not exists events_name_idx     on public.events (name, created_at);

-- ---------------------------------------------------------------------
-- Права доступа (Row Level Security): каждый видит и меняет только своё
-- ---------------------------------------------------------------------
alter table public.jobs   enable row level security;
alter table public.tasks  enable row level security;
alter table public.events enable row level security;

drop policy if exists "jobs: own rows"   on public.jobs;
drop policy if exists "tasks: own rows"  on public.tasks;
drop policy if exists "events: insert own" on public.events;
drop policy if exists "events: read own"   on public.events;

create policy "jobs: own rows" on public.jobs
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- задачу можно привязать только к СВОЕЙ работе
create policy "tasks: own rows" on public.tasks
  for all using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.jobs j where j.id = job_id and j.user_id = auth.uid())
  );

create policy "events: insert own" on public.events
  for insert with check (user_id = auth.uid());
create policy "events: read own" on public.events
  for select using (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- Права на сами таблицы (GRANT) — это уровень ниже, чем RLS.
-- RLS решает, КАКИЕ СТРОКИ видно; GRANT решает, можно ли вообще трогать таблицу.
-- Без этих строк даже залогиненный пользователь получает
-- "permission denied for table tasks". Роль anon к таблицам не допускаем
-- совсем: панели метрик хватает функции get_metrics ниже.
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.jobs   to authenticated;
grant select, insert, update, delete on public.tasks  to authenticated;
grant select, insert                 on public.events to authenticated;

-- ---------------------------------------------------------------------
-- Панель метрик: агрегаты по всем пользователям, без личных данных.
-- Доступна по ссылке без входа (только числа).
-- ---------------------------------------------------------------------
create or replace function public.get_metrics(include_demo boolean default false)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with t as (select * from tasks  where include_demo or not is_demo),
       e as (select * from events where include_demo or not is_demo),
       day_load as (
         select user_id, plan_date, sum(hours) as h
         from t where not done group by user_id, plan_date
       ),
       conflicts as (
         select user_id, deadline
         from t where not done
         group by user_id, deadline
         having count(distinct job_id) >= 2
       )
  select jsonb_build_object(
    'users_total',        (select count(distinct user_id) from e),
    'active_users_7d',    (select count(distinct user_id) from e
                             where name = 'session_start' and created_at > now() - interval '7 days'),
    'tasks_created',      (select count(*) from e where name = 'task_created'),
    'tasks_in_db',        (select count(*) from t),
    'tasks_done',         (select count(*) from t where done),
    'done_rate',          (select round(100.0 * count(*) filter (where done) / nullif(count(*), 0), 1) from t),
    'overloaded_days',    (select count(*) from day_load where h > 8),
    'deadline_conflicts', (select count(*) from conflicts),
    'validation_errors',  (select count(*) from e where name = 'validation_error'),
    'save_failures',      (select count(*) from e where name = 'save_failed'),
    'error_rate',         (select round(100.0 * count(*) filter (where name = 'validation_error')
                                   / nullif(count(*) filter (where name in ('validation_error','task_created')), 0), 1)
                           from e),
    'events_by_name',     (select coalesce(jsonb_object_agg(name, c), '{}'::jsonb)
                           from (select name, count(*) c from e group by name) x),
    'generated_at',       now()
  );
$$;

revoke all on function public.get_metrics(boolean) from public;
grant execute on function public.get_metrics(boolean) to anon, authenticated;
