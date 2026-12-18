export type Periodo = 'abertura' | 'publico' | 'paod' | 'ordem_do_dia' | 'encerramento'
export const PERIODO_NOME: Record<Periodo, string> = {
  abertura: 'Abertura',
  publico: 'Período de Intervenção do Público',
  paod: 'Período Antes da Ordem do Dia',
  ordem_do_dia: 'Período da Ordem do Dia',
  encerramento: 'Encerramento',
}
export const PERIODO_CURTO: Record<Periodo, string> = {
  abertura: 'Abertura',
  publico: 'Público',
  paod: 'PAOD',
  ordem_do_dia: 'Ordem do Dia',
  encerramento: 'Encerramento',
}

export interface Theme {
  cores?: Partial<Record<'primaria' | 'secundaria' | 'destaque' | 'texto' | 'fundo' | 'fundo_escuro' | 'aviso' | 'excesso' | 'favor' | 'contra' | 'abstencao', string>>
  fontes?: { titulos?: string; texto?: string; google?: string }
  logo_claro?: string
  logo_escuro?: string
  logo_vertical?: string
  logo_vertical_escuro?: string
  brasao?: string
  css?: string
  sala_fundo?: string | null
}

export interface Assembly {
  id: string
  slug: string
  nome: string
  tipo: 'freguesia' | 'municipal'
  concelho: string | null
  theme: Theme
  powered_by: boolean
}
export interface Mandate { id: string; assembly_id: string; nome: string; ativo: boolean }
export interface Group {
  id: string; assembly_id: string; mandate_id: string; nome: string; sigla: string; cor: string; ordem: number; n_eleitos: number
}
export type Papel = 'deputado' | 'mesa_presidente' | 'mesa_secretario' | 'presidente_junta' | 'vogal_executivo'
export const PAPEL_NOME: Record<Papel, string> = {
  deputado: 'Deputado/a',
  mesa_presidente: 'Presidente da Mesa',
  mesa_secretario: 'Secretário/a da Mesa',
  presidente_junta: 'Presidente da Junta',
  vogal_executivo: 'Vogal do Executivo',
}
export interface Member {
  id: string; assembly_id: string; mandate_id: string; group_id: string | null; nome: string; nome_ecra: string | null
  papel: Papel; ativo: boolean; ordem: number
}
export type ContaPara = 'grupo' | 'executivo' | 'nenhum'
export interface InterventionType {
  id: string; assembly_id: string; codigo: string; nome: string; tempo_fixo_s: number | null; conta_para: ContaPara
  regras: {
    max_por_grupo_por_materia?: number
    nao_admitido_apos?: string[]
    um_por_grupo?: boolean
    liga_a_anterior?: boolean
    sugere?: string
  }
  ordem: number; ativo: boolean
}
export interface TemplateAgendaItem {
  key: string; parent?: string; periodo: Periodo; tipo: AgendaItem['tipo']; numero?: string; titulo: string
  fixo?: boolean; tempo_previsto_s?: number; so_cidadaos?: boolean
}
export interface TemplateBudget {
  ambito: Budget['ambito']; ambito_ref?: string | null; executivo?: boolean; segundos: number | null; segundos_alargamento?: number
}
export interface TemplateConfig { aviso_s?: number; agenda?: TemplateAgendaItem[]; budgets?: TemplateBudget[] }
export interface Template {
  id: string; assembly_id: string; nome: string; tipo_sessao: 'ordinaria' | 'extraordinaria'; config: TemplateConfig; ordem: number
}
export interface Session {
  id: string; assembly_id: string; mandate_id: string | null; tipo: 'ordinaria' | 'extraordinaria'
  convocada_por_cidadaos: boolean; titulo: string; data: string; local: string | null
  estado: 'preparacao' | 'em_curso' | 'suspensa' | 'encerrada'; template_id: string | null
  config: { aviso_s?: number; mostrar_saldos?: boolean }
}
export interface Sitting {
  id: string; assembly_id: string; session_id: string; numero: number; data: string; inicio_emissao: string | null; estado: string
}
export interface AgendaItem {
  id: string; assembly_id: string; session_id: string; parent_id: string | null; periodo: Periodo
  tipo: 'periodo' | 'ponto' | 'assunto' | 'fase'; numero: string | null; titulo: string; ordem: number
  tempo_previsto_s: number | null; fixo: boolean; estado: 'pendente' | 'em_curso' | 'concluido'
}
export interface Budget {
  id: string; assembly_id: string; session_id: string; ambito: 'sessao' | 'periodo' | 'ponto'; ambito_ref: string | null
  group_id: string | null; executivo: boolean; segundos: number | null; segundos_alargamento: number; alargado: boolean
}
export interface PublicSpeaker {
  id: string; assembly_id: string; session_id: string; nome: string; assunto: string | null; autoriza_nome: boolean
  ordem: number; estado: string
}
export interface Guest { id: string; assembly_id: string; session_id: string; nome: string; qualidade: string | null; mostrar_nome: boolean }
export interface QueueEntry {
  id: string; assembly_id: string; session_id: string; agenda_item_id: string
  member_id: string | null; guest_id: string | null; public_speaker_id: string | null; group_id: string | null
  intervention_type_id: string | null; em_resposta_a: string | null; ordem: number
  estado: 'inscrito' | 'retirado' | 'feito'; created_at?: string
}
export interface Intervention {
  id: string; assembly_id: string; session_id: string; sitting_id: string | null; agenda_item_id: string | null
  queue_id: string | null; member_id: string | null; guest_id: string | null; public_speaker_id: string | null
  group_id: string | null; intervention_type_id: string | null; conta_para: ContaPara | null; orador_nome: string | null
  em_resposta_a: string | null; inicio: string | null; fim: string | null; duracao_s: number | null; pausas_s: number
  atribuido_s: number | null; excesso_s: number; anulada: boolean
}
export interface Marker {
  id: string; assembly_id: string; session_id: string; sitting_id: string | null; tipo: string; titulo: string
  ref: string | null; ts: string
}
export type Voto = 'favor' | 'contra' | 'abstencao'
export const VOTO_NOME: Record<Voto, string> = { favor: 'A favor', contra: 'Contra', abstencao: 'Abstenção' }
export interface Vote {
  id: string; assembly_id: string; session_id: string; sitting_id: string | null; agenda_item_id: string | null
  titulo: string; estado: 'aberta' | 'fechada' | 'anulada'
  votos: Record<string, Voto>; presentes: string[]
  favor: number; contra: number; abstencao: number; resultado: string | null
  inicio: string; fim: string | null
}
export interface Attendance { sitting_id: string; member_id: string; presente: boolean; substitui_member_id: string | null }
/** Votação como aparece nos ecrãs: totais e um quadrado por membro, agrupados por grupo (sem nomes). */
export interface PublicVote {
  id: string
  titulo: string
  estado: 'aberta' | 'fechada'
  favor: number; contra: number; abstencao: number; nao_votou: number; presentes: number
  /** Mensagem final (ex.: "Ponto 2 aprovado por maioria") e o sentido, para a cor. */
  resultado: string | null
  sentido?: 'aprovado' | 'rejeitado' | 'empate' | null
  grupos: { sigla: string; nome: string; cor: string; votos: (Voto | null)[] }[]
}

