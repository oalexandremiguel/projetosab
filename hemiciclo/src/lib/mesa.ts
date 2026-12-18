import { useSyncExternalStore } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { isClockSynced, onClockAdjust, serverNow } from './clock'
import { cacheGet, cacheSet, enqueue } from './offline'
import { IDLE_TIMER, elapsedMs, uuid } from './timer'
import { allocFor, budgetUses, flattenAgenda, pickBudget, rootItem } from './budgets'
import type {
  AgendaItem, Assembly, Budget, DisplayToken, Group, Guest, Intervention, InterventionType, LiveState, Marker,
  Member, Overlay, PublicBalance, PublicSpeaker, PublicSpeakerView, PublicView, QueueEntry, Screen, Session, Sitting, TimerState, OverlayIdent,
  Vote, Voto, Attendance, PublicVote,
} from './types'
import { PERIODO_NOME } from './types'

export interface MesaData {
  assembly: Assembly
  groups: Group[]
  members: Member[]
  types: InterventionType[]
  session: Session
  sittings: Sitting[]
  items: AgendaItem[]
  budgets: Budget[]
  queue: QueueEntry[]
  interventions: Intervention[]
  publicSpeakers: PublicSpeaker[]
  guests: Guest[]
  markers: Marker[]
  tokens: DisplayToken[]
  votes: Vote[]
  attendance: Attendance[]
}

const TABLE_KEY = {
  agenda_items: 'items', time_budgets: 'budgets', speaker_queue: 'queue', interventions: 'interventions',
  public_speakers: 'publicSpeakers', guests: 'guests', markers: 'markers', sittings: 'sittings', sessions: 'session',
  votes: 'votes',
} as const
type Table = keyof typeof TABLE_KEY

const DEFAULT_OVERLAY: Overlay = { visivel: false, modo: 'orador', posicao: 'inferior-esquerdo', escala: 1, banner: false }

export interface StartSpec {
  member_id?: string | null
  guest_id?: string | null
  public_speaker_id?: string | null
  type_id: string
  queue_id?: string | null
  em_resposta_a?: string | null
  item_id?: string | null
}

interface UndoSnap {
  label: string
  live: LiveState
  interventions: Intervention[]
  queue: QueueEntry[]
  items: AgendaItem[]
}

export class MesaStore {
  data: MesaData | null = null
  live: LiveState | null = null
  overlay: Overlay = DEFAULT_OVERLAY
  overlayVersion = 0
  version = 0
  error: string | null = null
  loading = true
  fromCache = false
  private resendLive = false
  undoStack: UndoSnap[] = []
  private listeners = new Set<() => void>()
  private rev = 0
  private channel: RealtimeChannel | null = null
  /** Linhas gravadas antes do primeiro acerto do relógio (a hora delas é provisória). */
  private provisional = new Map<string, Table>()
  private provisionalLive = false
  private offClock: () => void
  readonly sessionId: string

  constructor(sessionId: string) {
    this.sessionId = sessionId
    this.offClock = onClockAdjust((delta, first) => this.clockAdjusted(delta, first))
  }

  /**
   * O primeiro acerto do relógio chegou depois de a Mesa já ter marcado horas (ex.: iniciou um orador logo ao abrir).
   * Essas horas foram tiradas com uma correção provisória: desloca-as pelo erro, para que o tempo decorrido
   * fique igual ao real e todos os ecrãs (que já usam a hora certa) mostrem o mesmo valor.
   * Os acertos seguintes não mexem em nada: são correções reais e aplicam-se sozinhas.
   */
  private clockAdjusted(delta: number, first: boolean) {
    if (!first || !this.data || !this.live) return
    const shiftT = (t: TimerState): TimerState => ({
      ...t,
      started_at: t.started_at == null ? null : t.started_at + delta,
      paused_at: t.paused_at == null ? null : t.paused_at + delta,
    })
    const iso = (v: string | null | undefined) => (v ? new Date(new Date(v).getTime() + delta).toISOString() : v ?? null)
    const d = this.data
    for (const [id, table] of this.provisional) {
      if (table === 'markers') {
        const m = d.markers.find((x) => x.id === id)
        if (m) this.mutate('markers', { ...m, ts: iso(m.ts)! })
      } else if (table === 'interventions') {
        const iv = d.interventions.find((x) => x.id === id)
        if (iv) this.mutate('interventions', { ...iv, inicio: iso(iv.inicio), fim: iso(iv.fim) })
      } else if (table === 'sittings') {
        const st = d.sittings.find((x) => x.id === id)
        if (st?.inicio_emissao) this.mutate('sittings', { ...st, inicio_emissao: iso(st.inicio_emissao) })
      }
    }
    this.provisional.clear()
    if (this.provisionalLive) {
      this.live.timer = shiftT(this.live.timer)
      if (this.live.countdown) this.live.countdown = { ...this.live.countdown, ...shiftT(this.live.countdown) }
      for (const u of this.undoStack) {
        u.live.timer = shiftT(u.live.timer)
        if (u.live.countdown) u.live.countdown = { ...u.live.countdown, ...shiftT(u.live.countdown) }
      }
      this.provisionalLive = false
      this.push()
    }
  }

  // ------------------------------------------------------------ subscrição (React)
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  private emit() {
    this.rev++
    this.listeners.forEach((l) => l())
  }
  getRev = () => this.rev

