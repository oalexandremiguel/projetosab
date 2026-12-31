// Are&Be · Plataforma interna — Contabilidade mensal (Financeiro, só administradores)
// POST { action: 'scan', month: 'AAAA-MM' }  → vai ao email (caixa Zoho de quem está ligado, já indexada em mail_index) buscar:
//        SAF-T da BOL, faturas emitidas pelo billing@, o email do SAF-T já enviado à contabilista e a resposta "Contabilidade_<Mês>".
//        Os anexos ficam no bucket privado 'contabilidade' e em accounting_docs (sem duplicar).
// POST { action: 'draft', month, to, cc, subject, html, with_docs?, kinds?, keep_status? } → cria o rascunho no Zoho Mail de quem está ligado, com os documentos
//        marcados "vai em anexo". Nada é enviado: a pessoa revê e envia no Zoho.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const DEFAULT_ACCOUNTS = "https://accounts.zoho.eu";
const BUCKET = "contabilidade";
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const FILE_OK = /\.(pdf|xml|zip|csv|xlsx?|ods|txt)$/i;

async function cfg() { const { data } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single(); return data || {} as any; }
async function tok(uid: string) { const { data } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", uid).maybeSingle(); return data as any; }
async function accessToken(uid: string, t: any, c: any) {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 60000) return t.access_token as string;
  if (!t.refresh_token) throw new Error("A tua conta Zoho Mail não está ligada.");
  const r = await fetch(`${t.accounts_server || DEFAULT_ACCOUNTS}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: t.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error("Zoho: " + (j.error || r.status));
  await admin.from("zoho_mail_tokens").update({ access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() }).eq("user_id", uid);
  return j.access_token as string;
}
// caixa partilhada billing@ (zoho_shared_tokens): os rascunhos à contabilista ficam nos rascunhos do próprio billing@
async function sharedBilling(c: any) {
  const { data: s } = await admin.from("zoho_shared_tokens").select("*").eq("address", "billing@areandbe.pt").maybeSingle();
  if (!s?.refresh_token || !s.account_id) return null;
  let access = s.access_token as string;
  if (!(access && s.access_expires && new Date(s.access_expires).getTime() > Date.now() + 60000)) {
    const r = await fetch(`${s.accounts_server || DEFAULT_ACCOUNTS}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: s.refresh_token }) });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) return null;
    access = j.access_token;
    await admin.from("zoho_shared_tokens").update({ access_token: access, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() }).eq("address", s.address);
  }
  return { api: `${s.api_domain || "https://mail.zoho.eu"}/api/accounts/${s.account_id}`, H: { Authorization: `Zoho-oauthtoken ${access}` }, domain: s.api_domain || "https://mail.zoho.eu" };
}
async function fetchRetry(u: string, init: RequestInit) {
  for (let i = 0; ; i++) {
    try { return await fetch(u, init); } catch (e) { if (i >= 2) throw e; await new Promise((r) => setTimeout(r, 700 * (i + 1))); }
  }
}
const safeName = (s: string) => String(s || "ficheiro").replace(/[\\/:*?"<>|#%]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 140) || "ficheiro";
// nome seguro para o caminho no armazenamento (sem acentos, espaços nem símbolos); o nome original fica em accounting_docs.name
const keyName = (s: string) => String(s).normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").slice(-120) || "ficheiro";
// "março" → "mar_o" (o "_" do ilike aceita qualquer letra, com ou sem acento)
const likeName = (s: string) => s.replace(/[^a-z]/gi, "_");
function monthRange(m: string) {
  const [y, mm] = m.split("-").map(Number);
  const start = new Date(Date.UTC(y, mm - 1, 1)), end = new Date(Date.UTC(y, mm, 1));
  return { y, mm, start, end };
}
// cabeçalho do SAF-T (regex: os ficheiros podem ser grandes e só precisamos do período e do programa)
function saftHeader(txt: string) {
  const g = (t: string) => (txt.match(new RegExp(`<(?:\\w+:)?${t}>([^<]*)<`)) || [])[1] || null;
  return { start: g("StartDate"), end: g("EndDate"), product: g("ProductID"), company: g("CompanyName"), nif: g("TaxRegistrationNumber") };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }

  // quem pede: sessão de administrador
  const auth = req.headers.get("authorization") || "";
  const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sessão inválida." }, 401);
  const uid = u.user.id;
  const { data: prof } = await admin.from("profiles").select("role,status,email").eq("id", uid).maybeSingle();
  if (prof?.status !== "ativo" || prof?.role !== "admin") return json({ error: "Só administradores." }, 403);

  const month = String(body.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return json({ error: "Mês inválido." }, 400);
  await admin.from("accounting_months").upsert({ month }, { onConflict: "month", ignoreDuplicates: true });

  try {
    const t = await tok(uid);
    if (!t?.refresh_token || !t.account_id) return json({ error: "Liga primeiro a tua conta Zoho Mail (O meu dia → Zoho).", needs_connect: true }, 400);
    const c = await cfg();
    const access = await accessToken(uid, t, c);
    const api = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`;
    const H = { Authorization: `Zoho-oauthtoken ${access}` };

    if (body.action === "scan") {
      const { y, mm, start, end } = monthRange(month);
      const nome = MESES[mm - 1], ln = likeName(nome);
      const box = String(t.email || prof?.email || "").split("@")[0].split(".")[0].toLowerCase();
      const later = new Date(end.getTime() + 50 * 86400000).toISOString();
      const sel = "message_id,folder_id,folder,subject,from_addr,to_addr,received_at,has_attachment";
      const q = () => admin.from("mail_index").select(sel).eq("mailbox", box);
      const [bol, inv, sent, reply] = await Promise.all([
        q().ilike("from_addr", "%@bol.pt%").ilike("subject", "%SAFT%").gte("received_at", start.toISOString()).lt("received_at", later).order("received_at"),
        q().ilike("from_addr", "%billing@areandbe.pt%").or("subject.ilike.fatura%,subject.ilike.invoice%").gte("received_at", start.toISOString()).lt("received_at", end.toISOString()).order("received_at"),
        q().ilike("subject", `%SAF-T%${ln}%${y}%`).not("subject", "ilike", "re:%").gte("received_at", start.toISOString()).order("received_at"),
        q().ilike("subject", `%Contabilidade_${ln}%${y}%`).gte("received_at", start.toISOString()).order("received_at"),
      ]);
      for (const r of [bol, inv, sent, reply]) if (r.error) throw new Error(r.error.message);

      const { data: have } = await admin.from("accounting_docs").select("message_id,name").eq("month", month).not("message_id", "is", null);
      const seen = new Set((have || []).map((d: any) => `${d.message_id}|${d.name}`));
      const done = new Set((have || []).map((d: any) => String(d.message_id)));
      const added: any[] = [], skipped: string[] = [];

      const grab = async (m: any, kind: string, attach: boolean, filter?: (txt: string, name: string) => boolean) => {
        if (!m.has_attachment || done.has(String(m.message_id))) return;
        const ir = await fetchRetry(`${api}/folders/${m.folder_id}/messages/${m.message_id}/attachmentinfo`, { headers: H });
        const ij = await ir.json().catch(() => ({}));
        const list = [...(ij?.data?.attachments || [])].filter((a: any) => FILE_OK.test(String(a.attachmentName || "")));
        for (const a of list) {
          const name = safeName(a.attachmentName);
          if (seen.has(`${m.message_id}|${name}`)) continue;
          const dr = await fetchRetry(`${api}/folders/${m.folder_id}/messages/${m.message_id}/attachments/${a.attachmentId}`, { headers: H });
          if (!dr.ok) { skipped.push(`${name} (${dr.status})`); continue; }
          const bin = new Uint8Array(await dr.arrayBuffer());
          let meta: any = null;
          if (/\.xml$/i.test(name)) {
            const head = new TextDecoder("windows-1252").decode(bin.slice(0, 20000));
            meta = saftHeader(head);
            if (filter && !filter(head, name)) { skipped.push(`${name} (outro período: ${meta.start || "?"} a ${meta.end || "?"})`); continue; }
          }
          const path = `${month}/${kind}/${Date.now()}-${keyName(name)}`;
          const up = await admin.storage.from(BUCKET).upload(path, bin, { contentType: dr.headers.get("content-type") || "application/octet-stream", upsert: false });
          if (up.error) throw new Error(up.error.message);
          const row = { month, kind, name, path, size: bin.length, source: "email", message_id: String(m.message_id), mail_subject: m.subject, mail_from: m.from_addr, mail_at: m.received_at, attach, meta, created_by: uid };
          const { data: ins, error } = await admin.from("accounting_docs").insert(row).select().single();
          if (error) throw new Error(error.message);
          seen.add(`${m.message_id}|${name}`); added.push(ins);
        }
      };

      // SAF-T da BOL: só os ficheiros cujo período inclui o mês
      const inMonth = (head: string) => { const h = saftHeader(head); return !h.start || (h.start.slice(0, 7) <= month && String(h.end || h.start).slice(0, 7) >= month); };
      for (const m of bol.data || []) await grab(m, "saft", true, inMonth);
      for (const m of inv.data || []) await grab(m, "fatura_emitida", false);
      // resposta da contabilista: o primeiro "Contabilidade_<Mês> de <ano>" que não saiu de uma caixa da Are&Be
      const r0 = (reply.data || []).find((m: any) => !/@areandbe\.pt/i.test(String(m.from_addr)));
      if (r0) await grab(r0, "contabilista", false);

      const s0 = (sent.data || [])[0], patch: any = { last_scan: new Date().toISOString() };
      const { data: cur } = await admin.from("accounting_months").select("*").eq("month", month).single();
      if (s0 && !cur?.sent_at) { patch.sent_at = s0.received_at; patch.sent_message_id = String(s0.message_id); if (["por_preparar", "rascunho"].includes(cur?.status)) patch.status = "enviado"; }
      if (r0) { patch.reply_message_id = String(r0.message_id); patch.reply_at = r0.received_at; patch.reply_subject = r0.subject; }
      await admin.from("accounting_months").update(patch).eq("month", month);
      return json({ ok: true, added: added.length, docs: added, skipped, sent: s0 ? { at: s0.received_at, subject: s0.subject } : null, reply: r0 ? { at: r0.received_at, subject: r0.subject } : null,
        found: { bol: bol.data?.length || 0, faturas: inv.data?.length || 0 } });
    }

    if (body.action === "draft") {
      const to = String(body.to || "").trim();
      if (!/^[^@\s]+@[^@\s]+[.][^@\s]+$/.test(to.split(",")[0].trim())) return json({ error: "Indica o email da contabilista." }, 400);
      const withDocs = body.with_docs !== false; // o email da conferência vai sem anexos
      const kinds: string[] | null = Array.isArray(body.kinds) && body.kinds.length ? body.kinds.map(String) : null; // email 1 (vendas) ou email 2 (despesas)
      let dq = admin.from("accounting_docs").select("*").eq("month", month).eq("attach", true);
      if (kinds) dq = dq.in("kind", kinds);
      const { data: docs } = withDocs ? await dq.order("kind").order("created_at") : { data: [] as any[] };
      // primeiro tenta a caixa billing@ ligada à plataforma; se não estiver ligada, usa a conta de quem cria o rascunho
      const sh = await sharedBilling(c).catch(() => null);
      const dApi = sh ? sh.api : api, dH = sh ? sh.H : H;
      const attachments: Record<string, unknown>[] = [];
      let total = 0;
      for (const d of docs || []) {
        const dl = await admin.storage.from(BUCKET).download(d.path);
        if (dl.error || !dl.data) throw new Error(`Não consegui abrir ${d.name}.`);
        const bin = new Uint8Array(await dl.data.arrayBuffer());
        total += bin.length;
        if (total > 24 * 1024 * 1024) throw new Error("Os anexos passam de 24 MB. Tira algum ficheiro do email (desmarca “vai em anexo”).");
        const up = await fetchRetry(`${dApi}/messages/attachments?fileName=${encodeURIComponent(d.name)}`, { method: "POST", headers: { ...dH, "Content-Type": "application/octet-stream" }, body: bin });
        const uj = await up.json().catch(() => ({}));
        const att = Array.isArray(uj?.data) ? uj.data[0] : uj?.data;
        if (!up.ok || !att?.storeName) throw new Error(`O Zoho não aceitou o anexo ${d.name} (${up.status}).`);
        attachments.push({ storeName: att.storeName, attachmentPath: att.attachmentPath, attachmentName: att.attachmentName || d.name });
      }
      // os emails à contabilista saem do billing@areandbe.pt quando está como "Enviar como" na conta Zoho de quem cria o rascunho
      const BILLING = "billing@areandbe.pt";
      let from = sh ? BILLING : t.email, billingOk = !!sh;
      if (!sh) try {
        const ar = await fetchRetry(api, { headers: H }); const aj = await ar.json().catch(() => ({}));
        const acc = Array.isArray(aj?.data) ? aj.data[0] : aj?.data;
        const sends: string[] = [...(acc?.sendMailDetails || []).map((x: any) => String(x.fromAddress || x.sendMailId || "")), ...(acc?.emailAddress || []).map((x: any) => String(x.mailId || ""))];
        billingOk = sends.some((a) => a.toLowerCase() === BILLING);
        if (billingOk) from = BILLING;
      } catch { /* fica com o endereço da pessoa */ }
      const msg: Record<string, unknown> = { fromAddress: from, toAddress: to, subject: String(body.subject || ""), content: String(body.html || ""), mailFormat: "html", mode: "draft" };
      if (body.cc) msg.ccAddress = String(body.cc);
      if (attachments.length) msg.attachments = attachments;
      const r = await fetchRetry(`${dApi}/messages`, { method: "POST", headers: { ...dH, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
      const rj = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`O Zoho não criou o rascunho (${r.status}): ${JSON.stringify(rj).slice(0, 200)}`);
      const { data: cur } = await admin.from("accounting_months").select("status").eq("month", month).single();
      if (withDocs && !body.keep_status) await admin.from("accounting_months").update({ status: cur?.status === "por_preparar" ? "rascunho" : cur?.status, mail_to: to, mail_cc: body.cc || null, subject: body.subject || null, updated_at: new Date().toISOString(), updated_by: uid }).eq("month", month);
      return json({ ok: true, attachments: attachments.length, from, billing_ok: billingOk, in_billing: !!sh, open_url: `${sh ? sh.domain : (t.api_domain || "https://mail.zoho.eu")}/zm/#mail/folder/drafts` });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 400);
  }
});
