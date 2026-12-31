// Are&Be · Plataforma interna — Faturas de 15 em 15 dias (corre sozinha nos dias 1 e 16, sem Claude)
// POST { key, dry_run?, today? }  (chave de app_secrets 'mail_draft_key'; chamada pelo cron 'faturas-quinzena')
// 1. Email: faturas novas nas caixas Zoho (Mariana, Alexandre e billing@) dos últimos 16 dias → Contabilidade mensal,
//    no mês do email, como "encontrada automaticamente" e SEM ir em anexo (alguém confirma antes de seguir para a contabilista).
// 2. Faturas em falta: pagamentos à espera de fatura, despesas da tour sem documento e o que o e-Fatura tem e nós não
//    → uma tarefa "Faturas em falta" por pessoa (quem é responsável pelo projeto/tour; o resto vai para quem trata da contabilidade).
// 3. Pontos de organização (só equipa interna) pela quinzena que acabou: faturas carregadas pela própria pessoa e a tempo,
//    associadas ao projeto, faltas resolvidas dentro do prazo e quinzenas sem nada em falta.
// Nunca apaga nada e não repete: documentos pelo message_id + nome, pontos por (pessoa, tipo, referência), tarefas pelo título.
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const DEFAULT_ACCOUNTS = "https://accounts.zoho.eu";
const BILLING = "billing@areandbe.pt";
const INV_RE = /(fatura|factura|invoice|recibo|receipt|nota de d[eé]bito|fatura-recibo)/i;
const FILE_OK = /\.(pdf|xml)$/i;
const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const ZMON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const keyName = (s: string) => String(s).normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").slice(-120) || "ficheiro";
const safeName = (s: string) => String(s || "ficheiro").replace(/[\\/:*?"<>|#%]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 140) || "ficheiro";
const eur = (n: unknown) => (Number(n) || 0).toLocaleString("pt-PT", { style: "currency", currency: "EUR" });
const dshort = (d: string) => { const [, m, dd] = String(d).slice(0, 10).split("-"); return `${+dd}/${+m}`; };
const norm = (s: unknown) => String(s || "").toUpperCase().replace(/[^0-9A-Z/]/g, "");
const lastSeg = (s: unknown) => norm(s).split("/").pop() || "";

async function cfg() { const { data } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single(); return data as any; }
async function refresh(t: any, c: any, table: "zoho_mail_tokens" | "zoho_shared_tokens") {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 60000) return t.access_token as string;
  const r = await fetch(`${t.accounts_server || DEFAULT_ACCOUNTS}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: t.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error("Zoho: " + (j.error || r.status));
  const upd = { access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() };
  if (table === "zoho_shared_tokens") await admin.from(table).update(upd).eq("address", t.address); else await admin.from(table).update(upd).eq("user_id", t.user_id);
  return j.access_token as string;
}

// quinzena: 1 → dias 1 a 15; 2 → 16 ao fim do mês
function fortnight(d: Date) {
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), half = d.getUTCDate() <= 15 ? 1 : 2;
  const start = new Date(Date.UTC(y, m, half === 1 ? 1 : 16)), end = half === 1 ? new Date(Date.UTC(y, m, 16)) : new Date(Date.UTC(y, m + 1, 1));
  const lastDay = new Date(end.getTime() - 86400000).getUTCDate();
  return { key: `${y}-${String(m + 1).padStart(2, "0")}-${half}`, start, end, label: `${half === 1 ? 1 : 16}–${half === 1 ? 15 : lastDay} ${MES[m]} ${y}` };
}

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
  if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
  const dry = !!b.dry_run;
  const today = b.today ? new Date(b.today + "T12:00:00Z") : new Date();
  const prev = fortnight(new Date(today.getTime() - 2 * 86400000)); // a quinzena que acabou
  const cur = fortnight(today);
  const out: any = { period: prev.label, filed: [], skipped: [], tasks: [], points: [], errors: [] };

  const { data: people } = await admin.from("profiles").select("id,full_name,email,role,status").eq("status", "ativo");
  const team = (people || []) as any[];
  const admins = team.filter((p) => p.role === "admin");
  const { data: accRow } = await admin.from("accounting_months").select("updated_by").not("updated_by", "is", null).order("updated_at", { ascending: false }).limit(1).maybeSingle();
  const finance = team.find((p) => p.id === accRow?.updated_by) || admins[0];
  const c = await cfg();

  /* ---------- 1. faturas por email ---------- */
  const since = new Date(today.getTime() - 16 * 86400000);
  const { data: haveRows } = await admin.from("accounting_docs").select("message_id,name").not("message_id", "is", null).gte("created_at", new Date(today.getTime() - 120 * 86400000).toISOString());
  const have = new Set((haveRows || []).map((d: any) => `${d.message_id}|${d.name}`));
  const haveMsg = new Set((haveRows || []).map((d: any) => String(d.message_id)));
  // também não repete faturas já arquivadas à mão (sem message_id): compara os números longos do nome do anexo
  const { data: known } = await admin.from("accounting_docs").select("name,meta").gte("created_at", new Date(today.getTime() - 200 * 86400000).toISOString());
  const knownTxt = (known || []).map((d: any) => `${d.name} ${d.meta?.invoice_number || ""}`).join(" | ");
  const already = (fname: string) => (fname.match(/\d{5,}/g) || []).some((n) => knownTxt.includes(n));
  let budget = 40;
  const fileFrom = async (box: string, api: string, H: Record<string, string>, m: any, owner: string | null) => {
    if (budget <= 0 || haveMsg.has(String(m.id))) return;
    const ir = await fetch(`${api}/folders/${m.folder}/messages/${m.id}/attachmentinfo`, { headers: H });
    const ij = await ir.json().catch(() => ({}));
    const list = [...(ij?.data?.attachments || [])].filter((a: any) => FILE_OK.test(String(a.attachmentName || "")) && (INV_RE.test(String(m.subject || "")) || INV_RE.test(String(a.attachmentName || "")) || /\b(FR|FT|FS)\b/i.test(String(a.attachmentName || ""))));
    const hasInvoice = list.some((a: any) => !/^receipt/i.test(String(a.attachmentName || "")));
    for (const a of list) {
      if (budget <= 0) break;
      const name = safeName(a.attachmentName);
      if (have.has(`${m.id}|${name}`)) continue;
      if (hasInvoice && /^receipt/i.test(name)) continue; // recibo de pagamento que acompanha a fatura no mesmo email
      if (already(name)) { out.skipped.push(`${name} (já arquivada)`); continue; }
      const when = new Date(Number(m.t) || Date.parse(m.t) || Date.now());
      const month = `${when.getUTCFullYear()}-${String(when.getUTCMonth() + 1).padStart(2, "0")}`;
      if (dry) { out.filed.push({ box, month, name, subject: m.subject }); budget--; continue; }
      const dr = await fetch(`${api}/folders/${m.folder}/messages/${m.id}/attachments/${a.attachmentId}`, { headers: H });
      if (!dr.ok) { out.skipped.push(`${name} (${dr.status})`); continue; }
      const bin = new Uint8Array(await dr.arrayBuffer());
      const path = `${month}/fatura_fornecedor/${Date.now()}-${keyName(name)}`;
      const up = await admin.storage.from("contabilidade").upload(path, bin, { contentType: dr.headers.get("content-type") || "application/octet-stream", upsert: false });
      if (up.error) { out.errors.push(`${name}: ${up.error.message}`); continue; }
      await admin.from("accounting_months").upsert({ month }, { onConflict: "month", ignoreDuplicates: true });
      const { error } = await admin.from("accounting_docs").insert({ month, kind: "fatura_fornecedor", name, path, size: bin.length, source: "email", message_id: String(m.id),
        mail_subject: m.subject || null, mail_from: m.from || null, mail_at: when.toISOString(), attach: false, created_by: owner,
        meta: { auto: true, por_confirmar: true, from: `automático · email (${box})`, filed_by: "Faturas de 15 em 15 dias" } });
      if (error) { out.errors.push(`${name}: ${error.message}`); continue; }
      have.add(`${m.id}|${name}`); out.filed.push({ box, month, name }); budget--;
    }
  };
  // caixas pessoais (já indexadas em mail_index pela sincronização de hora a hora)
  const { data: idx } = await admin.from("mail_index").select("message_id,folder_id,subject,from_addr,received_at,mailbox").eq("has_attachment", true)
    .gte("received_at", since.toISOString()).not("from_addr", "ilike", "%@areandbe.pt%").order("received_at");
  const byBox = new Map<string, any[]>();
  for (const m of idx || []) { if (!INV_RE.test(String(m.subject || "")) && !/\b(FR|FT|FS)\b/.test(String(m.subject || ""))) continue; (byBox.get(m.mailbox) || byBox.set(m.mailbox, []).get(m.mailbox)!).push(m); }
  for (const [box, msgs] of byBox) {
    try {
      const p = team.find((x) => String(x.email || "").toLowerCase().startsWith(box.toLowerCase()));
      if (!p) continue;
      const { data: t } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", p.id).maybeSingle();
      if (!t?.refresh_token || !t.account_id) continue;
      const access = await refresh(t, c, "zoho_mail_tokens");
      const api = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`;
      for (const m of msgs) await fileFrom(box, api, { Authorization: `Zoho-oauthtoken ${access}` }, { id: m.message_id, folder: m.folder_id, subject: m.subject, from: m.from_addr, t: m.received_at }, p.id);
    } catch (e) { out.errors.push(`${box}: ${String((e as Error).message || e).slice(0, 160)}`); }
  }
  // caixa partilhada billing@ (pesquisa direta no Zoho)
  try {
    const { data: sh } = await admin.from("zoho_shared_tokens").select("*").eq("address", BILLING).maybeSingle();
    if (sh?.refresh_token && sh.account_id) {
      const access = await refresh(sh, c, "zoho_shared_tokens");
      const api = `${sh.api_domain || "https://mail.zoho.eu"}/api/accounts/${sh.account_id}`, H = { Authorization: `Zoho-oauthtoken ${access}` };
      const fd = `${String(since.getUTCDate()).padStart(2, "0")}-${ZMON[since.getUTCMonth()]}-${since.getUTCFullYear()}`;
      const r = await fetch(`${api}/messages/search?${new URLSearchParams({ searchKey: `has:attachment::fromdate:${fd}`, limit: "200" })}`, { headers: H });
      const j = await r.json().catch(() => ({}));
      for (const m of (j?.data || []) as any[]) {
        const from = String(m.fromAddress || "");
        if (/@areandbe\.pt/i.test(from)) continue;
        await fileFrom("billing", api, H, { id: m.messageId, folder: m.folderId, subject: m.subject, from, t: m.receivedTime }, null);
      }
    }
  } catch (e) { out.errors.push(`billing: ${String((e as Error).message || e).slice(0, 160)}`); }

  /* ---------- 2. faturas em falta ---------- */
  const todayISO = today.toISOString().slice(0, 10);
  const missing = new Map<string, string[]>(); // pessoa → linhas
  const add = (uid: string | null | undefined, line: string) => { const id = uid && team.some((p) => p.id === uid) ? uid : finance?.id; if (!id) return; (missing.get(id) || missing.set(id, []).get(id)!).push(line); };
  const { data: docsAll } = await admin.from("accounting_docs").select("meta,month").eq("kind", "fatura_fornecedor").gte("created_at", new Date(today.getTime() - 200 * 86400000).toISOString());
  const docs = (docsAll || []) as any[];
  // pagamentos à espera de fatura de projetos que já aconteceram
  const { data: pays } = await admin.from("supplier_payments").select("id,total,description,status,invoice_file_id,invoice_number,invoice_url,suppliers(name),projects(name,event_date,owner_id,status,deleted_at)")
    .in("status", ["pedir_fatura", "aguardar_fatura"]).is("invoice_file_id", null);
  for (const p of (pays || []) as any[]) {
    const pr = p.projects; if (!pr || pr.deleted_at || pr.status === "cancelado") continue;
    if (String(p.invoice_number || "").trim() || String(p.invoice_url || "").trim()) continue;
    if (pr.event_date && pr.event_date > todayISO) continue;
    add(pr.owner_id, `Pagamento · ${pr.name} · ${p.suppliers?.name || p.description || "fornecedor"} · ${eur(p.total)}`);
  }
  // despesas da tour sem documento (últimos 60 dias), se não houver fatura com o mesmo valor na contabilidade
  const { data: tes } = await admin.from("tour_entries").select("id,entry_date,entity,description,amount,file_path,calc_exclude,tours(name,created_by)").eq("kind", "debito").is("file_path", null)
    .gte("entry_date", new Date(today.getTime() - 60 * 86400000).toISOString().slice(0, 10)).lte("entry_date", todayISO);
  for (const t of (tes || []) as any[]) {
    const amt = Number(t.amount) || 0; if (!amt) continue;
    if (/finan[cç]as|are\s*&\s*be|areandbe|seguran[cç]a social|\biva\b|\birs\b|impostos?/i.test(`${t.entity || ""} ${t.description || ""}`)) continue; // impostos e a parte da Are&Be não têm fatura de fornecedor
    const near = docs.some((d) => Math.abs((Number(d.meta?.total) || 0) - amt) < 0.015 && (!d.meta?.invoice_date || Math.abs(Date.parse(d.meta.invoice_date) - Date.parse(t.entry_date)) < 45 * 86400000));
    if (near) continue;
    add(t.tours?.created_by, `Tour ${t.tours?.name || ""} · ${dshort(t.entry_date)} · ${t.entity || t.description || "despesa"} · ${eur(amt)}`);
  }
  // o que o e-Fatura tem e nós ainda não temos (últimos dois meses conferidos)
  const { data: months } = await admin.from("accounting_months").select("month,check_result").not("check_result", "is", null).order("month", { ascending: false }).limit(2);
  for (const mo of (months || []) as any[]) {
    for (const x0 of (mo.check_result?.recebidas?.only_efatura || []) as any[]) {
      const x = { ...x0, no: String(x0.no || "").split(" / ")[0] }; // o e-Fatura junta o ATCUD ao número
      if (!(Math.abs(Number(x.total) || 0) > 0)) continue;
      const got = docs.some((d) => d.meta?.invoice_number && (norm(d.meta.invoice_number) === norm(x.no) || (lastSeg(d.meta.invoice_number) === lastSeg(x.no) && lastSeg(x.no).length >= 4)));
      if (!got) add(finance?.id, `e-Fatura ${mo.month} · ${dshort(x.date || mo.month + "-01")} · ${x.who || ""} · ${x.no} · ${eur(x.total)}`);
    }
  }
  const title = `Faturas em falta · ${cur.label}`;
  for (const p of team) {
    const lines = missing.get(p.id) || [];
    if (!lines.length) continue;
    const { data: ex } = await admin.from("tasks").select("id").eq("title", title).eq("assignee_id", p.id).maybeSingle();
    const desc = `Faturas que ainda não têm documento na plataforma (${lines.length}). Carrega-as em Contabilidade mensal, no projeto ou na tour.\n\n${lines.slice(0, 60).map((l) => "- " + l).join("\n")}${lines.length > 60 ? `\n- … e mais ${lines.length - 60}` : ""}\n\nResolver até ao prazo dá pontos de organização.`;
    if (dry) { out.tasks.push({ who: p.full_name, n: lines.length, lines }); continue; }
    if (ex) await admin.from("tasks").update({ description: desc, updated_at: new Date().toISOString() }).eq("id", ex.id);
    else await admin.from("tasks").insert({ title, description: desc, assignee_id: p.id, due_date: new Date(today.getTime() + 7 * 86400000).toISOString().slice(0, 10), priority: "normal", status: "por_fazer", created_by: finance?.id || null });
    out.tasks.push({ who: p.full_name, n: lines.length });
  }

  /* ---------- 3. pontos da quinzena que acabou ---------- */
  const pts: any[] = [];
  const give = (uid: string | null, points: number, kind: string, ref: string, label: string) => { if (uid && team.some((p) => p.id === uid) && points) pts.push({ user_id: uid, points, kind, ref_id: ref, label, period: prev.key }); };
  const delayPts = (created: string, inv?: string | null) => {
    if (!inv) return [0, ""];
    const days = (Date.parse(created) - Date.parse(inv + "T00:00:00Z")) / 86400000;
    return days <= 1.5 ? [10, "fatura_dia"] : days <= 7 ? [6, "fatura_semana"] : days <= 30 ? [2, "fatura_mes"] : [0, ""];
  };
  const win = (q: any, col = "created_at") => q.gte(col, prev.start.toISOString()).lt(col, prev.end.toISOString());
  // documentos que a própria pessoa carregou na Contabilidade (não os arquivados pelo Claude nem os automáticos)
  const { data: ad } = await win(admin.from("accounting_docs").select("id,created_by,created_at,meta,name").eq("kind", "fatura_fornecedor").not("created_by", "is", null));
  for (const d of (ad || []) as any[]) {
    const m = d.meta || {}; if (m.auto || /claude|qnap/i.test(String(m.filed_by || "") + " " + String(m.from || ""))) continue;
    const [p, kd] = delayPts(d.created_at, m.invoice_date) as [number, string];
    give(d.created_by, p, kd, `doc:${d.id}`, `${m.supplier_name || d.name} carregada a tempo`);
    if (m.project_id) give(d.created_by, 3, "fatura_projeto", `doc:${d.id}`, `${m.supplier_name || d.name} associada ao projeto`);
  }
  // faturas carregadas em Faturas de fornecedores
  const { data: si } = await win(admin.from("supplier_invoices").select("id,created_by,created_at,invoice_date,supplier_name,project_id").not("created_by", "is", null));
  for (const s of (si || []) as any[]) {
    const [p, kd] = delayPts(s.created_at, s.invoice_date) as [number, string];
    give(s.created_by, p, kd, `si:${s.id}`, `${s.supplier_name || "Fatura"} carregada a tempo`);
    if (s.project_id) give(s.created_by, 3, "fatura_projeto", `si:${s.id}`, `${s.supplier_name || "Fatura"} associada ao projeto`);
  }
  // despesas da tour enviadas pela equipa
  const { data: ts } = await win(admin.from("tour_expense_submissions").select("id,submitted_by,created_at,invoice_date,supplier").not("submitted_by", "is", null));
  for (const s of (ts || []) as any[]) { const [p, kd] = delayPts(s.created_at, s.invoice_date) as [number, string]; give(s.submitted_by, p, kd, `te:${s.id}`, `${s.supplier || "Despesa da tour"} enviada a tempo`); }
  // tarefas "Faturas em falta" fechadas dentro do prazo
  const { data: done } = await win(admin.from("tasks").select("id,assignee_id,completed_at,due_date,title").like("title", "Faturas em falta%").eq("status", "feito"), "completed_at");
  for (const t of (done || []) as any[]) if (!t.due_date || String(t.completed_at).slice(0, 10) <= t.due_date) give(t.assignee_id, 15, "falta_resolvida", `task:${t.id}`, `${t.title} resolvida no prazo`);
  // outras coisas que contam para a organização
  const { data: tk } = await win(admin.from("tasks").select("id,assignee_id,completed_at,due_date,title").eq("status", "feito").not("due_date", "is", null), "completed_at");
  const tkCount = new Map<string, number>();
  for (const t of (tk || []) as any[]) {
    if (String(t.title || "").startsWith("Faturas em falta") || String(t.completed_at).slice(0, 10) > t.due_date) continue;
    const n = (tkCount.get(t.assignee_id) || 0) + 1; tkCount.set(t.assignee_id, n);
    if (n <= 10) give(t.assignee_id, 2, "tarefa_prazo", `task:${t.id}`, `Tarefa no prazo: ${String(t.title || "").slice(0, 80)}`);
  }
  const { data: md } = await win(admin.from("moloni_documents").select("id,number,mailed_by,mailed_at,issued_at,doc_date").not("mailed_by", "is", null), "mailed_at");
  for (const d of (md || []) as any[]) {
    const ref = d.issued_at || (d.doc_date ? d.doc_date + "T23:59:59Z" : null);
    const fast = ref && Date.parse(d.mailed_at) - Date.parse(ref) <= 2 * 86400000;
    give(d.mailed_by, fast ? 3 : 1, "fatura_cliente", `md:${d.id}`, `Fatura ${d.number || ""} enviada ao cliente${fast ? " logo a seguir à emissão" : ""}`);
  }
  const { data: sv } = await win(admin.from("supplier_surveys").select("id,created_by,sent_at").not("created_by", "is", null).not("sent_at", "is", null), "sent_at");
  for (const x of (sv || []) as any[]) give(x.created_by, 2, "questionario", `sv:${x.id}`, "Questionário de satisfação enviado a um fornecedor");
  const { data: fb } = await win(admin.from("feedback").select("id,project_id,projects(name,owner_id)"));
  for (const x of (fb || []) as any[]) give(x.projects?.owner_id, 5, "satisfacao", `fb:${x.id}`, `Opinião do cliente recebida · ${x.projects?.name || "projeto"}`);
  const { data: st } = await win(admin.from("catalog_media").select("id,reviewed_by,reviewed_at").eq("kind", "estatistica").eq("status", "aprovada").not("reviewed_by", "is", null), "reviewed_at");
  for (const x of (st || []) as any[]) give(x.reviewed_by, 2, "estatisticas", `st:${x.id}`, "Estatísticas de campanha registadas para o relatório");
  // quinzena limpa: quem não tem nada em falta agora
  for (const p of team) if (!(missing.get(p.id) || []).length) give(p.id, 20, "quinzena_limpa", `q:${prev.key}`, `Quinzena ${prev.label} sem faturas em falta`);
  // medalhas: dão pontos extra e ficam no perfil (cada uma uma vez, exceto a da quinzena)
  const { data: hist } = await admin.from("team_points").select("user_id,kind,period");
  const all = [...((hist || []) as any[]), ...pts];
  const cnt = (uid: string, kind: string) => all.filter((x) => x.user_id === uid && x.kind === kind).length;
  const MEDALS: [string, string, (uid: string) => boolean][] = [
    ["medalha_relampago", "⚡ Relâmpago · 10 faturas carregadas no próprio dia", (u) => cnt(u, "fatura_dia") >= 10],
    ["medalha_arrumacao", "📎 Arrumação · 25 faturas associadas ao projeto", (u) => cnt(u, "fatura_projeto") >= 25],
    ["medalha_em_dia", "🧹 Sempre em dia · 3 quinzenas sem faturas em falta", (u) => cnt(u, "quinzena_limpa") >= 3],
    ["medalha_palavra", "✅ Palavra cumprida · 30 tarefas fechadas no prazo", (u) => cnt(u, "tarefa_prazo") >= 30],
    ["medalha_cliente", "💬 Ouve o cliente · 5 opiniões de clientes recebidas", (u) => cnt(u, "satisfacao") >= 5],
    ["medalha_relatorios", "📊 Relatórios em dia · 15 estatísticas de campanha registadas", (u) => cnt(u, "estatisticas") >= 15],
    ["medalha_faturacao", "🧾 Faturação a tempo · 20 faturas enviadas ao cliente", (u) => cnt(u, "fatura_cliente") >= 20],
  ];
  for (const p of team) for (const [kind, label, ok] of MEDALS) if (ok(p.id) && !(hist || []).some((x: any) => x.user_id === p.id && x.kind === kind)) give(p.id, 25, kind, "medalha", label);
  const tot = team.map((p) => ({ id: p.id, t: pts.filter((x) => x.user_id === p.id).reduce((a, x) => a + x.points, 0) })).sort((a, b) => b.t - a.t);
  if (tot[0]?.t > 0 && (tot.length < 2 || tot[0].t > tot[1].t)) give(tot[0].id, 10, "medalha_quinzena", `q:${prev.key}`, `🥇 Campeão(ã) da quinzena ${prev.label}`);
  if (!dry && pts.length) {
    const { error } = await admin.from("team_points").upsert(pts, { onConflict: "user_id,kind,ref_id", ignoreDuplicates: true });
    if (error) out.errors.push(`pontos: ${error.message}`);
  }
  out.points = team.map((p) => ({ who: p.full_name, points: pts.filter((x) => x.user_id === p.id).reduce((a, x) => a + x.points, 0) }));

  // aviso aos administradores
  if (!dry && admins.length) {
    const body = `${out.filed.length} fatura${out.filed.length === 1 ? "" : "s"} nova${out.filed.length === 1 ? "" : "s"} por confirmar na Contabilidade · ${out.tasks.reduce((a: number, t: any) => a + t.n, 0)} em falta · pontos: ${out.points.map((x: any) => `${String(x.who).split(" ")[0]} ${x.points}`).join(", ")}`;
    await admin.from("notifications").insert(admins.map((a) => ({ user_id: a.id, kind: "financeiro", title: `Faturas da quinzena · ${prev.label}`, body, url: "#/financeiro" })));
  }
  return json({ ok: true, dry, ...out });
});