  // ------------------------------------------------------------ carregamento
  async load() {
    this.loading = true
    this.emit()
    const cacheKey = 'mesa:' + this.sessionId
    try {
      const data = await this.fetchAll()
      this.data = data
      this.fromCache = false
      await cacheSet(cacheKey, data)
    } catch (e) {
      const cached = await cacheGet<MesaData>(cacheKey)
      if (cached) {
        this.data = { ...cached, votes: cached.votes ?? [], attendance: cached.attendance ?? [] }
        this.fromCache = true
      } else {
        this.error = 'Não foi possível carregar a sessão (sem ligação e sem cópia local).'
        this.loading = false
        this.emit()
        return
      }
      console.warn('[mesa] a usar cópia local', e)
    }
    await this.loadLive()
    this.subscribeRealtime()
    if (!this.live?.public || this.resendLive) this.push() // os ecrãs passam a mostrar o estado atual da Mesa
    this.resendLive = false
    this.loading = false
    this.emit()
  }

  private async fetchAll(): Promise<MesaData> {
    const s = supabase
    const { data: session, error: e1 } = await s.from('sessions').select('*').eq('id', this.sessionId).single()
    if (e1) throw e1
    const a = session.assembly_id
    const q = async <T,>(p: PromiseLike<{ data: T[] | null; error: unknown }>) => {
      const { data, error } = await p
      if (error) throw error
      return data ?? []
    }
    const [assembly, groups, members, types, sittings, items, budgets, queue, interventions, publicSpeakers, guests, markers, tokens, votes, attendance] =
      await Promise.all([
        s.from('assemblies').select('*').eq('id', a).single().then((r) => { if (r.error) throw r.error; return r.data as Assembly }),
        q<Group>(s.from('groups').select('*').eq('assembly_id', a).eq('mandate_id', session.mandate_id).order('ordem')),
        q<Member>(s.from('members').select('*').eq('assembly_id', a).eq('mandate_id', session.mandate_id).order('ordem')),
        q<InterventionType>(s.from('intervention_types').select('*').eq('assembly_id', a).eq('ativo', true).order('ordem')),
        q<Sitting>(s.from('sittings').select('*').eq('session_id', this.sessionId).order('numero')),
        q<AgendaItem>(s.from('agenda_items').select('*').eq('session_id', this.sessionId).order('ordem')),
        q<Budget>(s.from('time_budgets').select('*').eq('session_id', this.sessionId)),
        q<QueueEntry>(s.from('speaker_queue').select('*').eq('session_id', this.sessionId).order('ordem')),
        q<Intervention>(s.from('interventions').select('*').eq('session_id', this.sessionId).order('inicio')),
        q<PublicSpeaker>(s.from('public_speakers').select('*').eq('session_id', this.sessionId).order('ordem')),
        q<Guest>(s.from('guests').select('*').eq('session_id', this.sessionId)),
        q<Marker>(s.from('markers').select('*').eq('session_id', this.sessionId).order('ts')),
        q<DisplayToken>(s.from('display_tokens').select('*').eq('assembly_id', a)),
        q<Vote>(s.from('votes').select('*').eq('session_id', this.sessionId).order('inicio')).catch(() => [] as Vote[]),
        q<Attendance>(s.from('attendance').select('*').eq('assembly_id', a)).catch(() => [] as Attendance[]),
      ])
    return {
      assembly, groups, members, types, session: session as Session, sittings, items, budgets, queue,
      interventions: interventions.map(normIv), publicSpeakers, guests, markers, tokens, votes, attendance,
    }
  }

  private async loadLive() {
    const d = this.data!
    const localKey = 'live:' + this.sessionId
    const local = await cacheGet<{ live: LiveState; version: number; overlay: Overlay; overlayVersion: number }>(localKey)
    let remote: { state: LiveState; version: number; overlay: Overlay; overlay_version: number; session_id: string } | null = null
    try {
      const { data } = await supabase.from('live_state').select('*').eq('assembly_id', d.assembly.id).maybeSingle()
      remote = data
    } catch { /* offline */ }
    if (remote?.overlay) {
      this.overlay = { ...DEFAULT_OVERLAY, ...remote.overlay }
      this.overlayVersion = remote.overlay_version ?? 0
    } else if (local) {
      this.overlay = local.overlay
      this.overlayVersion = local.overlayVersion
    }
    const remoteOk = remote && remote.session_id === this.sessionId && remote.state?.session_id === this.sessionId
    if (local && (!remoteOk || local.version >= (remote?.version ?? 0))) {
      this.live = local.live
      this.version = local.version
      // estado local mais recente do que o do servidor (ex.: alterações feitas sem rede): reenviar
      if (!remoteOk || local.version > (remote?.version ?? 0)) this.resendLive = true
    } else if (remoteOk) {
      this.live = remote!.state
      this.version = remote!.version
    } else {
      this.live = {
        session_id: this.sessionId,
        sitting_id: d.sittings[d.sittings.length - 1]?.id ?? null,
        item_id: null,
        intervention_id: null,
        timer: { ...IDLE_TIMER },
        screen: 'espera',
        public: null as unknown as PublicView,
      }
    }
    // garante que existe uma reunião (sitting)
    if (!this.live.sitting_id) {
      const sit: Sitting = {
        id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, numero: d.sittings.length + 1,
        data: new Date().toISOString().slice(0, 10), inicio_emissao: null, estado: 'em_curso',
      }
      this.mutate('sittings', sit)
      this.live.sitting_id = sit.id
    }
  }

  private subscribeRealtime() {
    const d = this.data!
    // removeChannel (e não só unsubscribe): senão o cliente devolve o canal antigo com os handlers antigos
    if (this.channel) void supabase.removeChannel(this.channel)
    this.channel = supabase
      .channel('mesa:' + d.assembly.id, { config: { private: true } })
      .on('broadcast', { event: 'live' }, ({ payload }) => {
        const p = payload as { overlay: Overlay; overlay_version: number }
        if (p.overlay_version > this.overlayVersion) {
          this.overlay = { ...DEFAULT_OVERLAY, ...p.overlay }
          this.overlayVersion = p.overlay_version
          this.saveLocal()
          this.emit()
        }
      })
      .subscribe()
  }

