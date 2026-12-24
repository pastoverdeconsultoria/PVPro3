import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { LotEvent } from '../lib/lots/types';
import {
  COLS,
  diagnosisToPayload,
  eventToPayload,
  fertilizationToRow,
  jsonToNotebookContext,
  lotToPayload,
  moduleToArgs,
  newFarmToArgs,
  notebookReportToPayload,
  paddockPatchToRow,
  rainToPayload,
  reportPatchToRow,
  rowToComposition,
  rowToDiagnosis,
  rowToEvent,
  rowToFarm,
  rowToFertilization,
  rowToLot,
  rowToMember,
  rowToModule,
  rowToPaddock,
  rowToRain,
  rowToReport,
  rowToWaterPoint,
} from './rows';
import { OFFLINE_MESSAGE, RepoError, type Auth, type FarmData, type FarmRole, type NotebookApi, type Repo, type User } from './types';

/** Volta do link de "esqueci a senha": o app abre direto na tela de senha nova. */
export const RECOVERY_PARAM = 'senha';

/** Espera máxima pela resposta do servidor (CLAUDE.md: 8 s), para a cópia salva poder entrar. */
export const TIMEOUT_MS = 8000;
/** A abertura de fazenda envia o mapa inteiro, e a importação, todos os diagnósticos; em sinal fraco o envio sozinho passa de 8 s. */
const UPLOAD_TIMEOUT_MS = 45_000;
const UPLOADS = /\/rpc\/(create_farm|record_diagnoses)/;
/** O PostgREST corta a resposta em 1000 linhas sem avisar. */
const PAGE = 1000;
const IDS_PER_CALL = 100;
const NOT_YOURS = 'Esse registro foi feito por outra pessoa. Só quem registrou, ou o consultor, pode mexer nele.';

/**
 * `fetch` com limite de tempo até o servidor começar a responder. O relógio para
 * quando chega o cabeçalho; o corpo (mapa grande em sinal fraco) pode demorar mais.
 */
function timedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const limit = UPLOADS.test(url) ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS;
  const ctrl = new AbortController();
  const outer = init?.signal;
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), limit);
  return fetch(input, { ...init, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

// biome-ignore lint: erros do Supabase chegam em formatos variados
function toRepoError(e: any, doing: string): RepoError {
  if (e instanceof RepoError) return e;
  const message = String(e?.message ?? e ?? '');
  const network =
    e?.name === 'AbortError' ||
    e?.name === 'TypeError' ||
    /abort|failed to fetch|networkerror|load failed|fetch failed/i.test(message);
  if (network) return new RepoError(OFFLINE_MESSAGE, true);
  if (e?.code === '42501' && /row-level security|permission denied/i.test(message)) {
    return new RepoError(/row-level security/i.test(message) ? 'Sua conta não tem permissão para gravar isso nesta fazenda.' : 'Sua conta não tem acesso a essa fazenda.');
  }
  // Recusas escritas pelas funções do banco já vêm em português, prontas para a tela.
  if (message && ['22023', '42501', '53400'].includes(e?.code)) return new RepoError(message);
  if (e?.code === 'PGRST202' || e?.code === '42P01' || e?.code === 'PGRST205') {
    return new RepoError('O banco ainda não foi preparado: falta rodar o arquivo de criação das tabelas no Supabase.', false, true);
  }
  return new RepoError(message ? `Não deu para ${doing}: ${message}` : `Não deu para ${doing}.`);
}

function authMessage(message: string): string {
  if (/invalid login credentials/i.test(message)) return 'E-mail ou senha incorretos.';
  if (/email not confirmed/i.test(message)) return 'Confirme o e-mail pelo link que chegou na sua caixa de entrada e entre de novo.';
  if (/already registered|already been registered/i.test(message)) return 'Esse e-mail já tem conta. Use "Entrar".';
  if (/password should be at least|weak password|password is known to be weak/i.test(message)) {
    const n = message.match(/at least (\d+)/i)?.[1];
    return n ? `A senha precisa ter pelo menos ${n} caracteres.` : 'Senha fraca. Use pelo menos 8 caracteres, misturando letras e números.';
  }
  if (/rate limit|too many|security purposes/i.test(message)) return 'Muitas tentativas seguidas. Espere alguns minutos e tente de novo.';
  if (/should be different|same password/i.test(message)) return 'A senha nova precisa ser diferente da antiga.';
  if (/session missing|auth session/i.test(message)) return 'O link expirou. Peça um novo em "Esqueci a senha".';
  if (/signups? not allowed|signup is disabled/i.test(message)) return 'A criação de contas está desligada. Peça ao consultor para liberar o seu acesso.';
  if (/unable to validate email|invalid email|invalid format/i.test(message)) return 'E-mail inválido.';
  return message;
}

export function createSupabaseClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    global: { fetch: timedFetch },
  });
}

