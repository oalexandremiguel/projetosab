// Are&Be · Plataforma interna — Concursos públicos
// Recolhe concursos da área (eventos, espetáculos, artistas, som/luz/vídeo, audiovisual, comunicação e marketing):
//  · TED (Jornal Oficial da UE) — pesquisa pública, sem chave; anúncios de concurso e de adjudicação de entidades portuguesas
//  · Diário da República — anúncios de procedimento publicados nos dados abertos do portal BASE (dados.gov.pt), lidos em fluxo
// POST com cabeçalho x-tenders-secret (agendamento diário) ou com sessão de membro { action: "sync" }
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-tenders-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// CPV da área (o TED inclui os códigos "filhos"; no DR compara-se pelo prefixo significativo)
const CPV_TED = ["79950000", "79341000", "79342000", "79416000", "79822500", "92111000", "92210000", "92220000", "92310000", "92320000", "92340000", "92370000", "51313000"];
const CPV_PREFIX = CPV_TED.map((c) => c.replace(/0+$/, ""));
const CPV_NAMES: Record<string, string> = {
  "7995": "Eventos, festivais, feiras e exposições", "79341": "Publicidade", "79342": "Marketing", "79416": "Relações públicas", "798225": "Design gráfico",
  "92111": "Produção de filmes e vídeo", "9221": "Rádio", "9222": "Televisão", "9231": "Serviços artísticos", "9232": "Exploração de salas de espetáculo",
  "9234": "Espetáculos e dança", "9237": "Técnicos de som", "51313": "Instalação de som",
};
// palavras-chave (apanham concursos com CPV genérico, ex. "serviços recreativos")
const KW = /(espet[aá]culo|concerto|festival|festas? (de|do|da|populares|concelhias|da cidade)|\bevento|anima[cç][aã]o (musical|cultural|de rua)|artistas?\b|\bm[uú]sicos?\b|som e (luz|ilumina)|sonoriza[cç][aã]o|ilumina[cç][aã]o c[eé]nica|\bpalco|r[eé]veillon|passagem de ano|streaming|transmiss[aã]o em direto|stand.?up|com[eé]dia|\bdj\b|programa[cç][aã]o cultural|marchas populares|feira medieval|natal (na|em)|arraial)/i;
// coisas que não são da área mesmo com palavras parecidas
const NOT = /(empreitada|constru[cç][aã]o|requalifica|repara[cç][aã]o|pavimenta|seguro|combust[ií]vel|refei[cç][oõ]es|res[ií]duos|casino|jogos de fortuna|ilumina[cç][aã]o p[uú]blica|merchandising|impress[aã]o)/i;
// fora da área mesmo com CPV de eventos (ex.: limpeza, vigilância ou sanitários "de eventos")
const NEVER = /(limpeza|higieniza|vigil[aâ]ncia|seguran[cç]a (humana|privada|e vigil)|sanit[aá]rios|alojamento|relva|compostagem|conserva[cç][aã]o e restauro|restauro|eletricista|ilumina[cç][oõ]es (festivas|de natal)|concess[aã]o de uso privado|transporte de passageiros|refei[cç][oõ]es|catering)/i;

const cpvMatch = (codes: string[]) => codes.some((c) => CPV_PREFIX.some((p) => String(c).replace(/\D/g, "").startsWith(p)));
const cpvLabel = (codes: string[]) => { for (const c of codes) { const d = String(c).replace(/\D/g, ""); const p = CPV_PREFIX.find((x) => d.startsWith(x)); if (p) return CPV_NAMES[p]; } return null; };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dmy = (s: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(s || "")); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const tdate = (s: unknown) => { const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s || "")); return m ? m[1] : null; };
// campos multilíngua do TED: { por: "texto" } ou { por: ["texto"] }
const por = (v: any) => { if (!v) return null; if (Array.isArray(v)) return v[0] ?? null; if (typeof v !== "object") return v; const x = v.por ?? v.eng ?? Object.values(v)[0]; return Array.isArray(x) ? (x[0] ?? null) : (x ?? null); };
const first = (v: any) => (Array.isArray(v) ? v[0] : v) ?? null;
const UNIT: Record<string, string> = { MONTH: "meses", DAY: "dias", YEAR: "anos", WEEK: "semanas" };