  dispose() {
    this.offClock()
    if (this.channel) void supabase.removeChannel(this.channel)
    this.channel = null
  }

  // ------------------------------------------------------------ escrita local + fila
  mutate<T extends { id: string }>(table: Table, input: T) {
    const d = this.data!
    // campos auxiliares de ecrã (ex.: _depth) nunca vão para a base de dados
    const row = Object.fromEntries(Object.entries(input).filter(([k]) => !k.startsWith('_'))) as T
    const key = TABLE_KEY[table]
    if (key === 'session') {
      d.session = row as unknown as Session
    } else {
      const arr = d[key] as unknown as T[]
      const i = arr.findIndex((r) => r.id === row.id)
      if (i >= 0) arr[i] = row
      else arr.push(row)
    }
    if (!isClockSynced() && (table === 'markers' || table === 'interventions' || table === 'sittings')) this.provisional.set(row.id, table)
    enqueue({ id: uuid(), t: 'upsert', table, row: row as unknown as Record<string, unknown> })
    void cacheSet('mesa:' + this.sessionId, d)
    this.emit()
  }

  private saveLocal() {
    void cacheSet('live:' + this.sessionId, {
      live: this.live, version: this.version, overlay: this.overlay, overlayVersion: this.overlayVersion,
    })
  }

  /** Recalcula a vista pública e envia o estado (sem esperar pelo servidor). */
  push() {
    const d = this.data!
    const live = this.live!
    if (!isClockSynced()) this.provisionalLive = true
    live.public = this.publicView()
    this.version = Math.max(serverNow(), this.version + 1)
    enqueue({
      id: uuid(), t: 'state',
      row: { assembly_id: d.assembly.id, session_id: this.sessionId, version: this.version, state: live },
    })
    this.saveLocal()
    this.emit()
  }

  setOverlay(patch: Partial<Overlay>) {
    const d = this.data!
    this.overlay = { ...this.overlay, ...patch }
    this.overlayVersion = Math.max(serverNow(), this.overlayVersion + 1)
    enqueue({
      id: uuid(), t: 'overlay',
      row: { assembly_id: d.assembly.id, overlay: this.overlay, overlay_version: this.overlayVersion },
    })
    this.saveLocal()
    this.emit()
  }

  // ------------------------------------------------------------ derivados
  get items(): AgendaItem[] {
    return flattenAgenda(this.data?.items ?? [])
  }
  currentItem(): AgendaItem | undefined {
    return this.data?.items.find((i) => i.id === this.live?.item_id)
  }
  currentIntervention(): Intervention | undefined {
    return this.data?.interventions.find((i) => i.id === this.live?.intervention_id)
  }
  typeById(id: string | null | undefined) {
    return this.data?.types.find((t) => t.id === id)
  }
  typeByCode(code: string) {
    return this.data?.types.find((t) => t.codigo === code)
  }
  groupById(id: string | null | undefined) {
    return this.data?.groups.find((g) => g.id === id)
  }
  memberById(id: string | null | undefined) {
    return this.data?.members.find((m) => m.id === id)
  }
  activeInterventions() {
    return (this.data?.interventions ?? []).filter((i) => !i.anulada)
  }

  /** Consumo das bolsas. `now` incluído: conta também o que já decorreu da intervenção atual. */
  uses(now?: number) {
    const d = this.data!
    const cur = this.currentIntervention()
    const t = this.live?.timer
    const current = cur && t && t.status !== 'idle' ? { iv: cur, acc_ms: now == null ? t.acc_ms : elapsedMs(t, now) } : null
    return budgetUses(d.budgets, this.activeInterventions(), d.items, current)
  }

  /** Bolsa global do período do item atual. */
  periodUse(itemId = this.live?.item_id) {
    const d = this.data!
    const item = d.items.find((i) => i.id === itemId)
    if (!item) return undefined
    return this.uses().find((u) => u.budget.ambito === 'periodo' && u.budget.ambito_ref === item.periodo && !u.budget.group_id && !u.budget.executivo)
  }

  /** Saldos por grupo aplicáveis ao item atual. */
  groupBalances(itemId = this.live?.item_id): { group: Group; use: ReturnType<typeof pickBudget> }[] {
    const d = this.data!
    const uses = this.uses()
    return d.groups.map((g) => ({
      group: g,
      use: pickBudget(uses, { group_id: g.id, conta_para: 'grupo', agenda_item_id: itemId ?? null }, d.items),
    }))
  }
  executiveBalance(itemId = this.live?.item_id) {
    const d = this.data!
    return pickBudget(this.uses(), { group_id: null, conta_para: 'executivo', agenda_item_id: itemId ?? null }, d.items)
  }

  speakerName(iv: Pick<Intervention, 'member_id' | 'guest_id' | 'public_speaker_id'>): string {
    const d = this.data!
    if (iv.member_id) {
      const m = this.memberById(iv.member_id)
      return m?.nome_ecra || m?.nome || '—'
    }
    if (iv.guest_id) return d.guests.find((g) => g.id === iv.guest_id)?.nome ?? 'Convidado'
    if (iv.public_speaker_id) return d.publicSpeakers.find((p) => p.id === iv.public_speaker_id)?.nome ?? 'Munícipe'
    return '—'
  }