export interface DisplayToken { assembly_id: string; kind: 'sala' | 'overlay' | 'operador'; token: string }

// ------------------------------------------------------------------ estado ao vivo

export type Screen = 'espera' | 'sessao' | 'intervalo' | 'suspensa' | 'encerrada'
export const SCREEN_NOME: Record<Screen, string> = {
  espera: 'A sessão vai começar',
  sessao: 'Sessão em curso',
  intervalo: 'Intervalo',
  suspensa: 'Sessão suspensa',
  encerrada: 'Sessão encerrada',
}

export interface TimerState {
  status: 'idle' | 'running' | 'paused'
  started_at: number | null // ms do servidor em que (re)começou a contar
  acc_ms: number // tempo acumulado antes de started_at
  alloc_ms: number | null // tempo atribuído (null = sem limite)
  paused_at: number | null
  pausas_ms: number
}

/** Contagem decrescente livre (intervalo, votação, tempo à parte): mesmas regras do cronómetro. */
export interface CountdownState extends TimerState {
  titulo: string | null
}

export type SpeakerKind = 'membro' | 'executivo' | 'convidado' | 'publico'
export interface PublicSpeakerView {
  kind: SpeakerKind
  nome: string
  qualidade?: string | null
  grupo?: { sigla: string; nome: string; cor: string } | null
  tipo: string
  public_speaker_id?: string
}
export interface PublicBalance { id: string; sigla: string; cor: string; total_ms: number | null; spent_ms: number; live: boolean }
export interface PublicView {
  screen: Screen
  mensagem?: string | null
  timer: TimerState | null
  countdown?: CountdownState | null
  votacao?: PublicVote | null
  aviso_ms: number
  speaker: PublicSpeakerView | null
  item: { periodo: string; numero: string | null; titulo: string; parent?: string | null } | null
  period: { nome: string; total_ms: number | null; max_ms: number | null; spent_ms: number; live: boolean } | null
  balances: PublicBalance[] | null
  assembly_nome?: string
  session_titulo?: string
}

export interface Overlay {
  visivel: boolean
  modo: 'orador' | 'ponto' | 'intervalo'
  posicao: 'inferior-esquerdo' | 'inferior-direito' | 'superior-esquerdo' | 'superior-direito'
  escala: number
  banner?: boolean
  /** Oráculo sem tempo (ex.: condução dos trabalhos): identifica quem fala, sem cronómetro. */
  ident?: OverlayIdent | null
  /** Relógio e brasão no canto superior esquerdo. */
  relogio?: boolean
  brasao?: boolean
}
export interface OverlayIdent {
  nome: string
  qualidade?: string | null
  legenda?: string | null
  grupo?: { sigla: string; nome: string; cor: string } | null
}

export interface LiveState {
  session_id: string
  sitting_id: string | null
  item_id: string | null
  intervention_id: string | null
  timer: TimerState
  countdown?: CountdownState | null
  /** Votação em curso (ou acabada de fechar) e se está nos ecrãs. */
  vote_id?: string | null
  vote_show?: boolean
  screen: Screen
  public: PublicView
}

export interface Snapshot {
  state: PublicView | Record<string, never>
  overlay: Overlay
  version: number
  overlay_version?: number
}