// biome-ignore lint: o cliente não tem tipos gerados do banco
type Query = any;

/** Lê todas as linhas em páginas de 1000, com ordenação estável dada por quem chama. */
async function fetchAll(make: () => Query, doing: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make().range(from, from + PAGE - 1);
    if (error) throw toRepoError(error, doing);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

export function createSupabaseRepo(client: SupabaseClient): Repo {
  const run = async <T>(doing: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw toRepoError(e, doing);
    }
  };
  const check = (error: unknown, doing: string) => {
    if (error) throw toRepoError(error, doing);
  };
  /**
   * O banco ignora, sem avisar, a alteração numa linha que a conta não pode
   * mexer. Sem conferir quantas linhas mudaram, a tela diria "apagado" para um
   * registro que continua lá.
   */
  const checkChanged = (rows: unknown[] | null, expected: number) => {
    if ((rows?.length ?? 0) < expected) throw new RepoError(NOT_YOURS);
  };
  /** Link do caderno. O banco só entrega a quem tem acesso completo; para os outros volta vazio. */
  const readShareToken = async (farmId: string, doing: string): Promise<string | null> => {
    const { data, error } = await client.from('farm_links').select(COLS.farm_links).eq('farm_id', farmId).maybeSingle();
    if (!error) return (data as { token?: string } | null)?.token ?? null;
    const err = toRepoError(error, doing);
    if (!err.schemaMissing) throw err;
    // Banco sem a migração de dezembro de 2026: o link ainda está na tabela da fazenda.
    const old = await client.from('farms').select('share_token').eq('id', farmId).maybeSingle();
    check(old.error, doing);
    return (old.data as { share_token?: string } | null)?.share_token ?? null;
  };

  return {
    listFarms: () =>
      run('ler as fazendas', async () => {
        const rows = await fetchAll(
          () => client.from('farms').select(COLS.farms).is('deleted_at', null).order('name').order('id'),
          'ler as fazendas',
        );
        return rows.map(rowToFarm);
      }),

    loadFarm: (farmId) =>
      run('ler a fazenda', async (): Promise<FarmData> => {
        const doing = 'ler a fazenda';
        const live = (table: keyof typeof COLS) =>
          // `as string`: com a união de todas as listas de colunas o TypeScript desiste de tipar o select.
          client.from(table).select(COLS[table] as string).eq('farm_id', farmId).is('deleted_at', null);
        // As tabelas do caderno chegam numa migração posterior. Enquanto ela não for
        // rodada, a fazenda abre normalmente, só sem caderno e sem chuva.
        let notebookReady = true;
        let fertilizationReady = true;
        let diagnosesReady = true;
        const optional = (rows: Promise<Record<string, unknown>[]>, missing: () => void = () => (notebookReady = false)) =>
          rows.catch((e) => {
            if (!(e instanceof RepoError) || !e.schemaMissing) throw e;
            missing();
            return [] as Record<string, unknown>[];
          });
        // Papel da conta na fazenda. Sem a migração de leitura, todo membro edita tudo.
        const myRole = (async (): Promise<FarmRole | null> => {
          const { data, error } = await client.rpc('my_farm_role', { p_farm: farmId });
          if (!error) return (data as FarmRole | null) ?? null;
          const err = toRepoError(error, doing);
          if (err.schemaMissing) return null;
          throw err;
        })();
        const [farm, paddocks, water, lots, modules, compositions, events, reports, rain, fertilizations, diagnoses, role, shareToken] = await Promise.all([
          client.from('farms').select(COLS.farms).eq('id', farmId).maybeSingle(),
          fetchAll(() => live('paddocks').order('sort').order('id'), doing),
          fetchAll(() => live('water_points').order('id'), doing),
          // Lote apagado vem junto, para poder ser restaurado.
          fetchAll(() => client.from('lots').select(COLS.lots).eq('farm_id', farmId).order('id'), doing),
          fetchAll(() => live('modules').order('created_at').order('id'), doing),
          fetchAll(() => live('module_compositions').order('valid_from').order('id'), doing),
          // Registro apagado também vem, para poder ser desfeito. O cálculo ignora.
          fetchAll(
            () => client.from('lot_events').select(COLS.lot_events).eq('farm_id', farmId).order('event_date').order('id'),
            doing,
          ),
          optional(fetchAll(() => live('field_reports').order('created_at').order('id'), doing)),
          optional(fetchAll(() => live('rain_records').order('rain_date').order('id'), doing)),
          optional(fetchAll(() => live('fertilizations').order('applied_on').order('id'), doing), () => (fertilizationReady = false)),
          optional(fetchAll(() => live('paddock_diagnoses').order('diagnosed_on').order('id'), doing), () => (diagnosesReady = false)),
          myRole,
          readShareToken(farmId, doing),
        ]);
        check(farm.error, doing);
        if (!farm.data) throw new RepoError('Fazenda não encontrada ou sua conta não tem acesso a ela.');
        return {
          // Quem tem só leitura não fica com o link, nem na cópia do aparelho.
          farm: { ...rowToFarm(farm.data), shareToken: role === 'viewer' ? null : shareToken },
          paddocks: paddocks.map(rowToPaddock),
          waterPoints: water.map(rowToWaterPoint),
          lots: lots.map(rowToLot),
          modules: modules.map(rowToModule),
          compositions: compositions.map(rowToComposition),
          events: events.map(rowToEvent),
          reports: reports.map(rowToReport),
          rain: rain.map(rowToRain),
          notebookReady,
          fertilizations: fertilizations.map(rowToFertilization),
          fertilizationReady,
          diagnoses: diagnoses.map(rowToDiagnosis),
          diagnosesReady,
          myRole: role,
        };
      }),

    createFarm: (input) =>
      run('abrir a fazenda', async () => {
        const { error } = await client.rpc('create_farm', newFarmToArgs(input));
        check(error, 'abrir a fazenda');
      }),

    updatePaddock: (paddockId, patch) =>
      run('alterar o piquete', async () => {
        const { error } = await client.from('paddocks').update(paddockPatchToRow(patch)).eq('id', paddockId);
        check(error, 'alterar o piquete');
      }),

    saveModule: (module, composition) =>
      run('gravar o módulo', async () => {
        const { error } = await client.rpc('save_module', moduleToArgs(module, composition));
        check(error, 'gravar o módulo');
      }),

    setModuleDeleted: (moduleId, deletedAt) =>
      run('excluir o módulo', async () => {
        const { error } = await client.from('modules').update({ deleted_at: deletedAt }).eq('id', moduleId);
        check(error, 'excluir o módulo');
      }),

    createLot: (lot, events) =>
      run('criar o lote', async (): Promise<LotEvent[]> => {
        const { data, error } = await client.rpc('create_lot', {
          p_lot: lotToPayload(lot),
          p_events: events.map((e) => eventToPayload(lot.farmId, e)),
        });
        check(error, 'criar o lote');
        return ((data as Record<string, unknown>[] | null) ?? []).map(rowToEvent);
      }),

    recordEvents: (farmId, events) =>
      run('gravar o registro', async (): Promise<LotEvent[]> => {
        const { data, error } = await client.rpc('record_lot_events', {
          p_events: events.map((e) => eventToPayload(farmId, e)),
        });
        check(error, 'gravar o registro');
        return ((data as Record<string, unknown>[] | null) ?? []).map(rowToEvent);
      }),

    setEventsDeleted: (eventIds, deletedAt) =>
      run('alterar o registro', async () => {
        // Uma instrução só: saída e entrada ligadas mudam juntas ou não mudam.
        const { data, error } = await client.from('lot_events').update({ deleted_at: deletedAt }).in('id', eventIds).select('id');
        check(error, 'alterar o registro');
        checkChanged(data, eventIds.length);
      }),

    setLotDeleted: (lotId, deletedAt) =>
      run('alterar o lote', async () => {
        const { error } = await client.from('lots').update({ deleted_at: deletedAt }).eq('id', lotId);
        check(error, 'alterar o lote');
      }),

    setLotsDeleted: (lotIds, deletedAt) =>
      run('alterar os lotes', async () => {
        const { error } = await client.from('lots').update({ deleted_at: deletedAt }).in('id', lotIds);
        check(error, 'alterar os lotes');
      }),

    renameLot: (lotId, name) =>
      run('renomear o lote', async () => {
        const { error } = await client.from('lots').update({ name }).eq('id', lotId);
        check(error, 'renomear o lote');
      }),

    listReports: (farmId) =>
      run('ler o caderno', async () => {
        const rows = await fetchAll(
          () => client.from('field_reports').select(COLS.field_reports).eq('farm_id', farmId).is('deleted_at', null).order('created_at').order('id'),
          'ler o caderno',
        );
        return rows.map(rowToReport);
      }),

    updateReport: (reportId, patch) =>
      run('alterar o relato', async () => {
        const { error } = await client.from('field_reports').update(reportPatchToRow(patch)).eq('id', reportId);
        check(error, 'alterar o relato');
      }),

    setReportStatus: (reportId, status) =>
      run('alterar o relato', async () => {
        const { error } = await client.from('field_reports').update({ status }).eq('id', reportId);
        check(error, 'alterar o relato');
      }),

    launchMoveReport: (reportId, farmId, events) =>
      run('lançar a mudança', async (): Promise<LotEvent[]> => {
        const { data, error } = await client.rpc('launch_move_report', {
          p_report: reportId,
          p_events: events.map((e) => eventToPayload(farmId, e)),
        });
        check(error, 'lançar a mudança');
        return ((data as Record<string, unknown>[] | null) ?? []).map(rowToEvent);
      }),

    recordRain: (farmId, rain, options) =>
      run('registrar a chuva', async () => {
        const { data, error } = await client.rpc('record_rain', {
          p_rain: rainToPayload(farmId, rain),
          p_replace: options.replace,
          p_report: options.reportId ?? null,
        });
        check(error, 'registrar a chuva');
        const row = Array.isArray(data) ? data[0] : data;
        if (!row) throw new RepoError('Não deu para registrar a chuva.');
        return rowToRain(row);
      }),

    setRainDeleted: (rainId, deletedAt) =>
      run('alterar a chuva', async () => {
        const { data, error } = await client.from('rain_records').update({ deleted_at: deletedAt }).eq('id', rainId).select('id');
        check(error, 'alterar a chuva');
        checkChanged(data, 1);
      }),

    shareToken: (farmId) => run('ler o link', () => readShareToken(farmId, 'ler o link')),

    rotateShareToken: (farmId) =>
      run('trocar o link', async () => {
        const { data, error } = await client.rpc('rotate_share_token', { p_farm: farmId });
        check(error, 'trocar o link');
        return String(data);
      }),

    recordFertilization: (farmId, fertilization) =>
      run('registrar a adubação', async () => {
        const { error } = await client.from('fertilizations').insert(fertilizationToRow(farmId, fertilization));
        check(error, 'registrar a adubação');
      }),

    setFertilizationDeleted: (fertilizationId, deletedAt) =>
      run('alterar a adubação', async () => {
        const { error } = await client.from('fertilizations').update({ deleted_at: deletedAt }).eq('id', fertilizationId);
        check(error, 'alterar a adubação');
      }),

    recordDiagnoses: (farmId, diagnoses) =>
      run('gravar os diagnósticos', async () => {
        const { data, error } = await client.rpc('record_diagnoses', { p_farm: farmId, p_diagnoses: diagnoses.map(diagnosisToPayload) });
        check(error, 'gravar os diagnósticos');
        return Number(data ?? 0);
      }),

    setDiagnosesDeleted: (diagnosisIds, deletedAt) =>
      run('alterar os diagnósticos', async () => {
        // Em partes: a lista de ids vai no endereço da chamada, que tem limite de tamanho.
        for (let i = 0; i < diagnosisIds.length; i += IDS_PER_CALL) {
          const ids = diagnosisIds.slice(i, i + IDS_PER_CALL);
          const { data, error } = await client.from('paddock_diagnoses').update({ deleted_at: deletedAt }).in('id', ids).select('id');
          check(error, 'alterar os diagnósticos');
          checkChanged(data, ids.length);
        }
      }),

    renameFarm: (farmId, patch) =>
      run('alterar a fazenda', async () => {
        const { error } = await client.from('farms').update({ name: patch.name, municipality: patch.municipality }).eq('id', farmId);
        check(error, 'alterar a fazenda');
      }),

    listMembers: (farmId) =>
      run('ler quem tem acesso', async () => {
        const { data, error } = await client.rpc('list_farm_members', { p_farm: farmId });
        check(error, 'ler quem tem acesso');
        return ((data as Record<string, unknown>[] | null) ?? []).map(rowToMember);
      }),

    addMember: (farmId, email, role) =>
      run('dar acesso', async () => {
        let { data, error } = await client.rpc('add_farm_member', { p_farm: farmId, p_email: email, p_role: role });
        // Banco sem a migração de leitura: a função ainda não tem o papel.
        if (error && (error as { code?: string }).code === 'PGRST202') {
          ({ data, error } = await client.rpc('add_farm_member', { p_farm: farmId, p_email: email }));
        }
        check(error, 'dar acesso');
        // Antes da migração de convites a função devolvia o id da conta.
        return data === 'invited' ? 'invited' : 'member';
      }),

    setMemberRole: (farmId, userId, role) =>
      run('mudar o acesso', async () => {
        const { error } = await client.rpc('set_farm_member_role', { p_farm: farmId, p_user: userId, p_role: role });
        check(error, 'mudar o acesso');
      }),

    listInvites: (farmId) =>
      run('ler os convites', async () => {
        try {
          const { data, error } = await client.rpc('list_farm_invites', { p_farm: farmId });
          check(error, 'ler os convites');
          return ((data as Record<string, unknown>[] | null) ?? []).map((r) => ({ id: String(r.id), email: String(r.email), role: r.role === 'member' ? 'member' : 'viewer', createdAt: String(r.created_at) }));
        } catch (e) {
          if (toRepoError(e, 'ler os convites').schemaMissing) return [];
          throw e;
        }
      }),

    cancelInvite: (inviteId) =>
      run('cancelar o convite', async () => {
        const { error } = await client.rpc('cancel_farm_invite', { p_invite: inviteId });
        check(error, 'cancelar o convite');
      }),

    claimInvites: () =>
      run('liberar os convites', async () => {
        try {
          const { data, error } = await client.rpc('claim_farm_invites');
          check(error, 'liberar os convites');
          return Number(data ?? 0);
        } catch (e) {
          if (toRepoError(e, 'liberar os convites').schemaMissing) return 0;
          throw e;
        }
      }),

    canCreateFarms: () =>
      run('ler a conta', async () => {
        try {
          const { data, error } = await client.rpc('is_app_admin');
          check(error, 'ler a conta');
          return data === true;
        } catch (e) {
          // Sem a migração de convites, todo mundo ainda abre fazenda.
          if (toRepoError(e, 'ler a conta').schemaMissing) return true;
          throw e;
        }
      }),

    removeMember: (farmId, userId) =>
      run('tirar o acesso', async () => {
        const { error } = await client.rpc('remove_farm_member', { p_farm: farmId, p_user: userId });
        check(error, 'tirar o acesso');
      }),
  };
}