  private speakerView(iv: Intervention): PublicSpeakerView {
    const d = this.data!
    const tipo = this.typeById(iv.intervention_type_id)?.nome ?? 'Intervenção'
    if (iv.member_id) {
      const m = this.memberById(iv.member_id)
      const g = this.groupById(m?.group_id)
      const exec = m?.papel === 'presidente_junta' || m?.papel === 'vogal_executivo'
      return {
        kind: exec ? 'executivo' : 'membro',
        nome: m?.nome_ecra || m?.nome || '',
        qualidade: exec ? (m?.papel === 'presidente_junta' ? 'Presidente da Junta de Freguesia' : 'Vogal da Junta de Freguesia') : null,
        grupo: g ? { sigla: g.sigla, nome: g.nome, cor: g.cor } : null,
        tipo,
      }
    }
    if (iv.guest_id) {
      const g = d.guests.find((x) => x.id === iv.guest_id)
      return { kind: 'convidado', nome: g?.mostrar_nome ? g.nome : g?.qualidade ?? 'Convidado', qualidade: g?.qualidade, tipo }
    }
    const p = d.publicSpeakers.find((x) => x.id === iv.public_speaker_id)
    return {
      kind: 'publico', nome: p?.autoriza_nome ? p.nome : 'Munícipe', qualidade: 'Munícipe', tipo,
      public_speaker_id: iv.public_speaker_id ?? undefined,
    }
  }

  publicView(): PublicView {
    const d = this.data!
    const live = this.live!
    const item = this.currentItem()
    const parent = item?.parent_id ? d.items.find((i) => i.id === item.parent_id) : undefined
    const cur = this.currentIntervention()
    const t = live.timer
    const pu = this.periodUse()
    const showBalances = d.session.config?.mostrar_saldos !== false
    const balances: PublicBalance[] = this.groupBalances()
      .filter((b) => b.use && b.use.total_s != null)
      .map((b) => ({
        id: b.group.id, sigla: b.group.sigla, cor: b.group.cor,
        total_ms: b.use!.total_s! * 1000, spent_ms: b.use!.spent_ms, live: b.use!.live,
      }))
    return {
      screen: live.screen,
      timer: t.status === 'idle' ? null : t,
      countdown: live.countdown && live.countdown.status !== 'idle' ? live.countdown : null,
      votacao: live.vote_show ? this.publicVote() : null,
      aviso_ms: (d.session.config?.aviso_s ?? 30) * 1000,
      speaker: cur && t.status !== 'idle' ? this.speakerView(cur) : null,
      item: item
        ? {
            periodo: PERIODO_NOME[item.periodo],
            numero: item.numero ?? parent?.numero ?? null,
            titulo: item.tipo === 'periodo' ? '' : item.titulo,
            parent: parent && parent.tipo !== 'periodo' ? parent.titulo : null,
          }
        : null,
      period: pu
        ? { nome: PERIODO_NOME[item!.periodo], total_ms: pu.total_s != null ? pu.total_s * 1000 : null,
            max_ms: pu.max_s != null ? pu.max_s * 1000 : null, spent_ms: pu.spent_ms, live: pu.live }
        : null,
      balances: showBalances && balances.length ? balances : null,
      assembly_nome: d.assembly.nome,
      session_titulo: d.session.titulo,
    }
  }

  // ------------------------------------------------------------ desfazer
  private snap(label: string) {
    const d = this.data!
    this.undoStack.push({
      label,
      live: structuredClone(this.live!),
      interventions: structuredClone(d.interventions),
      queue: structuredClone(d.queue),
      items: structuredClone(d.items),
    })
    if (this.undoStack.length > 40) this.undoStack.shift()
  }

  undo() {
    const s = this.undoStack.pop()
    if (!s) return
    const d = this.data!
    // intervenções criadas depois do snapshot ficam anuladas; as alteradas voltam ao que eram
    for (const iv of d.interventions) {
      const before = s.interventions.find((x) => x.id === iv.id)
      if (!before) {
        if (!iv.anulada) this.mutate('interventions', { ...iv, anulada: true })
      } else if (JSON.stringify(before) !== JSON.stringify(iv)) {
        this.mutate('interventions', before)
      }
    }
    for (const q of d.queue) {
      const before = s.queue.find((x) => x.id === q.id)
      if (before && before.estado !== q.estado) this.mutate('speaker_queue', before)
    }
    for (const it of d.items) {
      const before = s.items.find((x) => x.id === it.id)
      if (before && before.estado !== it.estado) this.mutate('agenda_items', before)
    }
    this.live = s.live
    this.push()
  }
  get undoLabel() {
    return this.undoStack[this.undoStack.length - 1]?.label ?? null
  }

  // ------------------------------------------------------------ marcadores (capítulos)
  marker(tipo: string, titulo: string, ref: string | null = null, ts = serverNow()) {
    const d = this.data!
    this.mutate('markers', {
      id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, sitting_id: this.live!.sitting_id,
      tipo, titulo, ref, ts: new Date(ts).toISOString(),
    } satisfies Marker)
  }

  startBroadcast() {
    const d = this.data!
    const sit = d.sittings.find((s) => s.id === this.live!.sitting_id)
    if (!sit) return
    const now = serverNow()
    this.mutate('sittings', { ...sit, inicio_emissao: new Date(now).toISOString() })
    this.marker('emissao', 'Início da emissão', null, now)
  }

