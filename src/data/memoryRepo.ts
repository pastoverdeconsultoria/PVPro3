import type { Diagnosis } from '../lib/diagnosis/diagnosis';
import { deriveLot, orderEvents } from '../lib/lots/deriveLot';
import type { LotEvent } from '../lib/lots/types';
import {
  OFFLINE_MESSAGE,
  RepoError,
  type Auth,
  type CompositionRow,
  type Farm,
  type FarmRole,
  type Fertilization,
  type FieldReport,
  type Lot,
  type Module,
  type NotebookApi,
  type Paddock,
  type RainRecord,
  type Repo,
  type User,
  type WaterPoint,
} from './types';

/**
 * Banco em memória com as mesmas regras do banco real que importam para a tela:
 * só membro enxerga a fazenda, `seq` é dado na gravação, reenvio não duplica e
 * apagar é suave. Usado nos testes de tela e no modo de demonstração do
 * desenvolvimento. Não vai para o app publicado.
 */
export function createMemoryBackend() {
  const farms: Farm[] = [];
  const members = new Map<string, Set<string>>();
  const paddocks: Paddock[] = [];
  const waterPoints: WaterPoint[] = [];
  const lots: Lot[] = [];
  const modules: (Module & { deletedAt: string | null })[] = [];
  const compositions: (CompositionRow & { deletedAt: string | null })[] = [];
  const events: LotEvent[] = [];
  const reports: (FieldReport & { farmId: string })[] = [];
  const rain: (RainRecord & { farmId: string; deletedAt: string | null })[] = [];
  const fertilizations: (Fertilization & { farmId: string; deletedAt: string | null })[] = [];
  const diagnoses: (Diagnosis & { farmId: string; deletedAt: string | null })[] = [];
  const owners = new Map<string, string>();
  const newToken = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '');
  /** Link do caderno de cada fazenda, separado dela como no banco: a lista de fazendas não leva o link. */
  const links = new Map<string, string>();
  const farmByToken = (token: string) => farms.find((f) => token.length >= 32 && links.get(f.id) === token);
  const accounts = new Map<string, { id: string; password: string }>();
  /** Null: todo mundo é administrador (testes antigos). Com lista, só esses e-mails. */
  let admins: Set<string> | null = null;
  let inviteOnly = false;
  const invites: { id: string; farmId: string; email: string; role: 'member' | 'viewer'; createdAt: string; open: boolean }[] = [];
  const isAdmin = () => !admins || admins.has(user?.email ?? '');
  const listeners = new Set<(u: User | null) => void>();
  const recoveryListeners = new Set<() => void>();
  const resetRequests: string[] = [];

  let seq = 0;
  let user: User | null = null;
  let offline = false;
  /** Sessão vencida que ainda não renovou (o app abriu com a identidade guardada). */
  let sessionExpired = false;
  let notebookMissing = false;
  let diagnosesMissing = false;
  const calls: string[] = [];

  const online = (name: string) => {
    calls.push(name);
    if (offline) throw new RepoError(OFFLINE_MESSAGE, true);
    // Como o Supabase com o token vencido: a chamada sai como anônimo e é recusada.
    if (sessionExpired) throw new RepoError('Sua conta não tem permissão para gravar isso nesta fazenda.');
  };
  const uid = () => {
    if (!user) throw new RepoError('Entre na conta.');
    return user.id;
  };
  const member = (farmId: string) => {
    if (!members.get(farmId)?.has(uid())) throw new RepoError('Sua conta não tem acesso a essa fazenda.');
  };
  /** Papel de quem não é dono: acesso completo ('member') ou leitura + campo ('viewer'). */
  const roles = new Map<string, 'member' | 'viewer'>();
  const roleOf = (farmId: string, userId: string): FarmRole =>
    owners.get(farmId) === userId ? 'owner' : roles.get(`${farmId}:${userId}`) ?? 'member';
  const NO_PERMISSION = 'Sua conta não tem permissão para gravar isso nesta fazenda.';
  const FIELD_TYPES = new Set(['piquete_entrada', 'piquete_saida', 'pesagem']);
  const NOT_YOURS = 'Esse registro foi feito por outra pessoa. Só quem registrou, ou o consultor, pode mexer nele.';
  const authors = new Map<string, string>();
  /** Quem já teve vínculo com cada fazenda, mesmo que tenha saído: para esses o convite não vale. */
  const known = new Set<string>();
  const closeInvites = (farmId: string, email: string) => {
    for (const i of invites) if (i.farmId === farmId && i.email === email.toLowerCase()) i.open = false;
  };
  const emailOf = (id: string) => [...accounts.entries()].find(([, a]) => a.id === id)?.[0] ?? '';
  /** Mesma regra do banco: quem é só leitura não grava fora do campo. */
  const editor = (farmId: string) => {
    member(farmId);
    if (roleOf(farmId, uid()) === 'viewer') throw new RepoError(NO_PERMISSION);
  };
  const setUser = (u: User | null) => {
    user = u;
    for (const l of listeners) l(u);
  };
  const insertEvents = (farmId: string, list: LotEvent[]): LotEvent[] => {
    const saved: LotEvent[] = [];
    for (const e of list) {
      if (events.some((x) => x.id === e.id)) continue;
      const lot = lots.find((l) => l.id === e.lotId);
      if (!lot || lot.farmId !== farmId) throw new RepoError('Lote de outra fazenda.');
      const row = { ...e, seq: ++seq, deletedAt: null, link: e.link ?? null } as LotEvent;
      events.push(row);
      authors.set(row.id, uid());
      saved.push(row);
    }
    return saved;
  };

  const repo: Repo = {
    async listFarms() {
      online('listFarms');
      const id = uid();
      return farms.filter((f) => members.get(f.id)?.has(id)).map((f) => ({ ...f }));
    },

    async loadFarm(farmId) {
      online('loadFarm');
      member(farmId);
      const farmLots = lots.filter((l) => l.farmId === farmId);
      const farmModules = modules.filter((m) => m.farmId === farmId && !m.deletedAt);
      return structuredClone({
        farm: { ...farms.find((f) => f.id === farmId)!, shareToken: roleOf(farmId, uid()) === 'viewer' ? null : links.get(farmId) ?? null },
        paddocks: paddocks.filter((p) => p.farmId === farmId),
        waterPoints: waterPoints.filter((w) => w.farmId === farmId),
        lots: farmLots,
        modules: farmModules.map(({ deletedAt: _d, ...m }) => m),
        compositions: compositions
          .filter((c) => !c.deletedAt && farmModules.some((m) => m.id === c.moduleId))
          .map(({ deletedAt: _d, ...c }) => c),
        events: events.filter((e) => farmLots.some((l) => l.id === e.lotId)),
        reports: reports.filter((r) => r.farmId === farmId).map(({ farmId: _f, ...r }) => r),
        rain: rain.filter((r) => r.farmId === farmId && !r.deletedAt).map(({ farmId: _f, deletedAt: _d, ...r }) => r),
        fertilizations: fertilizations.filter((x) => x.farmId === farmId && !x.deletedAt).map(({ farmId: _f, deletedAt: _d, ...x }) => x),
        diagnoses: diagnosesMissing ? [] : diagnoses.filter((x) => x.farmId === farmId && !x.deletedAt).map(({ farmId: _f, deletedAt: _d, ...x }) => x),
        diagnosesReady: !diagnosesMissing,
        myRole: roleOf(farmId, uid()),
      });
    },

    async createFarm(input) {
      online('createFarm');
      const id = uid();
      if (!isAdmin()) throw new RepoError('Só o administrador do sistema abre fazenda nova.');
      if (!input.paddocks.length) throw new RepoError('A fazenda precisa de pelo menos um piquete.');
      if (farms.some((f) => f.id === input.farm.id)) {
        if (members.get(input.farm.id)?.has(id)) return;
        throw new RepoError('Esse id de fazenda já está em uso.');
      }
      farms.push({ ...input.farm });
      links.set(input.farm.id, newToken());
      members.set(input.farm.id, new Set([id]));
      known.add(`${input.farm.id}:${id}`);
      owners.set(input.farm.id, id);
      paddocks.push(...structuredClone(input.paddocks));
      waterPoints.push(...structuredClone(input.waterPoints));
    },

    async updatePaddock(paddockId, patch) {
      online('updatePaddock');
      const p = paddocks.find((x) => x.id === paddockId);
      if (!p) return;
      editor(p.farmId);
      Object.assign(p, patch);
    },

    async saveModule(module, composition) {
      online('saveModule');
      editor(module.farmId);
      const i = modules.findIndex((m) => m.id === module.id);
      if (i >= 0) modules[i] = { ...module, deletedAt: null };
      else modules.push({ ...module, deletedAt: null });
      if (composition) {
        if (!composition.paddockIds.length) throw new RepoError('O módulo precisa de pelo menos um piquete.');
        const now = new Date().toISOString();
        for (const c of compositions) {
          if (c.moduleId === module.id && c.validFrom === composition.validFrom && !c.deletedAt) c.deletedAt = now;
        }
        composition.paddockIds.forEach((paddockId, ord) =>
          compositions.push({
            id: crypto.randomUUID(),
            moduleId: module.id,
            paddockId,
            ord,
            validFrom: composition.validFrom,
            deletedAt: null,
          }),
        );
      }
    },

    async setModuleDeleted(moduleId, deletedAt) {
      online('setModuleDeleted');
      const m = modules.find((x) => x.id === moduleId);
      if (!m) return;
      editor(m.farmId);
      m.deletedAt = deletedAt;
    },

    async createLot(lot, list) {
      online('createLot');
      editor(lot.farmId);
      const inicio = list.find((e) => e.type === 'inicio');
      if (!inicio || inicio.type !== 'inicio' || inicio.heads <= 0 || inicio.weightKg <= 0) {
        throw new RepoError('Não deu para criar o lote: formação inválida.');
      }
      if (!lots.some((l) => l.id === lot.id)) lots.push({ ...lot, deletedAt: null, createdAt: new Date().toISOString() });
      return structuredClone(insertEvents(lot.farmId, list));
    },

    async recordEvents(farmId, list) {
      online('recordEvents');
      member(farmId);
      if (roleOf(farmId, uid()) === 'viewer' && list.some((e) => !FIELD_TYPES.has(e.type))) {
        throw new RepoError(NO_PERMISSION);
      }
      return structuredClone(insertEvents(farmId, list));
    },

    async setEventsDeleted(eventIds, deletedAt) {
      online('setEventsDeleted');
      const me = uid();
      let changed = 0;
      for (const e of events) {
        if (!eventIds.includes(e.id)) continue;
        const lot = lots.find((l) => l.id === e.lotId);
        if (!lot || !members.get(lot.farmId)?.has(me)) continue;
        // Leitor só desfaz o que ele mesmo gravou, e só de campo.
        if (roleOf(lot.farmId, me) === 'viewer' && (authors.get(e.id) !== me || !FIELD_TYPES.has(e.type))) continue;
        e.deletedAt = deletedAt;
        changed++;
      }
      if (changed < eventIds.length) throw new RepoError(NOT_YOURS);
    },

    async setLotDeleted(lotId, deletedAt) {
      online('setLotDeleted');
      const l = lots.find((x) => x.id === lotId);
      if (!l) return;
      editor(l.farmId);
      l.deletedAt = deletedAt;
    },

    async setLotsDeleted(lotIds, deletedAt) {
      online('setLotsDeleted');
      const list = lots.filter((x) => lotIds.includes(x.id));
      for (const l of list) editor(l.farmId);
      for (const l of list) l.deletedAt = deletedAt;
    },

    async renameLot(lotId, name) {
      online('renameLot');
      const l = lots.find((x) => x.id === lotId);
      if (!l) return;
      editor(l.farmId);
      l.name = name;
    },

    async listReports(farmId) {
      online('listReports');
      member(farmId);
      return structuredClone(reports.filter((r) => r.farmId === farmId).map(({ farmId: _f, ...r }) => r));
    },

    async updateReport(reportId, patch) {
      online('updateReport');
      const r = reports.find((x) => x.id === reportId);
      if (!r) return;
      editor(r.farmId);
      Object.assign(r, patch);
    },

    async setReportStatus(reportId, status) {
      online('setReportStatus');
      const r = reports.find((x) => x.id === reportId);
      if (!r) return;
      editor(r.farmId);
      r.status = status;
    },

    async launchMoveReport(reportId, farmId, list) {
      online('launchMoveReport');
      editor(farmId);
      const r = reports.find((x) => x.id === reportId && x.farmId === farmId);
      if (!r || r.kind !== 'mudanca' || r.status !== 'novo') throw new RepoError('Esse relato já foi lançado ou descartado.');
      const saved = insertEvents(farmId, list);
      r.status = 'lancado';
      return structuredClone(saved);
    },

    async recordRain(farmId, input, options) {
      online('recordRain');
      member(farmId);
      const me = uid();
      const sent = rain.find((x) => x.id === input.id && x.farmId === farmId);
      if (sent) {
        const { farmId: _f, deletedAt: _d, ...out } = sent;
        return out;
      }
      if (options.reportId) {
        const r = reports.find((x) => x.id === options.reportId && x.farmId === farmId);
        if (!r || r.kind !== 'chuva' || r.status !== 'novo') throw new RepoError('Esse relato já foi lançado ou descartado.');
        r.status = 'lancado';
      }
      if (options.replace) {
        const now = new Date().toISOString();
        const sameDay = rain.filter((x) => x.farmId === farmId && x.date === input.date && !x.deletedAt);
        if (roleOf(farmId, me) === 'viewer' && sameDay.some((x) => x.author !== me)) {
          throw new RepoError('Nesse dia já há chuva anotada por outra pessoa. Some a sua leitura ou peça ao consultor para corrigir.');
        }
        for (const x of sameDay) x.deletedAt = now;
      }
      const row = { id: input.id, date: input.date, mm: input.mm, note: input.note, reportId: options.reportId ?? null, author: me, farmId, deletedAt: null };
      rain.push(row);
      const { farmId: _f, deletedAt: _d, ...out } = row;
      return out;
    },

    async setRainDeleted(rainId, deletedAt) {
      online('setRainDeleted');
      const r = rain.find((x) => x.id === rainId);
      if (!r) return;
      member(r.farmId);
      if (roleOf(r.farmId, uid()) === 'viewer' && r.author !== uid()) throw new RepoError(NOT_YOURS);
      r.deletedAt = deletedAt;
    },

    async shareToken(farmId) {
      online('shareToken');
      member(farmId);
      return roleOf(farmId, uid()) === 'viewer' ? null : links.get(farmId) ?? null;
    },

    async rotateShareToken(farmId) {
      online('rotateShareToken');
      editor(farmId);
      const token = newToken();
      links.set(farmId, token);
      return token;
    },

    async recordFertilization(farmId, fert) {
      online('recordFertilization');
      editor(farmId);
      if (!paddocks.some((p) => p.id === fert.paddockId && p.farmId === farmId)) throw new RepoError('Piquete de outra fazenda.');
      if (!fertilizations.some((x) => x.id === fert.id)) fertilizations.push({ ...fert, farmId, deletedAt: null });
    },

    async setFertilizationDeleted(fertilizationId, deletedAt) {
      online('setFertilizationDeleted');
      const x = fertilizations.find((y) => y.id === fertilizationId);
      if (!x) return;
      editor(x.farmId);
      x.deletedAt = deletedAt;
    },

    async recordDiagnoses(farmId, list) {
      online('recordDiagnoses');
      if (diagnosesMissing) throw new RepoError('O banco ainda não foi preparado: falta rodar o arquivo de criação das tabelas no Supabase.', false, true);
      editor(farmId);
      if (list.some((d) => !paddocks.some((p) => p.id === d.paddockId && p.farmId === farmId))) throw new RepoError('Piquete de outra fazenda.');
      let n = 0;
      for (const d of list) {
        if (diagnoses.some((x) => x.id === d.id || (x.paddockId === d.paddockId && x.at === d.at && !x.deletedAt))) continue;
        diagnoses.push({ ...structuredClone(d), farmId, deletedAt: null });
        n++;
      }
      return n;
    },

    async setDiagnosesDeleted(ids, deletedAt) {
      online('setDiagnosesDeleted');
      const list = diagnoses.filter((x) => ids.includes(x.id));
      for (const d of list) editor(d.farmId);
      for (const d of list) d.deletedAt = deletedAt;
    },

    async renameFarm(farmId, patch) {
      online('renameFarm');
      editor(farmId);
      Object.assign(farms.find((f) => f.id === farmId)!, patch);
    },

    async listMembers(farmId) {
      online('listMembers');
      member(farmId);
      return [...members.get(farmId)!].map((id) => ({ userId: id, email: emailOf(id), role: roleOf(farmId, id) }));
    },

    async addMember(farmId, email, role) {
      online('addMember');
      if (owners.get(farmId) !== uid()) throw new RepoError('Só o dono da fazenda dá acesso a outra conta.');
      const clean = email.trim().toLowerCase();
      const acc = accounts.get(clean);
      if (acc) {
        const before = members.get(farmId)!.has(acc.id) ? roleOf(farmId, acc.id) : null;
        members.get(farmId)!.add(acc.id);
        known.add(`${farmId}:${acc.id}`);
        if (owners.get(farmId) !== acc.id) roles.set(`${farmId}:${acc.id}`, role);
        closeInvites(farmId, clean);
        if (before === 'member' && role === 'viewer') links.set(farmId, newToken());
        return 'member';
      }
      const open = invites.find((i) => i.open && i.farmId === farmId && i.email === clean);
      if (open) open.role = role;
      else invites.push({ id: crypto.randomUUID(), farmId, email: clean, role, createdAt: new Date().toISOString(), open: true });
      return 'invited';
    },

    async setMemberRole(farmId, userId, role) {
      online('setMemberRole');
      if (owners.get(farmId) !== uid()) throw new RepoError('Só o dono da fazenda muda o tipo de acesso.');
      if (userId === uid()) throw new RepoError('Você não pode mudar o próprio acesso.');
      if (!members.get(farmId)?.has(userId) || owners.get(farmId) === userId) return;
      const before = roleOf(farmId, userId);
      roles.set(`${farmId}:${userId}`, role);
      // Mesma regra do banco: quem deixa de ter acesso completo faz o link do caderno mudar.
      if (before === 'member' && role === 'viewer') links.set(farmId, newToken());
    },

    async listInvites(farmId) {
      online('listInvites');
      if (owners.get(farmId) !== uid()) return [];
      return invites.filter((i) => i.open && i.farmId === farmId).map(({ id, email, role, createdAt }) => ({ id, email, role, createdAt }));
    },

    async cancelInvite(inviteId) {
      online('cancelInvite');
      const inv = invites.find((i) => i.id === inviteId);
      if (!inv || owners.get(inv.farmId) !== uid()) throw new RepoError('Só o dono da fazenda cancela convite.');
      inv.open = false;
    },

    async claimInvites() {
      online('claimInvites');
      const id = uid();
      let n = 0;
      for (const inv of invites) {
        if (!inv.open || inv.email !== user?.email.toLowerCase()) continue;
        inv.open = false;
        // Quem já tem ou já teve vínculo depende da decisão do dono, não do convite.
        if (known.has(`${inv.farmId}:${id}`)) continue;
        known.add(`${inv.farmId}:${id}`);
        members.get(inv.farmId)!.add(id);
        roles.set(`${inv.farmId}:${id}`, inv.role);
        n++;
      }
      return n;
    },

    async canCreateFarms() {
      online('canCreateFarms');
      uid();
      return isAdmin();
    },

    async removeMember(farmId, userId) {
      online('removeMember');
      if (owners.get(farmId) !== uid()) throw new RepoError('Só o dono da fazenda tira o acesso de outra conta.');
      if (userId === uid()) throw new RepoError('Você não pode tirar o próprio acesso.');
      const role = members.get(farmId)!.has(userId) ? roleOf(farmId, userId) : null;
      members.get(farmId)!.delete(userId);
      closeInvites(farmId, emailOf(userId));
      if (role && role !== 'viewer') links.set(farmId, newToken());
    },
  };

  /** O link público: não olha quem está logado, só o token. */
  const notebook: NotebookApi = {
    async context(token) {
      calls.push('notebook.context');
      if (notebookMissing) throw new RepoError('O banco ainda não foi preparado.', false, true);
      if (offline) throw new RepoError(OFFLINE_MESSAGE, true);
      const f = farmByToken(token);
      if (!f) return null;
      // Mesma regra da função do banco: contorno com no máximo ~40 pontos; lote só
      // com animais; "onde está" é o relato pendente mais recente, ou o histórico.
      const outline = (ring: [number, number][]) => {
        const step = Math.max(1, Math.ceil(ring.length / 40));
        return ring.filter((_, i) => i % step === 0);
      };
      return {
        farmName: f.name,
        paddocks: paddocks
          .filter((p) => p.farmId === f.id)
          .sort((a, b) => a.sort - b.sort)
          .map((p) => ({ id: p.id, name: p.name, outline: outline(p.geom.coordinates[0]) })),
        lots: lots
          .filter((l) => l.farmId === f.id && !l.deletedAt)
          .map((l) => {
            const mine = events.filter((e) => e.lotId === l.id);
            const heads = deriveLot(l.id, mine).current?.heads ?? 0;
            const last = orderEvents(mine).filter((e) => e.type === 'piquete_entrada' || e.type === 'piquete_saida').pop();
            const official = last?.type === 'piquete_entrada' ? last.paddockId : null;
            const pending = reports
              .filter((r) => r.lotId === l.id && r.kind === 'mudanca' && r.status === 'novo')
              .sort((a, b) => (a.date === b.date ? (a.createdAt < b.createdAt ? 1 : -1) : a.date < b.date ? 1 : -1))[0];
            return { id: l.id, name: l.name, heads, paddockId: pending?.toPaddockId ?? official };
          })
          .filter((l) => l.heads > 0)
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
    async submit(token, report) {
      calls.push('notebook.submit');
      if (offline) throw new RepoError(OFFLINE_MESSAGE, true);
      const f = farmByToken(token);
      if (!f) throw new RepoError('Este link do caderno não vale mais. Peça o link novo.');
      if (reports.some((r) => r.id === report.id)) return;
      if (report.kind === 'chuva' && !(report.mm != null && report.mm >= 0 && report.mm <= 500)) {
        throw new RepoError('Chuva: informe os milímetros, de 0 a 500.');
      }
      if (report.kind === 'mudanca') {
        if (!lots.some((l) => l.id === report.lotId && l.farmId === f.id && !l.deletedAt)) throw new RepoError('Lote não encontrado. Atualize a página.');
        if (!paddocks.some((p) => p.id === report.toPaddockId && p.farmId === f.id)) throw new RepoError('Piquete não encontrado. Atualize a página.');
      }
      reports.push({
        id: report.id,
        farmId: f.id,
        kind: report.kind,
        date: report.date,
        mm: report.kind === 'chuva' ? report.mm! : null,
        lotId: report.kind === 'mudanca' ? report.lotId! : null,
        toPaddockId: report.kind === 'mudanca' ? report.toPaddockId! : null,
        reporter: report.reporter?.trim() || null,
        note: report.note?.trim() || null,
        status: 'novo',
        createdAt: new Date().toISOString(),
      });
    },
  };

  const auth: Auth = {
    currentUser: async () => user,
    hasSession: async () => !!user && !sessionExpired,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async signIn(email, password) {
      if (offline) throw new RepoError(OFFLINE_MESSAGE, true);
      const acc = accounts.get(email.toLowerCase());
      if (!acc || acc.password !== password) throw new RepoError('E-mail ou senha incorretos.');
      setUser({ id: acc.id, email: email.toLowerCase() });
    },
    async signUp(email, password) {
      if (offline) throw new RepoError(OFFLINE_MESSAGE, true);
      if (accounts.has(email.toLowerCase())) throw new RepoError('Esse e-mail já tem conta. Use "Entrar".');
      if (password.length < 6) throw new RepoError('A senha precisa ter pelo menos 6 caracteres.');
      if (inviteOnly && !invites.some((i) => i.open && i.email === email.toLowerCase())) {
        throw new RepoError('Este e-mail não tem convite. Peça ao consultor para liberar o seu acesso.');
      }
      const acc = { id: crypto.randomUUID(), password };
      accounts.set(email.toLowerCase(), acc);
      setUser({ id: acc.id, email: email.toLowerCase() });
      return { needsConfirmation: false };
    },
    async signOut() {
      setUser(null);
    },
    async requestPasswordReset(email) {
      if (offline) throw new RepoError(OFFLINE_MESSAGE, true);
      resetRequests.push(email.trim().toLowerCase());
    },
    async updatePassword(password) {
      if (!user) throw new RepoError('O link expirou. Peça um novo em "Esqueci a senha".');
      if (password.length < 6) throw new RepoError('A senha precisa ter pelo menos 6 caracteres.');
      accounts.get(user.email)!.password = password;
    },
    onPasswordRecovery(listener) {
      recoveryListeners.add(listener);
      return () => recoveryListeners.delete(listener);
    },
  };

  return {
    repo,
    auth,
    notebook,
    /** Nomes das chamadas feitas ao "servidor", para os testes conferirem. */
    calls,
    setOffline(value: boolean) {
      offline = value;
    },
    /** Simula o token vencido sem renovar: o app segue aberto, mas o servidor recusaria. */
    setSessionExpired(value: boolean) {
      sessionExpired = value;
    },
    /** Simula o banco sem a migração do caderno. */
    setNotebookMissing(value: boolean) {
      notebookMissing = value;
    },
    /** Simula o banco sem a migração do diagnóstico. */
    setDiagnosesMissing(value: boolean) {
      diagnosesMissing = value;
    },
    /** E-mails que pediram link de senha nova. */
    resetRequests,
    /** Simula a volta pelo link do e-mail: entra na conta e avisa que é recuperação de senha. */
    async openRecoveryLink(email: string) {
      const acc = accounts.get(email);
      if (!acc) throw new Error('conta não existe');
      setUser({ id: acc.id, email });
      for (const l of recoveryListeners) l();
    },
    /** Liga a regra nova: só esses e-mails abrem fazenda, e cadastro só com convite. */
    restrictTo(adminEmails: string[]) {
      admins = new Set(adminEmails);
      inviteOnly = true;
    },
    /** Entra direto com uma conta nova, sem passar pela tela. */
    async signInAs(email: string) {
      if (!accounts.has(email)) accounts.set(email, { id: crypto.randomUUID(), password: 'senha-de-teste' });
      setUser({ id: accounts.get(email)!.id, email });
      return user!;
    },
  };
}

export type MemoryBackend = ReturnType<typeof createMemoryBackend>;