/* ---------- resumo automático (a partir do anúncio) ---------- */
function summarize(t: any) {
  const L: string[] = [];
  if (t.description) L.push(`O que é pedido: ${t.description}`);
  else L.push(`O que é pedido: ${t.title}`);
  if (t.buyer_name) L.push(`Entidade: ${t.buyer_name}${t.buyer_city ? ` (${t.buyer_city})` : ""}`);
  if (t.procedure) L.push(`Procedimento: ${t.procedure}`);
  if (t.base_price) L.push(`Preço base: ${Number(t.base_price).toLocaleString("pt-PT", { maximumFractionDigits: 2 })} € s/ IVA`);
  if (t.deadline) L.push(`Entrega de propostas até: ${t.deadline.split("-").reverse().join("/")}`);
  if (t.duration) L.push(`Duração do contrato: ${t.duration}`);
  if (t.award_criteria) L.push(`Critério de adjudicação: ${t.award_criteria}`);
  L.push(t.docs_url ? `Documentação: as peças do procedimento (programa do procedimento e caderno de encargos, com os documentos a apresentar) estão no link "Peças do procedimento".` : `Documentação: consultar o anúncio e a plataforma da entidade.`);
  return L.join("\n");
}

/* ---------- TED ---------- */
const TED_FIELDS = ["publication-number", "notice-type", "notice-title", "buyer-name", "buyer-email", "buyer-city", "publication-date", "deadline-receipt-tender-date-lot",
  "classification-cpv", "procedure-type", "description-lot", "duration-period-value-lot", "duration-period-unit-lot", "document-url-lot", "submission-url-lot",
  "estimated-value-lot", "award-criterion-name-lot"];