  // ------------------------------------------------------------ ações do cronómetro
  private finishCurrent(now: number) {
    const d = this.data!
    const live = this.live!
    const cur = this.currentIntervention()
    const t = live.timer
    if (!cur || t.status === 'idle') return
    const elapsed = elapsedMs(t, now)
    const pausas = t.pausas_ms + (t.status === 'paused' && t.paused_at ? now - t.paused_at : 0)
    this.mutate('interventions', {
      ...cur,
      fim: new Date(now).toISOString(),
      duracao_s: Math.round(elapsed) / 1000,
      pausas_s: Math.round(pausas) / 1000,
      atribuido_s: t.alloc_ms == null ? null : t.alloc_ms / 1000,
      excesso_s: t.alloc_ms == null ? 0 : Math.max(0, elapsed - t.alloc_ms) / 1000,
    })
    if (cur.queue_id) {
      const q = d.queue.find((x) => x.id === cur.queue_id)
      if (q) this.mutate('speaker_queue', { ...q, estado: 'feito' })
    }
    live.timer = { ...IDLE_TIMER }
    live.intervention_id = null
  }

  start(spec: StartSpec) {
    const d = this.data!
    const live = this.live!
    const now = serverNow()
    this.snap('Iniciar orador')
    this.finishCurrent(now)
    const itemId = spec.item_id ?? live.item_id
    if (itemId && itemId !== live.item_id) this.setItemInternal(itemId, now)
    const type = this.typeById(spec.type_id)
    const member = this.memberById(spec.member_id)
    const exec = member?.papel === 'presidente_junta' || member?.papel === 'vogal_executivo'
    const conta = type?.conta_para === 'grupo' && exec ? 'executivo' : type?.conta_para ?? 'grupo'
    const iv: Intervention = {
      id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, sitting_id: live.sitting_id,
      agenda_item_id: live.item_id, queue_id: spec.queue_id ?? null,
      member_id: spec.member_id ?? null, guest_id: spec.guest_id ?? null, public_speaker_id: spec.public_speaker_id ?? null,
      group_id: member?.group_id ?? null, intervention_type_id: spec.type_id, conta_para: conta,
      orador_nome: null, em_resposta_a: spec.em_resposta_a ?? null,
      inicio: new Date(now).toISOString(), fim: null, duracao_s: null, pausas_s: 0, atribuido_s: null, excesso_s: 0, anulada: false,
    }
    iv.orador_nome = this.speakerName(iv)
    const { alloc_ms } = allocFor(type, this.uses(now), iv, d.items)
    iv.atribuido_s = alloc_ms == null ? null : alloc_ms / 1000
    this.mutate('interventions', iv)
    const q = spec.queue_id ? d.queue.find((x) => x.id === spec.queue_id) : undefined
    if (q && q.estado === 'inscrito') this.mutate('speaker_queue', { ...q, estado: 'feito' })
    live.intervention_id = iv.id
    live.timer = { status: 'running', started_at: now, acc_ms: 0, alloc_ms, paused_at: null, pausas_ms: 0 }
    if (live.screen !== 'sessao') live.screen = 'sessao'
    this.push()
    // um orador com tempo substitui o oráculo sem tempo
    if (this.overlay.ident) this.setOverlay({ ident: null })
  }

  // ------------------------------------------------------------ votações

  /** Membros com direito de voto (Mesa e eleitos; o executivo não vota), pela ordem dos grupos. */
  voters(): Member[] {
    const d = this.data!
    const gOrder = new Map(d.groups.map((g, i) => [g.id, i]))
    return d.members
      .filter((m) => m.ativo && (m.papel === 'deputado' || m.papel === 'mesa_presidente' || m.papel === 'mesa_secretario'))
      .sort((a, b) => (gOrder.get(a.group_id ?? '') ?? 999) - (gOrder.get(b.group_id ?? '') ?? 999) || a.ordem - b.ordem)
  }

  /** Presentes segundo o registo de presenças da reunião atual (sem registo, conta como presente). */
  presentVoters(): Member[] {
    const d = this.data!
    const sit = this.live?.sitting_id ?? d.sittings[d.sittings.length - 1]?.id
    const att = new Map((d.attendance ?? []).filter((a) => a.sitting_id === sit).map((a) => [a.member_id, a.presente]))
    return this.voters().filter((m) => att.get(m.id) !== false)
  }

  currentVote(): Vote | undefined {
    const id = this.live?.vote_id
    return id ? this.data?.votes.find((v) => v.id === id) : undefined
  }

  static voteResult(v: Pick<Vote, 'favor' | 'contra' | 'abstencao'>): string | null {
    const { favor, contra, abstencao } = v
    if (favor + contra + abstencao === 0) return null
    if (favor > contra) return contra === 0 && abstencao === 0 ? 'Aprovado por unanimidade' : 'Aprovado por maioria'
    if (contra > favor) return favor === 0 && abstencao === 0 ? 'Rejeitado por unanimidade' : 'Rejeitado por maioria'
    return 'Empate'
  }

  /** Mensagem do resultado com o ponto votado: "Ponto 2 aprovado por maioria", "Ponto 3 rejeitado por unanimidade"… */
  voteMessage(v: Vote): { texto: string; sentido: 'aprovado' | 'rejeitado' | 'empate' } | null {
    const r = MesaStore.voteResult(v)
    if (!r) return null
    const d = this.data!
    const it = d.items.find((i) => i.id === v.agenda_item_id)
    const parent = it?.parent_id ? d.items.find((i) => i.id === it.parent_id) : undefined
    const numero = it?.numero ?? parent?.numero ?? null
    const sujeito = numero ? `Ponto ${numero}` : null
    if (r === 'Empate') return { texto: sujeito ? `${sujeito}: empate na votação` : 'Empate na votação', sentido: 'empate' }
    const sentido = r.startsWith('Aprovado') ? 'aprovado' : 'rejeitado'
    return { texto: sujeito ? `${sujeito} ${r.charAt(0).toLowerCase()}${r.slice(1)}` : r, sentido }
  }

