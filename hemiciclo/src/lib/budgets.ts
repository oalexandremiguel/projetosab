import type { AgendaItem, Budget, Group, Intervention, InterventionType, Periodo, QueueEntry } from './types'

/** Ponto "raiz" de um item (uma fase ou assunto pertence ao ponto/período pai). */
export function rootItem(items: AgendaItem[], id: string | null | undefined): AgendaItem | undefined {
  let it = items.find((i) => i.id === id)
  while (it?.parent_id) {
    const p = items.find((i) => i.id === it!.parent_id)
    if (!p) break
    it = p
  }
  return it
}

/** Ordem de apresentação: pais seguidos dos filhos. */
export function flattenAgenda(items: AgendaItem[]): AgendaItem[] {
  const byParent = new Map<string | null, AgendaItem[]>()
  for (const i of items) {
    const k = i.parent_id ?? null
    if (!byParent.has(k)) byParent.set(k, [])
    byParent.get(k)!.push(i)
  }
  for (const list of byParent.values()) list.sort((a, b) => a.ordem - b.ordem)
  const out: AgendaItem[] = []
  const walk = (pid: string | null, depth: number) => {
    for (const i of byParent.get(pid) ?? []) {
      out.push(Object.assign(i, { _depth: depth }))
      walk(i.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}
export function depthOf(i: AgendaItem): number {
  return (i as AgendaItem & { _depth?: number })._depth ?? 0
}

export interface BudgetUse {
  budget: Budget
  total_s: number | null // inclui alargamento se aplicado
  max_s: number | null // máximo permitido (segundos + alargamento)
  spent_ms: number // intervenções terminadas + acumulado da atual
  live: boolean // a intervenção a decorrer conta para esta bolsa
}

/** Uma intervenção conta para uma bolsa? */
export function chargesBudget(b: Budget, iv: Pick<Intervention, 'group_id' | 'conta_para' | 'agenda_item_id'>, items: AgendaItem[]): boolean {
  // âmbito
  const item = items.find((i) => i.id === iv.agenda_item_id)
  if (b.ambito === 'periodo' && item?.periodo !== (b.ambito_ref as Periodo)) return false
  if (b.ambito === 'ponto') {
    // conta se o item ou algum dos seus pais for o ponto da bolsa
    let it = item
    let hit = false
    while (it) {
      if (it.id === b.ambito_ref) { hit = true; break }
      it = items.find((x) => x.id === it!.parent_id)
    }
    if (!hit) return false
  }
  // quem
  if (b.executivo) return iv.conta_para === 'executivo'
  if (b.group_id) return iv.conta_para === 'grupo' && iv.group_id === b.group_id
  return true // tempo global do período / ponto: conta todas as intervenções
}

export function budgetUses(
  budgets: Budget[], interventions: Intervention[], items: AgendaItem[],
  current: { iv: Intervention; acc_ms: number } | null,
): BudgetUse[] {
  return budgets.map((b) => {
    let spent = 0
    for (const iv of interventions) {
      if (iv.anulada || iv.id === current?.iv.id) continue
      if (iv.duracao_s == null) continue
      if (chargesBudget(b, iv, items)) spent += iv.duracao_s * 1000
    }
    let live = false
    if (current && chargesBudget(b, current.iv, items)) {
      spent += current.acc_ms
      live = true
    }
    const total_s = b.segundos == null ? null : b.segundos + (b.alargado ? b.segundos_alargamento : 0)
    const max_s = b.segundos == null ? null : b.segundos + b.segundos_alargamento
    return { budget: b, total_s, max_s, spent_ms: spent, live }
  })
}

/** Bolsa mais específica do grupo / executivo para um item: ponto → período → sessão. */
export function pickBudget(
  uses: BudgetUse[], iv: Pick<Intervention, 'group_id' | 'conta_para' | 'agenda_item_id'>, items: AgendaItem[],
): BudgetUse | undefined {
  const cand = uses.filter((u) => (u.budget.group_id || u.budget.executivo) && chargesBudget(u.budget, iv, items))
  const rank = { ponto: 0, periodo: 1, sessao: 2 } as const
  cand.sort((a, b) => rank[a.budget.ambito] - rank[b.budget.ambito])
  return cand[0]
}

/** Tempo atribuído a uma nova intervenção (ms, ou null = sem limite). */
export function allocFor(
  type: InterventionType | undefined, uses: BudgetUse[],
  iv: Pick<Intervention, 'group_id' | 'conta_para' | 'agenda_item_id'>, items: AgendaItem[],
): { alloc_ms: number | null; origem: string } {
  if (type?.tempo_fixo_s != null) return { alloc_ms: type.tempo_fixo_s * 1000, origem: `Tempo fixo (${type.nome})` }
  const u = pickBudget(uses, iv, items)
  if (u && u.total_s != null) {
    return { alloc_ms: Math.max(0, u.total_s * 1000 - u.spent_ms), origem: 'Saldo da bolsa' }
  }
  return { alloc_ms: null, origem: 'Sem limite' }
}

/** Distribuição proporcional: mínimo por grupo + restante proporcional aos eleitos, arredondado a 15 s. */
export function proportional(groups: Group[], total_s: number, min_s: number): Map<string, number> {
  const out = new Map<string, number>()
  const seats = groups.reduce((s, g) => s + Math.max(0, g.n_eleitos), 0)
  const rest = Math.max(0, total_s - min_s * groups.length)
  for (const g of groups) {
    const v = min_s + (seats > 0 ? (rest * g.n_eleitos) / seats : rest / groups.length)
    out.set(g.id, Math.round(v / 15) * 15)
  }
  return out
}

// ---------------------------------------------------------------- avisos do Regimento (não bloqueiam)

export function regimentoWarnings(args: {
  type: InterventionType | undefined
  groupId: string | null
  itemId: string
  types: InterventionType[]
  queue: QueueEntry[]
  interventions: Intervention[]
  emRespostaA: string | null
}): string[] {
  const { type, groupId, itemId, types, queue, interventions, emRespostaA } = args
  const w: string[] = []
  if (!type) return w
  const codeOf = (id: string | null) => types.find((t) => t.id === id)?.codigo
  const sameItemSameType = (pred: (gid: string | null) => boolean) =>
    queue.filter((q) => q.agenda_item_id === itemId && q.estado !== 'retirado' && q.intervention_type_id === type.id && pred(q.group_id)).length +
    interventions.filter((i) => !i.anulada && i.agenda_item_id === itemId && i.intervention_type_id === type.id && !i.queue_id && pred(i.group_id)).length

  const max = type.regras.max_por_grupo_por_materia
  if (max && groupId && sameItemSameType((g) => g === groupId) >= max) {
    w.push(`Este grupo já tem ${max === 1 ? 'um' : max} ${type.nome.toLowerCase()} sobre esta matéria (o Regimento só admite ${max}).`)
  }
  if (type.regras.um_por_grupo && groupId && sameItemSameType((g) => g === groupId) >= 1) {
    w.push(`Já interveio um representante deste grupo neste ${type.nome.toLowerCase()}.`)
  }
  const naoApos = type.regras.nao_admitido_apos
  if (naoApos?.length) {
    const ref = emRespostaA
      ? interventions.find((i) => i.id === emRespostaA)
      : [...interventions].filter((i) => !i.anulada && i.agenda_item_id === itemId).sort((a, b) => (a.inicio ?? '').localeCompare(b.inicio ?? '')).pop()
    const c = codeOf(ref?.intervention_type_id ?? null)
    if (c && naoApos.includes(c)) {
      const n = types.find((t) => t.codigo === c)?.nome.toLowerCase()
      w.push(`O Regimento não admite ${type.nome.toLowerCase()} a ${n}.`)
    }
  }
  return w
}