const PROC: Record<string, string> = { open: "Concurso público", restricted: "Concurso limitado", "neg-w-call": "Negociação com publicação", "neg-wo-call": "Ajuste direto / negociação sem publicação", "oth-single": "Outro (procedimento simples)", comp_dial: "Diálogo concorrencial", innovation: "Parceria para a inovação" };
async function ted(since: string, log: string[]) {
  const rows: any[] = [];
  const q = `buyer-country=PRT AND classification-cpv IN (${CPV_TED.join(" ")}) AND publication-date>=${since.replaceAll("-", "")}`;
  for (let page = 1; page <= 8; page++) {
    const r = await fetch("https://api.ted.europa.eu/v3/notices/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q, fields: TED_FIELDS, limit: 100, page, scope: "ALL" }) });
    if (!r.ok) { log.push(`TED: ${r.status} ${(await r.text()).slice(0, 200)}`); break; }
    const j = await r.json();
    const list = j.notices || [];
    for (const n of list) {
      const type = String(n["notice-type"] || "");
      const kind = /^can/.test(type) ? "adjudicacao" : /^(cn|pin-cfc)/.test(type) ? "aberto" : /^corr/.test(type) ? "alteracao" : "outro";
      const title = String(por(n["notice-title"]) || "").replace(/^Portugal\s*[–-]\s*/, "");
      const dv = first(n["duration-period-value-lot"]), du = first(n["duration-period-unit-lot"]);
      const t: any = {
        source: "ted", ext_id: String(n["publication-number"]), kind, title: title.slice(0, 500),
        buyer_name: por(n["buyer-name"]), buyer_email: first(n["buyer-email"]), buyer_city: por(n["buyer-city"]),
        description: (por(n["description-lot"]) || null)?.slice(0, 3000) || null,
        cpvs: [...new Set((n["classification-cpv"] || []).map(String))],
        base_price: Number(first(n["estimated-value-lot"])) || null,
        published_on: tdate(n["publication-date"]), deadline: tdate(first(n["deadline-receipt-tender-date-lot"])),
        duration: dv ? `${dv} ${UNIT[String(du)] || String(du || "").toLowerCase()}` : null,
        procedure: PROC[String(n["procedure-type"])] || n["procedure-type"] || null,
        award_criteria: (n["award-criterion-name-lot"]?.por || []).filter(Boolean).slice(0, 4).join(", ") || null,
        docs_url: first(n["document-url-lot"]), submit_url: first(n["submission-url-lot"]),
        notice_url: `https://ted.europa.eu/pt/notice/-/detail/${n["publication-number"]}`,
      };
      t.match = cpvLabel(t.cpvs) || "Palavra-chave";
      if ((NOT.test(t.title) && !cpvMatch(t.cpvs)) || NEVER.test(t.title)) continue;
      t.summary = summarize(t);
      rows.push(t);
    }
    if (list.length < 100) break;
  }
  log.push(`TED: ${rows.length} anúncios`);
  return rows;
}

/* ---------- Diário da República (dados abertos BASE) ---------- */
async function drResource(year: number) {
  const r = await fetch("https://dados.gov.pt/api/1/datasets/contratos-publicos-portal-base-impic-anuncios-de-2012-a-2026/");
  if (!r.ok) throw new Error(`dados.gov.pt ${r.status}`);
  const j = await r.json();
  const res = (j.resources || []).find((x: any) => String(x.title || "").toLowerCase() === `anuncios${year}.json`);
  return res ? { url: String(res.url), modified: String(res.last_modified || res.modified || res.created_at || "") } : null;
}
// lê o JSON (lista de objetos simples) em fluxo, objeto a objeto, sem o carregar todo para a memória
async function* streamObjects(url: string) {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`DR ${r.status}`);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "", depth = 0, inStr = false, esc = false, start = -1, pos = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    for (; pos < buf.length; pos++) {
      const ch = buf[pos];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; continue; }
      if (ch === "{") { if (depth === 0) start = pos; depth++; }
      else if (ch === "}") { depth--; if (depth === 0 && start >= 0) { try { yield JSON.parse(buf.slice(start, pos + 1)); } catch { /* ignora */ } start = -1; } }
    }
    if (depth === 0) { buf = ""; pos = 0; }
    else if (start > 0) { buf = buf.slice(start); pos -= start; start = 0; }
  }
}
async function dr(prev: string | null, log: string[], force = false) {
  const year = new Date().getFullYear();
  const res = await drResource(year);
  if (!res) { log.push("DR: ficheiro do ano não encontrado"); return { rows: [], modified: prev }; }
  if (!force && prev && prev === res.modified) { log.push("DR: sem atualização nova dos dados abertos"); return { rows: [], modified: prev }; }
  const rows: any[] = []; let n = 0;
  for await (const a of streamObjects(res.url)) {
    n++;
    const acto = String(a.tipoActo || "");
    if (!/procedimento|altera/i.test(acto)) continue;
    const cpvs: string[] = (a.CPVs || []).map((x: string) => String(x).split(" - ")[0].trim());
    const txt = `${a.descricaoAnuncio || ""} ${(a.Lotes || []).join(" ")}`;
    const tipos = (a.tiposContrato || []).join(", ");
    const byCpv = cpvMatch(cpvs), byKw = KW.test(txt) && !NOT.test(txt) && !/empreitada/i.test(tipos);
    if ((!byCpv && !byKw) || NEVER.test(String(a.descricaoAnuncio || ""))) continue;
    const t: any = {
      source: "dr", ext_id: String(a.IdIncm || a.nAnuncio), kind: /altera/i.test(acto) ? "alteracao" : "aberto",
      title: String(a.descricaoAnuncio || "").slice(0, 500), buyer_name: a.designacaoEntidade || null, buyer_nif: a.nifEntidade || null,
      description: (a.Lotes || []).length ? `Lotes: ${(a.Lotes || []).join("; ")}`.slice(0, 3000) : null,
      cpvs, base_price: Number(a.PrecoBase) || null, published_on: dmy(a.dataPublicacao), deadline: dmy(a.DataLimitePropostas),
      duration: null, procedure: a.modeloAnuncio || null, award_criteria: null,
      docs_url: a.PecasProcedimento || null, submit_url: a.PecasProcedimento ? new URL(a.PecasProcedimento).origin : null, notice_url: a.url || null,
      match: byCpv ? cpvLabel(cpvs) : "Palavra-chave",
    };
    t.summary = summarize(t);
    rows.push(t);
  }
  log.push(`DR: ${n} anúncios lidos, ${rows.length} da área`);
  return { rows, modified: res.modified };
}