  private saveVote(v: Vote) {
    const presentes = new Set(v.presentes)
    const votos = Object.fromEntries(Object.entries(v.votos).filter(([id]) => presentes.has(id))) as Record<string, Voto>
    const n = (t: Voto) => Object.values(votos).filter((x) => x === t).length
    const row: Vote = { ...v, votos, favor: n('favor'), contra: n('contra'), abstencao: n('abstencao') }
    row.resultado = MesaStore.voteResult(row)
    this.mutate('votes', row)
    this.push()
  }

  voteOpen(titulo: string) {
    const d = this.data!
    const live = this.live!
    const now = serverNow()
    const v: Vote = {
      id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, sitting_id: live.sitting_id,
      agenda_item_id: live.item_id, titulo: titulo.trim() || 'Votação', estado: 'aberta',
      votos: {}, presentes: this.presentVoters().map((m) => m.id),
      favor: 0, contra: 0, abstencao: 0, resultado: null, inicio: new Date(now).toISOString(), fim: null,
    }
    live.vote_id = v.id
    live.vote_show = true
    this.marker('votacao', 'Votação: ' + v.titulo, v.id, now)
    this.saveVote(v)
  }

  private editVote(fn: (v: Vote) => Vote) {
    const v = this.currentVote()
    if (!v) return
    this.saveVote(fn({ ...v, votos: { ...v.votos }, presentes: [...v.presentes] }))
  }

  voteSet(memberId: string, voto: Voto | null) {
    this.editVote((v) => {
      if (voto && v.votos[memberId] !== voto) v.votos[memberId] = voto
      else delete v.votos[memberId]
      return v
    })
  }
  /** O mesmo sentido de voto para vários membros (um grupo inteiro ou todos). */
  voteMany(memberIds: string[], voto: Voto) {
    this.editVote((v) => { for (const id of memberIds) if (v.presentes.includes(id)) v.votos[id] = voto; return v })
  }
  voteClear() { this.editVote((v) => ({ ...v, votos: {} })) }
  voteTitle(titulo: string) { this.editVote((v) => ({ ...v, titulo })) }
  votePresent(memberId: string, presente: boolean) {
    this.editVote((v) => {
      v.presentes = presente ? [...new Set([...v.presentes, memberId])] : v.presentes.filter((x) => x !== memberId)
      return v
    })
  }
  voteClose() { this.editVote((v) => ({ ...v, estado: 'fechada', fim: new Date(serverNow()).toISOString() })) }
  voteReopen() { this.editVote((v) => ({ ...v, estado: 'aberta', fim: null })) }
  voteShow(show: boolean) {
    if (!this.live) return
    this.live.vote_show = show
    this.push()
  }
  /** Anula a votação em curso (fica registada como anulada). */
  voteCancel() {
    const v = this.currentVote()
    if (v) this.mutate('votes', { ...v, estado: 'anulada', fim: new Date(serverNow()).toISOString() })
    this.live!.vote_id = null
    this.live!.vote_show = false
    this.push()
  }
  /** Termina: tira dos ecrãs e liberta a Mesa para a votação seguinte. */
  voteDone() {
    this.live!.vote_id = null
    this.live!.vote_show = false
    this.push()
  }

  private publicVote(): PublicVote | null {
    const d = this.data!
    const v = this.currentVote()
    if (!v || v.estado === 'anulada') return null
    const pres = new Set(v.presentes)
    const membros = this.voters().filter((m) => pres.has(m.id))
    const grupos: PublicVote['grupos'] = []
    for (const g of d.groups) {
      const ms = membros.filter((m) => m.group_id === g.id)
      if (ms.length) grupos.push({ sigla: g.sigla, nome: g.nome, cor: g.cor, votos: ms.map((m) => v.votos[m.id] ?? null) })
    }
    const sem = membros.filter((m) => !m.group_id || !d.groups.some((g) => g.id === m.group_id))
    if (sem.length) grupos.push({ sigla: 'IND', nome: 'Independentes', cor: '#64748b', votos: sem.map((m) => v.votos[m.id] ?? null) })
    const votaram = v.favor + v.contra + v.abstencao
    return {
      id: v.id, titulo: v.titulo, estado: v.estado === 'fechada' ? 'fechada' : 'aberta',
      favor: v.favor, contra: v.contra, abstencao: v.abstencao, nao_votou: membros.length - votaram, presentes: membros.length,
      resultado: v.estado === 'fechada' ? (this.voteMessage(v)?.texto ?? null) : null,
      sentido: v.estado === 'fechada' ? (this.voteMessage(v)?.sentido ?? null) : null, grupos,
    }
  }

  /** Pessoas que podem ser identificadas no oráculo sem tempo: Mesa primeiro, depois executivo e eleitos. */
  identOptions(): { id: string; ident: OverlayIdent }[] {
    const d = this.data!
    const orgao = d.assembly.tipo === 'municipal' ? 'Assembleia Municipal' : 'Assembleia de Freguesia'
    const exec = d.assembly.tipo === 'municipal' ? 'Câmara Municipal' : 'Junta de Freguesia'
    const rank: Record<string, number> = { mesa_presidente: 0, mesa_secretario: 1, presidente_junta: 2, vogal_executivo: 3, deputado: 4 }
    return d.members
      .filter((m) => m.ativo)
      .sort((a, b) => rank[a.papel] - rank[b.papel] || a.ordem - b.ordem)
      .map((m) => {
        const g = this.groupById(m.group_id)
        const qualidade = {
          mesa_presidente: `Presidente da ${orgao}`,
          mesa_secretario: `Secretário/a da Mesa da ${orgao}`,
          presidente_junta: `Presidente da ${exec}`,
          vogal_executivo: `Vogal da ${exec}`,
          deputado: g?.nome ?? null,
        }[m.papel]
        return {
          id: m.id,
          ident: {
            nome: m.nome_ecra || m.nome, qualidade,
            legenda: m.papel === 'mesa_presidente' ? 'Condução dos trabalhos' : null,
            grupo: m.papel === 'deputado' && g ? { sigla: g.sigla, nome: g.nome, cor: g.cor } : null,
          },
        }
      })
  }

