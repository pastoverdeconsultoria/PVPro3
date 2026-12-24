import { OFFLINE_MESSAGE } from '../data/types';
import type { CopyPlan } from '../lib/diagnosis/openFarm';
import type { AppStore } from './store';

/** O que não entrou e por quê. Serve de plano para tentar de novo. */
export interface CopyLeft extends CopyPlan {
  error: string;
}

/**
 * Grava os módulos e os diagnósticos da cópia numa fazenda que acabou de ser
 * aberta. A fazenda já existe: o que falhar volta para ser tentado de novo, sem
 * abrir a fazenda outra vez. Repetir é seguro, porque os ids já nasceram.
 */
export async function bringCopy(store: AppStore, plan: CopyPlan): Promise<CopyLeft | null> {
  const s = store.getState;
  if (s().data?.farm.id !== plan.farmId) await s().openFarm(plan.farmId);
  const left: CopyLeft = { farmId: plan.farmId, modules: [], diagnoses: [], error: '' };
  for (const m of plan.modules) {
    // Sem sinal, cada tentativa espera 8 s: a primeira falha já responde pelas outras.
    const r = left.error === OFFLINE_MESSAGE ? { ok: false as const, error: OFFLINE_MESSAGE } : await s().saveModule(m.module, m.composition);
    if (r.ok) continue;
    left.modules.push(m);
    left.error ||= r.error;
  }
  if (plan.diagnoses.length) {
    const r = left.error === OFFLINE_MESSAGE ? { ok: false as const, error: OFFLINE_MESSAGE } : await s().addDiagnoses(plan.diagnoses);
    if (!r.ok) {
      left.diagnoses = plan.diagnoses;
      left.error ||= r.error;
    }
  }
  return left.error ? left : null;
}