async function upsert(rows: any[]) {
  let added = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const ids = chunk.map((r) => `${r.source}:${r.ext_id}`);
    const { data: have } = await admin.from("tenders").select("source,ext_id").in("ext_id", chunk.map((r) => r.ext_id));
    const known = new Set((have || []).map((h: any) => `${h.source}:${h.ext_id}`));
    added += ids.filter((k) => !known.has(k)).length;
    // não apaga o estado, as notas nem o resumo editado por quem trabalha o concurso
    const fresh = chunk.filter((r) => !known.has(`${r.source}:${r.ext_id}`));
    const old = chunk.filter((r) => known.has(`${r.source}:${r.ext_id}`)).map(({ summary: _s, ...r }) => ({ ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined)), updated_at: new Date().toISOString() }));
    if (fresh.length) { const { error } = await admin.from("tenders").insert(fresh); if (error) throw new Error(error.message); }
    for (const r of old) await admin.from("tenders").update(r).eq("source", r.source).eq("ext_id", r.ext_id);
  }
  return added;
}

/* ---------- o mesmo concurso no TED e no Diário da República: fica um só ---------- */
const STOP = new Set(["de", "da", "do", "das", "dos", "e", "a", "o", "para", "em", "no", "na", "com", "por", "aquisicao", "servicos", "servico", "prestacao", "contratacao", "procedimento", "concurso", "publico", "municipio", "lote", "lotes"]);
const words = (s: string) => new Set(String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
const sim = (a: string, b: string) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; A.forEach((w) => { if (B.has(w)) n++; }); return n / Math.min(A.size, B.size); };
const near = (a: string | null, b: string | null) => !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) <= 2 * 864e5;
async function dedupe(log: string[]) {
  const since = `${new Date().getFullYear()}-01-01`;
  const { data: all } = await admin.from("tenders").select("*").is("dup_of", null).in("kind", ["aberto", "alteracao"]).gte("published_on", since).limit(5000);
  const ted = (all || []).filter((t: any) => t.source === "ted"), drs = (all || []).filter((t: any) => t.source === "dr");
  let n = 0;
  for (const t of ted) {
    const cands = drs.filter((d: any) => !d.dup_of && near(d.deadline, t.deadline) && sim(d.buyer_name, t.buyer_name) >= 0.6 && sim(d.title, `${t.title} ${t.description || ""}`) >= 0.45);
    if (!cands.length) continue;
    const d = cands.sort((x: any, y: any) => sim(y.title, t.title) - sim(x.title, t.title))[0];
    // fica o do Diário da República (tem NIF e o link direto para as peças); completa-se com o que só o TED traz
    const patch: any = {};
    for (const k of ["description", "duration", "award_criteria", "buyer_email", "buyer_city", "base_price", "docs_url", "submit_url"]) if (!d[k] && t[k]) patch[k] = t[k];
    if (d.status === "novo" && t.status !== "novo") { patch.status = t.status; patch.owner_id = t.owner_id; }
    if (t.notes && !String(d.notes || "").includes(t.notes)) patch.notes = [d.notes, t.notes].filter(Boolean).join("\n");
    patch.match = d.match === "Palavra-chave" && t.match ? t.match : d.match;
    const merged = { ...d, ...patch };
    if (d.status === "novo" && !d.notes) patch.summary = summarize(merged) + `\nTambém publicado no Jornal Oficial da UE (TED): ${t.notice_url}`;
    patch.updated_at = new Date().toISOString();
    await admin.from("tenders").update(patch).eq("id", d.id);
    await admin.from("tenders").update({ dup_of: d.id, updated_at: new Date().toISOString() }).eq("id", t.id);
    d.dup_of = null; t.dup_of = d.id; n++;
    drs.splice(drs.indexOf(d), 1);
  }
  if (n) log.push(`${n} concurso${n === 1 ? "" : "s"} em duplicado juntado${n === 1 ? "" : "s"}`);
}