  startFromQueue(q: QueueEntry) {
    this.start({
      member_id: q.member_id, guest_id: q.guest_id, public_speaker_id: q.public_speaker_id,
      type_id: q.intervention_type_id ?? this.typeByCode('intervencao')!.id, queue_id: q.id,
      em_resposta_a: q.em_resposta_a, item_id: q.agenda_item_id,
    })
  }

  pauseResume() {
    const live = this.live!
    const t = live.timer
    const now = serverNow()
    if (t.status === 'running') {
      this.snap('Pausar')
      live.timer = { ...t, status: 'paused', acc_ms: elapsedMs(t, now), started_at: null, paused_at: now }
    } else if (t.status === 'paused') {
      this.snap('Retomar')
      live.timer = { ...t, status: 'running', started_at: now, pausas_ms: t.pausas_ms + (t.paused_at ? now - t.paused_at : 0), paused_at: null }
    } else return
    this.push()
  }

  stop() {
    if (this.live!.timer.status === 'idle') return
    this.snap('Terminar')
    this.finishCurrent(serverNow())
    this.push()
  }

  adjust(deltaMs: number) {
    const live = this.live!
    const t = live.timer
    if (t.status === 'idle') return
    this.snap(deltaMs > 0 ? '+30 s' : '−30 s')
    const now = serverNow()
    const base = t.alloc_ms ?? Math.ceil(elapsedMs(t, now) / 1000) * 1000
    live.timer = { ...t, alloc_ms: Math.max(0, base + deltaMs) }
    this.push()
  }

  setAlloc(ms: number | null) {
    const live = this.live!
    if (live.timer.status === 'idle') return
    this.snap('Alterar tempo')
    live.timer = { ...live.timer, alloc_ms: ms }
    this.push()
  }

  // ------------------------------------------------------------ contagem decrescente livre
  /** Inicia (ou reinicia) uma contagem decrescente de `ms`. */
  countdownStart(ms: number, titulo: string | null) {
    const live = this.live!
    this.snap('Contagem decrescente')
    live.countdown = { status: 'running', started_at: serverNow(), acc_ms: 0, alloc_ms: Math.max(0, ms), paused_at: null, pausas_ms: 0, titulo: titulo || null }
    this.push()
  }
  /** Muda o tempo que falta, sem parar a contagem (ou inicia-a, se não houver nenhuma). */
  countdownSet(ms: number, titulo: string | null) {
    const live = this.live!
    const c = live.countdown
    if (!c || c.status === 'idle') return this.countdownStart(ms, titulo)
    this.snap('Acertar contagem')
    live.countdown = { ...c, alloc_ms: elapsedMs(c, serverNow()) + Math.max(0, ms), titulo: titulo || null }
    this.push()
  }
  countdownPauseResume() {
    const live = this.live!
    const c = live.countdown
    if (!c) return
    const now = serverNow()
    if (c.status === 'running') {
      this.snap('Pausar contagem')
      live.countdown = { ...c, status: 'paused', acc_ms: elapsedMs(c, now), started_at: null, paused_at: now }
    } else if (c.status === 'paused') {
      this.snap('Retomar contagem')
      live.countdown = { ...c, status: 'running', started_at: now, pausas_ms: c.pausas_ms + (c.paused_at ? now - c.paused_at : 0), paused_at: null }
    } else return
    this.push()
  }
  countdownAdjust(deltaMs: number) {
    const live = this.live!
    const c = live.countdown
    if (!c || c.status === 'idle') return
    this.snap(deltaMs > 0 ? 'Contagem +30 s' : 'Contagem −30 s')
    live.countdown = { ...c, alloc_ms: Math.max(0, (c.alloc_ms ?? 0) + deltaMs) }
    this.push()
  }
  countdownStop() {
    const live = this.live!
    if (!live.countdown) return
    this.snap('Parar contagem')
    live.countdown = null
    this.push()
  }

  nextInQueue(): QueueEntry | undefined {
    const d = this.data!
    return d.queue
      .filter((q) => q.agenda_item_id === this.live!.item_id && q.estado === 'inscrito')
      .sort((a, b) => a.ordem - b.ordem)[0]
  }

  next() {
    const n = this.nextInQueue()
    if (n) this.startFromQueue(n)
    else this.stop()
  }

  private setItemInternal(id: string, now: number) {
    const d = this.data!
    const live = this.live!
    const prev = d.items.find((i) => i.id === live.item_id)
    const item = d.items.find((i) => i.id === id)
    if (!item) return
    if (prev && prev.id !== id && prev.estado === 'em_curso') this.mutate('agenda_items', { ...prev, estado: 'concluido' })
    if (item.estado !== 'em_curso') this.mutate('agenda_items', { ...item, estado: 'em_curso' })
    // capítulo: período ou ponto (fases e assuntos não criam capítulo próprio)
    const prevRoot = rootItem(d.items, prev?.id)
    if (item.tipo === 'periodo' || item.tipo === 'ponto') {
      const titulo = item.tipo === 'ponto' && item.numero ? `Ponto ${item.numero} — ${item.titulo}` : item.titulo
      this.marker(item.tipo, titulo, item.id, now)
    } else if (item.tipo === 'assunto') {
      this.marker('assunto', item.titulo, item.id, now)
    } else if (prevRoot?.periodo !== item.periodo) {
      this.marker('periodo', PERIODO_NOME[item.periodo], item.id, now)
    }
    live.item_id = id
  }

