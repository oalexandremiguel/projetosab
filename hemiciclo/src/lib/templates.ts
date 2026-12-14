import { supabase } from './supabase'
import { uuid } from './timer'
import type { AgendaItem, Budget, Session, Template, TemplateConfig } from './types'

/** Aplica um modelo a uma sessão: ordem de trabalhos fixa + bolsas de tempo. As linhas são copiadas. */
export async function applyTemplate(session: Session, tpl: Template, opts: { replace: boolean }) {
  const cfg: TemplateConfig = tpl.config ?? {}
  if (opts.replace) {
    const del1 = await supabase.from('agenda_items').delete().eq('session_id', session.id)
    if (del1.error) throw del1.error
    const del2 = await supabase.from('time_budgets').delete().eq('session_id', session.id)
    if (del2.error) throw del2.error
  }
  const ids = new Map<string, string>()
  const items: AgendaItem[] = []
  let ordem = 0
  for (const t of cfg.agenda ?? []) {
    if (t.so_cidadaos && !session.convocada_por_cidadaos) continue
    const id = uuid()
    ids.set(t.key, id)
    items.push({
      id, assembly_id: session.assembly_id, session_id: session.id, parent_id: t.parent ? ids.get(t.parent) ?? null : null,
      periodo: t.periodo, tipo: t.tipo, numero: t.numero ?? null, titulo: t.titulo, ordem: (ordem += 10),
      tempo_previsto_s: t.tempo_previsto_s ?? null, fixo: !!t.fixo, estado: 'pendente',
    })
  }
  // pais primeiro (FK)
  if (items.length) {
    const roots = items.filter((i) => !i.parent_id)
    const kids = items.filter((i) => i.parent_id)
    let r = await supabase.from('agenda_items').insert(roots)
    if (r.error) throw r.error
    if (kids.length) {
      r = await supabase.from('agenda_items').insert(kids)
      if (r.error) throw r.error
    }
  }
  const budgets: Omit<Budget, 'id'>[] = (cfg.budgets ?? []).map((b) => ({
    assembly_id: session.assembly_id, session_id: session.id, ambito: b.ambito,
    ambito_ref: b.ambito === 'ponto' && b.ambito_ref ? ids.get(b.ambito_ref) ?? null : b.ambito_ref ?? null,
    group_id: null, executivo: !!b.executivo, segundos: b.segundos, segundos_alargamento: b.segundos_alargamento ?? 0, alargado: false,
  }))
  if (budgets.length) {
    const r = await supabase.from('time_budgets').insert(budgets)
    if (r.error) throw r.error
  }
  const r = await supabase.from('sessions').update({
    template_id: tpl.id, config: { ...session.config, aviso_s: cfg.aviso_s ?? session.config?.aviso_s ?? 30 },
  }).eq('id', session.id)
  if (r.error) throw r.error
}

/** Guarda a ordem de trabalhos fixa e as bolsas da sessão como novo modelo. */
export function sessionToTemplateConfig(items: AgendaItem[], budgets: Budget[], aviso_s: number): TemplateConfig {
  const key = (id: string) => 'k' + id.slice(0, 8)
  return {
    aviso_s,
    agenda: items.map((i) => ({
      key: key(i.id), parent: i.parent_id ? key(i.parent_id) : undefined, periodo: i.periodo, tipo: i.tipo,
      numero: i.numero ?? undefined, titulo: i.titulo, fixo: i.fixo, tempo_previsto_s: i.tempo_previsto_s ?? undefined,
    })),
    budgets: budgets.filter((b) => !b.group_id).map((b) => ({
      ambito: b.ambito, ambito_ref: b.ambito === 'ponto' && b.ambito_ref ? key(b.ambito_ref) : b.ambito_ref,
      executivo: b.executivo, segundos: b.segundos, segundos_alargamento: b.segundos_alargamento,
    })),
  }
}