async function sync(force = false) {
  const log: string[] = [];
  const { data: s } = await admin.from("tender_sync").select("*").eq("id", 1).single();
  const since = s?.ted_since ? new Date(new Date(s.ted_since).getTime() - 3 * 864e5) : new Date(Date.UTC(new Date().getFullYear(), 0, 1));
  let added = 0, err: string | null = null, modified = s?.dr_modified || null;
  try { added += await upsert(await ted(iso(since), log)); } catch (e) { err = `TED: ${(e as Error).message}`; log.push(err); }
  try { const d = await dr(s?.dr_modified || null, log, force); added += await upsert(d.rows); modified = d.modified; } catch (e) { err = `${err ? err + " · " : ""}DR: ${(e as Error).message}`; log.push(`DR: ${(e as Error).message}`); }
  try { await dedupe(log); } catch (e) { log.push(`Duplicados: ${(e as Error).message}`); }
  await admin.from("tender_sync").update({ last_run_at: new Date().toISOString(), ted_since: iso(new Date()), dr_modified: modified, last_log: log.join(" · "), last_error: err }).eq("id", 1);
  // aviso: concursos novos ainda abertos
  if (added) {
    const today = iso(new Date());
    const { count } = await admin.from("tenders").select("id", { count: "exact", head: true }).is("dup_of", null).eq("status", "novo").in("kind", ["aberto", "alteracao"]).gte("deadline", today);
    const { data: ppl } = await admin.from("profiles").select("id").eq("status", "ativo");
    if (count) for (const p of ppl || []) await admin.from("notifications").insert({ user_id: p.id, kind: "concurso", title: `${count} concurso${count === 1 ? "" : "s"} aberto${count === 1 ? "" : "s"} por analisar`, body: "Concursos públicos da vossa área (TED e Diário da República).", url: "#/concursos" }).then(() => {}, () => {});
  }
  return { ok: !err, added, log };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método não suportado." }, 405);
  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }
  const secret = req.headers.get("x-tenders-secret");
  if (secret) {
    const { data: s } = await admin.from("tender_sync").select("hook_secret").eq("id", 1).single();
    if (!s || secret !== String(s.hook_secret)) return json({ error: "no" }, 403);
    return json(await sync(!!body.force));
  }
  const { data: u } = await admin.auth.getUser((req.headers.get("authorization") || "").replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sessão inválida." }, 401);
  const { data: prof } = await admin.from("profiles").select("status").eq("id", u.user.id).maybeSingle();
  if (prof?.status !== "ativo") return json({ error: "Sem acesso." }, 403);
  if (body.action === "sync") return json(await sync(!!body.force));
  if (body.action === "status") { const { data: s } = await admin.from("tender_sync").select("last_run_at,last_log,last_error").eq("id", 1).single(); return json(s || {}); }
  return json({ error: "Ação desconhecida." }, 400);
});