  setItem(id: string) {
    if (id === this.live!.item_id) return
    const now = serverNow()
    this.snap('Mudar de ponto')
    this.finishCurrent(now)
    this.setItemInternal(id, now)
    if (this.live!.screen === 'espera') this.live!.screen = 'sessao'
    this.push()
  }

  stepItem(dir: 1 | -1) {
    const list = this.items
    const i = list.findIndex((x) => x.id === this.live!.item_id)
    const n = list[Math.max(0, Math.min(list.length - 1, i + dir))]
    if (n) this.setItem(n.id)
  }

  setScreen(screen: Screen) {
    const live = this.live!
    if (live.screen === screen) return
    const now = serverNow()
    this.snap('Mudar ecrã')
    if (screen === 'intervalo' || screen === 'suspensa' || screen === 'encerrada') {
      // pausa (não termina) quem está a falar
      if (live.timer.status === 'running') {
        live.timer = { ...live.timer, status: 'paused', acc_ms: elapsedMs(live.timer, now), started_at: null, paused_at: now }
      }
      if (screen === 'encerrada') this.finishCurrent(now)
      this.marker(screen, screen === 'intervalo' ? 'Intervalo' : screen === 'suspensa' ? 'Sessão suspensa' : 'Encerramento', null, now)
    } else if (screen === 'sessao' && (live.screen === 'intervalo' || live.screen === 'suspensa')) {
      this.marker('retoma', 'Retoma dos trabalhos', null, now)
    }
    live.screen = screen
    const d = this.data!
    const estado = screen === 'encerrada' ? 'encerrada' : screen === 'suspensa' ? 'suspensa' : screen === 'espera' ? d.session.estado : 'em_curso'
    if (estado !== d.session.estado) this.mutate('sessions', { ...d.session, estado })
    this.push()
  }

  extendBudget(b: Budget) {
    this.snap('Alargar período')
    this.mutate('time_budgets', { ...b, alargado: !b.alargado })
    this.push()
  }

  setShowBalances(v: boolean) {
    const d = this.data!
    this.mutate('sessions', { ...d.session, config: { ...d.session.config, mostrar_saldos: v } })
    this.push()
  }

  // ------------------------------------------------------------ inscrições
  addToQueue(e: Omit<QueueEntry, 'id' | 'assembly_id' | 'session_id' | 'ordem' | 'estado'>) {
    const d = this.data!
    const max = Math.max(0, ...d.queue.filter((q) => q.agenda_item_id === e.agenda_item_id).map((q) => q.ordem))
    const row: QueueEntry = {
      ...e, id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, ordem: max + 1, estado: 'inscrito',
      created_at: new Date(serverNow()).toISOString(),
    }
    this.mutate('speaker_queue', row)
    return row
  }
  withdraw(q: QueueEntry) {
    this.mutate('speaker_queue', { ...q, estado: 'retirado' })
  }
  move(q: QueueEntry, dir: -1 | 1) {
    const d = this.data!
    const list = d.queue.filter((x) => x.agenda_item_id === q.agenda_item_id && x.estado === 'inscrito').sort((a, b) => a.ordem - b.ordem)
    const i = list.findIndex((x) => x.id === q.id)
    const j = i + dir
    if (j < 0 || j >= list.length) return
    const other = list[j]
    this.mutate('speaker_queue', { ...q, ordem: other.ordem })
    this.mutate('speaker_queue', { ...other, ordem: q.ordem })
  }

  addAgendaChild(parent: AgendaItem, titulo: string, tipo: AgendaItem['tipo'] = 'assunto') {
    const d = this.data!
    const siblings = d.items.filter((i) => i.parent_id === parent.id)
    const row: AgendaItem = {
      id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, parent_id: parent.id, periodo: parent.periodo,
      tipo, numero: null, titulo, ordem: Math.max(0, ...siblings.map((s) => s.ordem)) + 1, tempo_previsto_s: null,
      fixo: false, estado: 'pendente',
    }
    this.mutate('agenda_items', row)
    return row
  }

  addPublicSpeaker(nome: string, assunto: string, autoriza: boolean) {
    const d = this.data!
    const row: PublicSpeaker = {
      id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, nome, assunto: assunto || null,
      autoriza_nome: autoriza, ordem: d.publicSpeakers.length + 1, estado: 'inscrito',
    }
    this.mutate('public_speakers', row)
    return row
  }

  addGuest(nome: string, qualidade: string, mostrar: boolean) {
    const d = this.data!
    const row: Guest = { id: uuid(), assembly_id: d.assembly.id, session_id: this.sessionId, nome, qualidade: qualidade || null, mostrar_nome: mostrar }
    this.mutate('guests', row)
    return row
  }
}

function normIv(i: Intervention): Intervention {
  return {
    ...i,
    duracao_s: i.duracao_s == null ? null : Number(i.duracao_s),
    pausas_s: Number(i.pausas_s ?? 0),
    atribuido_s: i.atribuido_s == null ? null : Number(i.atribuido_s),
    excesso_s: Number(i.excesso_s ?? 0),
  }
}

const stores = new Map<string, MesaStore>()
export function getMesaStore(sessionId: string) {
  let s = stores.get(sessionId)
  if (!s) {
    s = new MesaStore(sessionId)
    stores.set(sessionId, s)
    void s.load()
  }
  return s
}

/** Descarta a Mesa em memória (a próxima abertura volta a ler tudo do servidor). */
export function dropMesaStore(sessionId: string) {
  stores.get(sessionId)?.dispose()
  stores.delete(sessionId)
}

export function useMesa(store: MesaStore) {
  useSyncExternalStore(store.subscribe, store.getRev)
  return store
}
