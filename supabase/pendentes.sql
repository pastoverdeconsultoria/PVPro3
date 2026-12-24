-- SQL pendente: rode este arquivo inteiro uma vez no SQL Editor do Supabase.
-- Contém:
--   supabase/migrations/20261223120000_acesso_e_diagnostico.sql
--   (acesso, link do caderno em tabela própria, limites de data e peso, diagnóstico)
-- Os cinco arquivos anteriores já foram aplicados (conferido em 23 dez 2026).
--
-- No fim aparece uma linha com "Banco pronto". Se der erro no meio, nada é gravado.

-- pvpro3 · acesso, link do caderno em tabela própria e diagnóstico das pastagens
--
-- Como aplicar: Supabase → SQL Editor → colar este arquivo inteiro → Run.
-- Rodar UMA vez, depois dos arquivos anteriores. Nenhum dado é apagado. Rodar de
-- novo dá erro de "already exists" e não estraga nada.
--
--   * Acesso: vale sempre a última decisão do dono da fazenda. Dar ou tirar o
--     acesso encerra o convite que estiver aberto para o mesmo e-mail.
--   * Link do caderno da equipe: vai para uma tabela própria (`farm_links`), que
--     só quem tem acesso completo lê. O link que a equipe já usa continua
--     valendo. Ele muda sozinho quando alguém perde o acesso completo.
--   * Chuva: quem tem "leitura + campo" mexe só nas leituras que ele mesmo fez.
--   * Data e peso fora do possível são recusados na gravação.
--   * Diagnóstico das pastagens: tabela nova, com data, para comparar no tempo e
--     cruzar com a lotação.

-- ---------------------------------------------------------------------------
-- Link do caderno
-- ---------------------------------------------------------------------------

create table public.farm_links (
  farm_id uuid primary key references public.farms (id),
  token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  -- Link que já existia antes desta tabela.
  inherited boolean not null default false,
  changed_at timestamptz not null default now()
);

alter table public.farm_links enable row level security;
revoke all on public.farm_links from anon, authenticated;
grant select on public.farm_links to authenticated;
create policy farm_links_select on public.farm_links
  for select to authenticated using (public.is_farm_editor(farm_id));

-- O link que a equipe já usa passa para a tabela nova sem mudar.
insert into public.farm_links (farm_id, token, inherited)
select f.id, f.share_token, true from public.farms f where f.share_token is not null;

-- A coluna antiga fica vazia. Ela não é removida porque a versão anterior do app,
-- ainda guardada em algum celular, lê essa coluna para listar as fazendas.
alter table public.farms alter column share_token drop not null;
alter table public.farms alter column share_token drop default;
update public.farms set share_token = null where share_token is not null;

-- Toda fazenda nova já nasce com link.
create function public.farms_new_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.farm_links (farm_id) values (new.id) on conflict (farm_id) do nothing;
  return null;
end;
$$;

create trigger farms_new_link
after insert on public.farms
for each row execute function public.farms_new_link();