/** Acesso do link público do caderno. Funciona sem login: as funções conferem o token. */
export function createSupabaseNotebook(client: SupabaseClient): NotebookApi {
  return {
    context: async (token) => {
      try {
        const { data, error } = await client.rpc('notebook_context', { p_token: token });
        if (error) throw error;
        return jsonToNotebookContext(data);
      } catch (e) {
        throw toRepoError(e, 'abrir o caderno');
      }
    },
    submit: async (token, report) => {
      try {
        const { error } = await client.rpc('submit_field_report', { p_token: token, p_report: notebookReportToPayload(report) });
        if (error) throw error;
      } catch (e) {
        throw toRepoError(e, 'enviar o relato');
      }
    },
  };
}

/** Quanto a abertura espera pela sessão antes de seguir com a identidade guardada. */
export const SESSION_WAIT_MS = 2500;

/** Último usuário que entrou neste aparelho: só id e e-mail, nunca token. */
export const LAST_USER_KEY = 'pvpro3:lastUser';
const lastUser = {
  load(): User | null {
    try {
      const raw = localStorage.getItem(LAST_USER_KEY);
      const u = raw ? (JSON.parse(raw) as Partial<User>) : null;
      if (u && typeof u.id === 'string') return { id: u.id, email: String(u.email ?? '') };
      // Primeira abertura desta versão já sem sinal: a sessão vencida que o
      // Supabase deixou no aparelho ainda diz quem é. Ele só a apaga quando o
      // servidor recusa de verdade ou a pessoa sai.
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !/^sb-.+-auth-token$/.test(k)) continue;
        const user = (JSON.parse(localStorage.getItem(k) ?? 'null') as { user?: Partial<User> } | null)?.user;
        if (user && typeof user.id === 'string') return { id: user.id, email: String(user.email ?? '') };
      }
      return null;
    } catch {
      return null;
    }
  },
  save(user: User) {
    try {
      localStorage.setItem(LAST_USER_KEY, JSON.stringify({ id: user.id, email: user.email }));
    } catch {
      /* sem espaço: segue sem lembrar */
    }
  },
  clear() {
    try {
      localStorage.removeItem(LAST_USER_KEY);
    } catch {
      /* nada a fazer */
    }
  },
};

export function createSupabaseAuth(client: SupabaseClient): Auth {
  const toUser = (u: { id: string; email?: string | null } | null | undefined): User | null =>
    u ? { id: u.id, email: u.email ?? '' } : null;

  return {
    // Sem sinal o app tem de abrir com quem entrou por último neste aparelho.
    // O `getSession` sozinho não serve: com o token vencido (1 h sem abrir o
    // app) ele tenta renovar pela rede, insiste por ~25 s e devolve "sem
    // sessão" — e o app caía na tela Entrar com a fazenda salva no aparelho.
    // Só o Sair ou uma recusa de verdade do servidor (SIGNED_OUT) esquecem
    // quem entrou.
    currentUser: async () => {
      const remembered = lastUser.load();
      const read = client.auth.getSession().then(
        ({ data, error }) => ({ user: toUser(data.session?.user), failed: !!error }),
        () => ({ user: null, failed: true }),
      );
      const outcome = remembered
        ? await Promise.race([read, new Promise<null>((resolve) => setTimeout(() => resolve(null), SESSION_WAIT_MS))])
        : await read;
      // Demorou: abre com a identidade guardada; a sessão chega depois pelo onChange.
      if (!outcome) return remembered;
      if (outcome.user) {
        lastUser.save(outcome.user);
        return outcome.user;
      }
      // Renovação que falhou (sem sinal) não é saída: segue com quem estava.
      if (outcome.failed && remembered) return remembered;
      lastUser.clear();
      return null;
    },

    hasSession: async () => {
      try {
        const { data } = await client.auth.getSession();
        const exp = data.session?.expires_at;
        return !!data.session && (!exp || exp * 1000 > Date.now());
      } catch {
        return false;
      }
    },

    onChange: (listener) => {
      const { data } = client.auth.onAuthStateChange((event, session) => {
        const user = toUser(session?.user);
        if (user) {
          lastUser.save(user);
          listener(user);
        } else if (event === 'SIGNED_OUT' || !lastUser.load()) {
          // SIGNED_OUT só vem do Sair ou do servidor recusando a sessão.
          lastUser.clear();
          listener(null);
        }
        // Sessão vazia por falta de sinal (INITIAL_SESSION sem rede): ignora.
      });
      return () => data.subscription.unsubscribe();
    },

    signIn: async (email, password) => {
      try {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } catch (e) {
        const err = toRepoError(e, 'entrar');
        throw err.offline ? err : new RepoError(authMessage(String((e as Error)?.message ?? '')));
      }
    },

    signUp: async (email, password) => {
      try {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) throw error;
        return { needsConfirmation: !data.session };
      } catch (e) {
        const err = toRepoError(e, 'criar a conta');
        throw err.offline ? err : new RepoError(authMessage(String((e as Error)?.message ?? '')));
      }
    },

    signOut: async () => {
      lastUser.clear();
      // `local`: sai neste aparelho mesmo sem sinal.
      await client.auth.signOut({ scope: 'local' });
    },

    requestPasswordReset: async (email) => {
      try {
        const { error } = await client.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/?${RECOVERY_PARAM}=nova`,
        });
        if (error) throw error;
      } catch (e) {
        const err = toRepoError(e, 'mandar o link');
        throw err.offline ? err : new RepoError(authMessage(String((e as Error)?.message ?? '')));
      }
    },

    updatePassword: async (password) => {
      try {
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
      } catch (e) {
        const err = toRepoError(e, 'gravar a senha');
        throw err.offline ? err : new RepoError(authMessage(String((e as Error)?.message ?? '')));
      }
    },

    onPasswordRecovery: (listener) => {
      const { data } = client.auth.onAuthStateChange((event) => {
        if (event === 'PASSWORD_RECOVERY') listener();
      });
      // O evento pode ter disparado antes de alguém escutar; o endereço de volta marca o caso.
      if (new URLSearchParams(window.location.search).get(RECOVERY_PARAM) === 'nova') queueMicrotask(listener);
      return () => data.subscription.unsubscribe();
    },
  };
}