-- Troca o link. Uso interno: a permissão é conferida por quem chama.
create function public.renew_farm_link(p_farm uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  insert into public.farm_links (farm_id) values (p_farm)
  on conflict (farm_id) do update set token = default, inherited = false, changed_at = now()
  returning token;
$$;

revoke all on function public.farms_new_link() from public, anon, authenticated;
revoke all on function public.renew_farm_link(uuid) from public, anon, authenticated;

create or replace function public.rotate_share_token(p_farm uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_farm_editor(p_farm) then
    raise exception 'Sua conta não pode trocar o link do caderno.' using errcode = '42501';
  end if;
  return public.renew_farm_link(p_farm);
end;
$$;

-- As duas funções do link público, iguais às de antes, agora procurando o link na
-- tabela nova.
create or replace function public.notebook_context(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_farm public.farms;
begin
  if p_token is null or length(p_token) < 32 then
    return null;
  end if;
  select f.* into v_farm
  from public.farm_links k join public.farms f on f.id = k.farm_id
  where k.token = p_token and f.deleted_at is null;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'farm_name', v_farm.name,
    'paddocks', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'name', p.name,
          'outline', (
            select jsonb_agg(r.pt order by r.ord)
            from jsonb_array_elements(p.geom -> 'coordinates' -> 0) with ordinality as r (pt, ord)
            where (r.ord - 1) % greatest(1, ceil(jsonb_array_length(p.geom -> 'coordinates' -> 0) / 40.0)::integer) = 0
          )
        )
        order by p.sort, p.name
      )
      from public.paddocks p where p.farm_id = v_farm.id and p.deleted_at is null
    ), '[]'::jsonb),
    'lots', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', l.id, 'name', l.name, 'heads', h.heads, 'paddock_id', coalesce(pend.paddock_id, loc.paddock_id))
        order by l.name
      )
      from public.lots l
      cross join lateral (
        select coalesce(sum(case
          when e.type in ('inicio', 'animais_entrada', 'transf_in') then e.heads
          when e.type in ('animais_saida', 'transf_out') then -e.heads
          else 0 end), 0)::integer as heads
        from public.lot_events e where e.lot_id = l.id and e.deleted_at is null
      ) h
      left join lateral (
        select case when e.type = 'piquete_entrada' then e.paddock_id end as paddock_id
        from public.lot_events e
        where e.lot_id = l.id and e.deleted_at is null and e.type in ('piquete_entrada', 'piquete_saida')
        order by e.event_date desc, e.seq desc
        limit 1
      ) loc on true
      left join lateral (
        select r.to_paddock_id as paddock_id
        from public.field_reports r
        where r.lot_id = l.id and r.kind = 'mudanca' and r.status = 'novo' and r.deleted_at is null
        order by r.report_date desc, r.created_at desc
        limit 1
      ) pend on true
      where l.farm_id = v_farm.id and l.deleted_at is null and h.heads > 0
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.submit_field_report(p_token text, p_report jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_farm uuid;
  v_id uuid := (p_report ->> 'id')::uuid;
  v_kind text := p_report ->> 'kind';
  -- Sem data informada, vale o dia em que o relato foi feito; na falta dele, o dia do envio.
  v_today date := (now() at time zone 'America/Bahia')::date;
  v_device timestamptz := (p_report ->> 'device_created_at')::timestamptz;
  v_date date := coalesce(
    (p_report ->> 'report_date')::date,
    (v_device at time zone 'America/Bahia')::date,
    v_today
  );
  v_pending integer;
begin
  select f.id into v_farm
  from public.farm_links k join public.farms f on f.id = k.farm_id
  where p_token is not null and length(p_token) >= 32 and k.token = p_token and f.deleted_at is null;
  if v_farm is null then
    raise exception 'Este link do caderno não vale mais. Peça o link novo.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'Relato sem id.' using errcode = '22023';
  end if;
  if v_kind is null or v_kind not in ('chuva', 'mudanca') then
    raise exception 'Tipo de relato inválido.' using errcode = '22023';
  end if;
  -- Um dia de folga para fuso; relato muito antigo é erro de digitação.
  if v_date > v_today + 1 then
    raise exception 'A data não pode ser depois de hoje.' using errcode = '22023';
  end if;
  if v_date < v_today - 120 then
    raise exception 'Data antiga demais para o caderno. Avise o consultor.' using errcode = '22023';
  end if;

  if exists (select 1 from public.field_reports r where r.id = v_id) then
    return 'ja_recebido';
  end if;

  -- Trava contra enxurrada se o link vazar.
  select count(*) into v_pending from public.field_reports r where r.farm_id = v_farm and r.status = 'novo' and r.deleted_at is null;
  if v_pending >= 500 then
    raise exception 'O caderno está cheio. Avise o consultor.' using errcode = '53400';
  end if;

  if v_kind = 'mudanca' then
    if not exists (select 1 from public.lots l where l.id = (p_report ->> 'lot_id')::uuid and l.farm_id = v_farm and l.deleted_at is null) then
      raise exception 'Lote não encontrado. Atualize a página.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.paddocks p where p.id = (p_report ->> 'to_paddock_id')::uuid and p.farm_id = v_farm and p.deleted_at is null) then
      raise exception 'Piquete não encontrado. Atualize a página.' using errcode = '22023';
    end if;
  elsif not (coalesce((p_report ->> 'mm')::numeric, -1) between 0 and 500) then
    raise exception 'Chuva: informe os milímetros, de 0 a 500.' using errcode = '22023';
  end if;

  insert into public.field_reports (id, farm_id, kind, report_date, mm, lot_id, to_paddock_id, reporter, note, device_created_at)
  values (
    v_id,
    v_farm,
    v_kind,
    v_date,
    case when v_kind = 'chuva' then (p_report ->> 'mm')::numeric end,
    case when v_kind = 'mudanca' then (p_report ->> 'lot_id')::uuid end,
    case when v_kind = 'mudanca' then (p_report ->> 'to_paddock_id')::uuid end,
    nullif(left(btrim(p_report ->> 'reporter'), 60), ''),
    nullif(left(btrim(p_report ->> 'note'), 500), ''),
    v_device
  );
  return 'ok';
end;
$$;

-- ---------------------------------------------------------------------------
-- Dar e tirar acesso
-- ---------------------------------------------------------------------------

create or replace function public.add_farm_member(p_farm uuid, p_email text, p_role text default 'viewer')
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_role text := coalesce(p_role, 'viewer');
  v_user uuid;
  v_before text;
begin
  if not public.is_farm_owner(p_farm) then
    raise exception 'Só o dono da fazenda dá acesso a outra conta.' using errcode = '42501';
  end if;
  if v_role not in ('member', 'viewer') then
    raise exception 'Tipo de acesso inválido.' using errcode = '22023';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'E-mail inválido.' using errcode = '22023';
  end if;
  select u.id into v_user from auth.users u where lower(u.email) = v_email limit 1;
  if v_user is not null then
    select m.role into v_before from public.farm_members m
    where m.farm_id = p_farm and m.user_id = v_user and m.removed_at is null
    for update;

    insert into public.farm_members (farm_id, user_id, role) values (p_farm, v_user, v_role)
    on conflict (farm_id, user_id) do update
      set removed_at = null,
          role = case
            when public.farm_members.role = 'owner' and public.farm_members.removed_at is null then 'owner'
            else excluded.role
          end;

    -- O acesso acabou de ser decidido: convite aberto do mesmo e-mail não vale mais.
    update public.farm_invites set revoked_at = now()
    where farm_id = p_farm and email = v_email and accepted_at is null and revoked_at is null;

    if v_before = 'member' and v_role = 'viewer' then
      perform public.renew_farm_link(p_farm);
    end if;
    return 'member';
  end if;
  insert into public.farm_invites (farm_id, email, invited_by, role) values (p_farm, v_email, auth.uid(), v_role)
  on conflict (farm_id, email) where accepted_at is null and revoked_at is null do update set role = excluded.role;
  return 'invited';
end;
$$;

create or replace function public.set_farm_member_role(p_farm uuid, p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before text;
begin
  if not public.is_farm_owner(p_farm) then
    raise exception 'Só o dono da fazenda muda o tipo de acesso.' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('member', 'viewer') then
    raise exception 'Tipo de acesso inválido.' using errcode = '22023';
  end if;
  if p_user = auth.uid() then
    raise exception 'Você não pode mudar o próprio acesso.' using errcode = '22023';
  end if;
  select m.role into v_before from public.farm_members m
  where m.farm_id = p_farm and m.user_id = p_user and m.removed_at is null and m.role <> 'owner'
  for update;
  update public.farm_members set role = p_role
  where farm_id = p_farm and user_id = p_user and removed_at is null and role <> 'owner';
  -- Deixou de ter acesso completo: o link do caderno muda.
  if v_before = 'member' and p_role = 'viewer' then
    perform public.renew_farm_link(p_farm);
  end if;
end;
$$;

create or replace function public.remove_farm_member(p_farm uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  if not public.is_farm_owner(p_farm) then
    raise exception 'Só o dono da fazenda tira o acesso de outra conta.' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'Você não pode tirar o próprio acesso.' using errcode = '22023';
  end if;
  update public.farm_members m set removed_at = now()
  where m.farm_id = p_farm and m.user_id = p_user and m.removed_at is null
  returning m.role into v_role;

  update public.farm_invites i set revoked_at = now()
  from auth.users u
  where u.id = p_user and i.farm_id = p_farm and i.email = lower(btrim(u.email))
    and i.accepted_at is null and i.revoked_at is null;

  -- O link muda se a pessoa podia conhecê-lo: tinha acesso completo, ou o link é
  -- do tempo em que ele aparecia para todos.
  if v_role in ('owner', 'member') or (v_role is not null and exists (
    select 1 from public.farm_links k where k.farm_id = p_farm and k.inherited
  )) then
    perform public.renew_farm_link(p_farm);
  end if;
end;
$$;

-- Convite só abre fazenda para quem ainda não tem vínculo com ela. Quem já tem,
-- ou já teve e perdeu, depende da decisão do dono, não do convite.
create or replace function public.claim_farm_invites()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_n integer;
begin
  if v_uid is null then
    return 0;
  end if;
  select lower(btrim(u.email)) into v_email
  from auth.users u
  where u.id = v_uid and u.email_confirmed_at is not null;
  if v_email is null then
    return 0;
  end if;

  with opened as (
    update public.farm_invites i set accepted_at = now()
    where i.email = v_email and i.accepted_at is null and i.revoked_at is null
    returning i.farm_id, i.role
  )
  insert into public.farm_members (farm_id, user_id, role)
  select distinct on (o.farm_id) o.farm_id, v_uid, o.role from opened o
  on conflict (farm_id, user_id) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Convites abertos de quem já tem, ou já teve, vínculo com a fazenda.
update public.farm_invites i set revoked_at = now()
where i.accepted_at is null and i.revoked_at is null
  and exists (
    select 1 from public.farm_members m join auth.users u on u.id = m.user_id
    where m.farm_id = i.farm_id and lower(btrim(u.email)) = i.email
  );

-- ---------------------------------------------------------------------------
-- Chuva
-- ---------------------------------------------------------------------------

alter policy rain_records_update on public.rain_records
  using (public.is_farm_editor(farm_id) or (public.is_farm_member(farm_id) and author = auth.uid()))
  with check (public.is_farm_editor(farm_id) or (public.is_farm_member(farm_id) and author = auth.uid()));

create or replace function public.record_rain(p_rain jsonb, p_replace boolean default false, p_report uuid default null)
returns public.rain_records
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid := (p_rain ->> 'id')::uuid;
  v_farm uuid := (p_rain ->> 'farm_id')::uuid;
  v_date date := (p_rain ->> 'rain_date')::date;
  v_row public.rain_records;
begin
  -- Reenvio da mesma leitura (a resposta se perdeu no sinal fraco): devolve a gravada.
  select * into v_row from public.rain_records r where r.id = v_id and r.farm_id = v_farm;
  if found then
    return v_row;
  end if;

  if p_report is not null then
    update public.field_reports set status = 'lancado'
    where id = p_report and farm_id = v_farm and kind = 'chuva' and status = 'novo' and deleted_at is null;
    if not found then
      raise exception 'Esse relato já foi lançado ou descartado.' using errcode = '22023';
    end if;
  end if;

  if p_replace then
    if not public.is_farm_editor(v_farm) and exists (
      select 1 from public.rain_records r
      where r.farm_id = v_farm and r.rain_date = v_date and r.deleted_at is null and r.author is distinct from auth.uid()
    ) then
      raise exception 'Nesse dia já há chuva anotada por outra pessoa. Some a sua leitura ou peça ao consultor para corrigir.' using errcode = '22023';
    end if;
    update public.rain_records set deleted_at = now()
    where farm_id = v_farm and rain_date = v_date and deleted_at is null;
  end if;

  insert into public.rain_records (id, farm_id, rain_date, mm, note, report_id)
  values (
    v_id,
    v_farm,
    v_date,
    (p_rain ->> 'mm')::numeric,
    nullif(btrim(p_rain ->> 'note'), ''),
    p_report
  )
  on conflict (id) do nothing
  returning * into v_row;
  if not found then
    -- Dois envios da mesma leitura chegaram juntos: vale o primeiro.
    select * into v_row from public.rain_records r where r.id = v_id and r.farm_id = v_farm;
    if not found then
      raise exception 'Não deu para registrar a chuva. Tente de novo.' using errcode = '22023';
    end if;
  end if;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Limites de data e de peso (só para o que chega agora; o que já existe fica)
-- ---------------------------------------------------------------------------

-- Do ano 2000 até amanhã: um dia de folga para o fuso do aparelho.
create function public.check_record_date(p_date date)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_date < date '2000-01-01' then
    raise exception 'Data antiga demais. Confira o ano.' using errcode = '22023';
  end if;
  if p_date > (now() at time zone 'America/Bahia')::date + 1 then
    raise exception 'A data não pode ser depois de hoje.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.check_record_date(date) from public, anon, authenticated;

create or replace function public.lot_events_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_record_date(new.event_date);
  if new.weight_kg > 1500 then
    raise exception 'Peso acima de 1.500 kg por cabeça. Confira o valor.' using errcode = '22023';
  end if;
  new.seq := nextval('public.lot_events_seq');
  new.author := auth.uid();
  new.created_at := now();
  new.deleted_at := null;
  return new;
end;
$$;

create or replace function public.rain_records_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_record_date(new.rain_date);
  new.author := auth.uid();
  new.created_at := now();
  new.deleted_at := null;
  return new;
end;
$$;

create or replace function public.fertilizations_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_record_date(new.applied_on);
  new.author := auth.uid();
  new.created_at := now();
  new.deleted_at := null;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Diagnóstico das pastagens
-- ---------------------------------------------------------------------------

-- Uma linha por piquete e por visita, vinda da cópia do aplicativo de diagnóstico.
-- Nada é sobrescrito: é a sequência no tempo que mostra se o pasto melhorou.
create table public.paddock_diagnoses (
  id uuid primary key,
  farm_id uuid not null references public.farms (id),
  paddock_id uuid not null,
  diagnosed_on date not null,
  -- Momento exato da anotação no campo. É por ele que a mesma cópia, aberta duas
  -- vezes, não entra repetida.
  diagnosed_at timestamptz not null check (isfinite(diagnosed_at)),
  condition text check (condition in ('degradado', 'muito_falhado', 'falhas_pontuais', 'bem_formado')),
  species text check (length(species) <= 120),
  -- Plantas daninhas: folha larga, arbustivas, capim-cabeça ("cabeca"), capim-capeta e tiririca.
  broadleaf text check (broadleaf in ('ausente', 'moderado', 'importante', 'muito_infestado')),
  shrubs text check (shrubs in ('ausente', 'moderado', 'importante', 'muito_infestado')),
  cabeca text check (cabeca in ('ausente', 'moderado', 'importante', 'muito_infestado')),
  capeta text check (capeta in ('ausente', 'moderado', 'importante', 'muito_infestado')),
  tiririca text check (tiririca in ('ausente', 'moderado', 'importante', 'muito_infestado')),
  note text check (length(note) <= 2000),
  -- Onde a pessoa estava ao anotar.
  lat double precision check (lat between -90 and 90),
  lon double precision check (lon between -180 and 180),
  author uuid,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (paddock_id, farm_id) references public.paddocks (id, farm_id)
);
create unique index paddock_diagnoses_once on public.paddock_diagnoses (paddock_id, diagnosed_at)
  where deleted_at is null;
create index paddock_diagnoses_farm_idx on public.paddock_diagnoses (farm_id, diagnosed_on, id);

create function public.paddock_diagnoses_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_record_date(new.diagnosed_on);
  new.author := auth.uid();
  new.created_at := now();
  new.deleted_at := null;
  return new;
end;
$$;

create trigger paddock_diagnoses_before_insert
before insert on public.paddock_diagnoses
for each row execute function public.paddock_diagnoses_before_insert();

alter table public.paddock_diagnoses enable row level security;

create policy paddock_diagnoses_select on public.paddock_diagnoses
  for select to authenticated using (public.is_farm_member(farm_id));
create policy paddock_diagnoses_insert on public.paddock_diagnoses
  for insert to authenticated with check (public.is_farm_editor(farm_id));
create policy paddock_diagnoses_update on public.paddock_diagnoses
  for update to authenticated using (public.is_farm_editor(farm_id)) with check (public.is_farm_editor(farm_id));

revoke all on public.paddock_diagnoses from anon, authenticated;
grant select, insert on public.paddock_diagnoses to authenticated;
grant update (deleted_at) on public.paddock_diagnoses to authenticated;

-- Grava uma cópia inteira de uma vez, tudo ou nada. Diagnóstico que já está no
-- banco (mesmo piquete, mesmo momento) é ignorado. Devolve quantos entraram.
-- Roda com a permissão de quem chama: as regras de acesso valem.
create function public.record_diagnoses(p_farm uuid, p_diagnoses jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_n integer;
begin
  if jsonb_typeof(p_diagnoses) is distinct from 'array' then
    raise exception 'Lista de diagnósticos inválida.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_diagnoses) > 2000 then
    raise exception 'Diagnósticos demais de uma vez.' using errcode = '22023';
  end if;
  insert into public.paddock_diagnoses (
    id, farm_id, paddock_id, diagnosed_on, diagnosed_at, condition, species,
    broadleaf, shrubs, cabeca, capeta, tiririca, note, lat, lon
  )
  select
    (t.e ->> 'id')::uuid,
    p_farm,
    (t.e ->> 'paddock_id')::uuid,
    (t.e ->> 'diagnosed_on')::date,
    (t.e ->> 'diagnosed_at')::timestamptz,
    t.e ->> 'condition',
    nullif(btrim(t.e ->> 'species'), ''),
    t.e ->> 'broadleaf',
    t.e ->> 'shrubs',
    t.e ->> 'cabeca',
    t.e ->> 'capeta',
    t.e ->> 'tiririca',
    nullif(btrim(t.e ->> 'note'), ''),
    (t.e ->> 'lat')::double precision,
    (t.e ->> 'lon')::double precision
  from jsonb_array_elements(p_diagnoses) as t (e)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function public.paddock_diagnoses_before_insert() from public, anon, authenticated;
revoke all on function public.record_diagnoses(uuid, jsonb) from public, anon;
grant execute on function public.record_diagnoses(uuid, jsonb) to authenticated;

-- Confirmação na tela do SQL Editor.
select 'Banco pronto' as resultado, (select count(*) from public.farm_links) as fazendas_com_link;
