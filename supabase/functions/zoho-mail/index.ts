// Are&Be · Plataforma interna — rascunhos no Zoho Mail com a proposta em anexo
// Cada pessoa liga a sua própria conta Zoho Mail (OAuth com redirecionamento). Os tokens ficam na tabela privada zoho_mail_tokens.
// GET  ?code=…&state=…            → regresso do Zoho depois de autorizar (sem sessão; validado pelo state)
// POST { action: status | setup | authurl | disconnect | draft | invoice_mail | billing_mail | shared_status | shared_authurl } com sessão de utilizador
import { createClient } from "npm:@supabase/supabase-js@2";

const APP = "https://projetosab.areandbe.pt";
const DEFAULT_ACCOUNTS = "https://accounts.zoho.eu";
// o Zoho Calendar (só leitura) vai na mesma autorização: a agenda de cada pessoa aparece n'O meu dia
// mensagens (ler, criar rascunhos, mover e etiquetar), pastas e etiquetas: para a arrumação automática do email (sem apagar nada)
const SCOPES = "ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ,ZohoMail.messages.UPDATE,ZohoMail.folders.ALL,ZohoMail.tags.ALL,ZohoCalendar.calendar.READ,ZohoCalendar.event.READ";
const SCOPES_V = 2; // sobe quando as permissões pedidas mudam; quem ligou com uma versão anterior vê o aviso para voltar a ligar
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const REDIRECT = `${Deno.env.get("SUPABASE_URL")}/functions/v1/zoho-mail`;
const okAccounts = (u: string) => /^https:[/][/]accounts[.]zoho[.](eu|com|in|com[.]au|jp|ca|sa|uk|com[.]cn)$/.test(u);

async function cfg() { const { data } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single(); return data || {} as any; }
async function tok(uid: string) { const { data } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", uid).maybeSingle(); return data as any; }
async function setTok(uid: string, patch: Record<string, unknown>) {
  await admin.from("zoho_mail_tokens").upsert({ user_id: uid, ...patch, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
}
async function tokenRequest(server: string, params: Record<string, string>) {
  const r = await fetch(`${server}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !j.access_token) throw new Error(j.error ? `Zoho: ${j.error}` : `Zoho respondeu ${r.status}`);
  return j;
}
async function accessToken(uid: string, t: any, c: any) {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 60000) return t.access_token as string;
  if (!t.refresh_token) throw new Error("A tua conta Zoho Mail não está ligada.");
  const j = await tokenRequest(t.accounts_server || DEFAULT_ACCOUNTS, { grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: t.refresh_token });
  const exp = new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString();
  await setTok(uid, { access_token: j.access_token, access_expires: exp });
  return j.access_token as string;
}
// ligações ao Zoho que caem a meio (connection reset): tenta mais 2 vezes
async function fetchRetry(u: string, init: RequestInit) {
  for (let i = 0; ; i++) {
    try { return await fetch(u, init); }
    catch (e) { if (i >= 2) throw e; await new Promise((r) => setTimeout(r, 600 * (i + 1))); }
  }
}

// Faturas emitidas (PDF do Moloni guardado na Contabilidade) → email ao cliente a partir do billing@ (se estiver em "Enviar como")
// POST { action: 'invoice_mail', document_ids: [...], to, cc?, subject, html, mode: 'send' | 'draft' }
const BILLING = "billing@areandbe.pt";
const Y = "background-color:#FFD400;color:#111111;font-weight:bold;padding:0 4px", F = "font-family:Arial,Helvetica,sans-serif;font-size:10pt";
const BILLING_SIG = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;color:#111111"><tr>`
  + `<td style="padding:0 14px 0 0;vertical-align:middle"><a href="https://areandbe.pt" target="_blank" style="text-decoration:none"><img src="https://projetosab.areandbe.pt/apple-touch-icon.png" width="65" height="65" alt="Are&amp;Be" style="display:block;width:65px;height:65px;border:0;border-radius:6px"></a></td>`
  + `<td style="width:3px;background-color:#FFD400;font-size:0;line-height:0">&nbsp;</td>`
  + `<td style="padding:0 0 0 14px;vertical-align:middle;${F};color:#111111">`
  + `<div style="${F};font-weight:bold;color:#111111;line-height:1.4">Are&amp;Be · Faturação</div>`
  + `<div style="${F};color:#555555;text-transform:uppercase;letter-spacing:1px;line-height:1.5;padding-bottom:4px">Departamento Financeiro</div>`
  + `<div style="${F};color:#111111;line-height:1.6"><span style="${Y}">E</span>&nbsp; <a href="mailto:${"billing@areandbe.pt"}" style="color:#111111;text-decoration:none">billing@areandbe.pt</a></div>`
  + `<div style="${F};line-height:1.6"><span style="${Y}">W</span>&nbsp; <a href="https://areandbe.pt" target="_blank" style="color:#111111;text-decoration:none;font-weight:bold">areandbe.pt</a></div>`
  + `</td></tr></table>`;
const okMail = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean).every((x) => /^[^@\s]+@[^@\s]+[.][^@\s]+$/.test(x));
// caixas partilhadas (ex.: billing@): ligadas uma vez por OAuth com a própria conta, usadas por quem tem acesso à plataforma
async function sharedTok(address: string) { const { data } = await admin.from("zoho_shared_tokens").select("*").eq("address", address).maybeSingle(); return data as any; }
async function setShared(address: string, patch: Record<string, unknown>) {
  await admin.from("zoho_shared_tokens").upsert({ address, ...patch, updated_at: new Date().toISOString() }, { onConflict: "address" });
}
async function sharedAccess(s: any, c: any) {
  if (s.access_token && s.access_expires && new Date(s.access_expires).getTime() > Date.now() + 60000) return s.access_token as string;
  const j = await tokenRequest(s.accounts_server || DEFAULT_ACCOUNTS, { grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: s.refresh_token });
  await setShared(s.address, { access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() });
  return j.access_token as string;
}
// assinatura da organização no Zoho (a que está definida para a caixa billing@); se não houver, fica a da plataforma
async function zohoSignatures(api: string, H: Record<string, string>) {
  const r = await fetchRetry(`${api.replace(/[/]accounts[/][^/]+$/, "/accounts")}/signature`, { headers: H });
  const j = await r.json().catch(() => ({}));
  return Array.isArray(j?.data) ? j.data : [];
}
function pickSignature(list: any[]) {
  const ok = list.filter((x) => String(x?.content || "").trim());
  return ok.find((x) => /ORG/i.test(String(x.signatureType || ""))) || ok.find((x) => /ADMIN/i.test(String(x.signatureType || ""))) || ok.sort((a, b) => (a.position ?? 99) - (b.position ?? 99))[0] || null;
}
async function invoiceMail(uid: string, body: any, c: any) {
  const sh = await sharedTok(BILLING);
  const useShared = !!(sh?.refresh_token && sh.account_id);
  const t = useShared ? sh : await tok(uid);
  if (!t?.refresh_token || !t.account_id) return { error: "Liga primeiro a tua conta Zoho Mail (Definições).", needs_connect: true };
  const to = String(body.to || "").trim(), cc = String(body.cc || "").trim();
  if (!to || !okMail(to)) throw new Error("Indica o email do cliente para faturas.");
  if (cc && !okMail(cc)) throw new Error("Há um email em Cc que não é válido.");
  const ids = (Array.isArray(body.document_ids) ? body.document_ids : []).map(String).filter((x: string) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 10);
  if (!ids.length) throw new Error("Escolhe pelo menos uma fatura.");
  const { data: docs } = await admin.from("moloni_documents").select("id,number,kind,status,pdf_path,payload").in("id", ids);
  const ok = (docs || []).filter((d: any) => d.status === "emitido" && d.pdf_path);
  if (ok.length !== ids.length) throw new Error("Há faturas sem PDF guardado ou ainda não emitidas.");
  const access = useShared ? await sharedAccess(t, c) : await accessToken(uid, t, c);
  const api = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`;
  const H = { Authorization: `Zoho-oauthtoken ${access}` };
  const attachments: Record<string, unknown>[] = [];
  for (const d of ok as any[]) {
    const { data: f, error } = await admin.storage.from("contabilidade").download(d.pdf_path);
    if (error || !f) throw new Error(`Não consegui ler o PDF da fatura ${d.number}.`);
    const bin = new Uint8Array(await f.arrayBuffer());
    const name = `Fatura ${String(d.number || "").replace(/[\\/:*?"<>|]+/g, "-")}.pdf`;
    const up = await fetchRetry(`${api}/messages/attachments?fileName=${encodeURIComponent(name)}`, { method: "POST", headers: { ...H, "Content-Type": "application/octet-stream" }, body: bin });
    const uj = await up.json().catch(() => ({}));
    const att = Array.isArray(uj?.data) ? uj.data[0] : uj?.data;
    if (!up.ok || !att?.storeName) throw new Error(`O Zoho não aceitou o anexo ${name} (${up.status}).`);
    attachments.push({ storeName: att.storeName, attachmentPath: att.attachmentPath, attachmentName: att.attachmentName || name });
  }
  let from = useShared ? BILLING : t.email, billingOk = useShared;
  if (!useShared) try {
    const ar = await fetchRetry(api, { headers: H }); const aj = await ar.json().catch(() => ({}));
    const acc = Array.isArray(aj?.data) ? aj.data[0] : aj?.data;
    const sends: string[] = [...(acc?.sendMailDetails || []).map((x: any) => String(x.fromAddress || x.sendMailId || "")), ...(acc?.emailAddress || []).map((x: any) => String(x.mailId || ""))];
    billingOk = sends.some((a) => a.toLowerCase() === BILLING);
    if (billingOk) from = BILLING;
  } catch { /* fica com o endereço da pessoa */ }
  // do billing@ vai a assinatura da faturação (sem despedida pessoal); da caixa da pessoa, a assinatura dela
  // ordem: assinatura guardada na plataforma para a caixa (zoho_shared_tokens.signature) → a do próprio Zoho → a genérica
  let sig = BILLING_SIG;
  if (useShared) {
    if (String(sh?.signature || "").trim()) sig = String(sh.signature);
    else { try { const z = pickSignature(await zohoSignatures(api, H)); if (z) sig = String(z.content); } catch { /* fica a genérica */ } }
  }
  if (from !== BILLING) { const { data: pr } = await admin.from("profiles").select("mail_signature").eq("id", uid).maybeSingle(); sig = pr?.mail_signature || ""; }
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#000000">${String(body.html || "")}${sig ? `<br>${sig}` : ""}</div>`;
  const draft = body.mode !== "send";
  const msg: Record<string, unknown> = { fromAddress: from, toAddress: to, subject: String(body.subject || "").slice(0, 250), content: html, mailFormat: "html", attachments };
  if (draft) msg.mode = "draft";
  if (cc) msg.ccAddress = cc;
  const r = await fetchRetry(`${api}/messages`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
  const rj = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`O Zoho não ${draft ? "criou o rascunho" : "enviou o email"} (${r.status}): ${JSON.stringify(rj).slice(0, 200)}`);
  const now = new Date().toISOString();
  const patch = draft ? { mail_draft_id: String(rj?.data?.messageId || "rascunho"), mail_to: to, mail_cc: cc || null }
    : { mailed_at: now, mailed_by: uid, mail_to: to, mail_cc: cc || null, mail_from: from };
  await admin.from("moloni_documents").update(patch).in("id", ids);
  if (useShared) await setShared(BILLING, { last_error: null }); else await setTok(uid, { last_error: null });
  return { ok: true, sent: !draft, from, billing_ok: billingOk, attachments: attachments.length, open_url: `${t.api_domain || "https://mail.zoho.eu"}/zm/#mail/folder/${draft ? "drafts" : "sent"}` };
}
// email simples a partir da caixa billing@ (ex.: pedir faturas a fornecedores), com a assinatura da faturação
// POST { action: 'billing_mail', to, cc?, subject, html, mode: 'send' | 'draft' }
async function billingMail(body: any, c: any) {
  const sh = await sharedTok(BILLING);
  if (!(sh?.refresh_token && sh.account_id)) return { error: "A caixa billing@ ainda não está ligada à plataforma." };
  const to = String(body.to || "").trim(), cc = String(body.cc || "").trim();
  if (!to || !okMail(to)) throw new Error("Indica o email do destinatário.");
  if (cc && !okMail(cc)) throw new Error("Há um email em Cc que não é válido.");
  const access = await sharedAccess(sh, c);
  const api = `${sh.api_domain || "https://mail.zoho.eu"}/api/accounts/${sh.account_id}`;
  const sig = String(sh.signature || "").trim() || BILLING_SIG;
  const draft = body.mode === "draft";
  const msg: Record<string, unknown> = { fromAddress: BILLING, toAddress: to, subject: String(body.subject || "").slice(0, 250), mailFormat: "html",
    content: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#000000">${String(body.html || "")}<br>${sig}</div>` };
  if (draft) msg.mode = "draft";
  if (cc) msg.ccAddress = cc;
  const r = await fetchRetry(`${api}/messages`, { method: "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
  const rj = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`O Zoho não ${draft ? "criou o rascunho" : "enviou o email"} (${r.status}): ${JSON.stringify(rj).slice(0, 200)}`);
  return { ok: true, sent: !draft, from: BILLING, open_url: `${sh.api_domain || "https://mail.zoho.eu"}/zm/#mail/folder/${draft ? "drafts" : "sent"}` };
}
// o Supabase serve HTML como texto simples, por isso o resultado volta para a plataforma
const page = (title: string, text: string, ok: boolean) => new Response(null, { status: 302, headers: { Location: `${APP}/?zoho_mail=${ok ? "ok" : "erro"}&t=${encodeURIComponent(title)}&m=${encodeURIComponent(text)}` } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);

  // regresso do Zoho (redirect URI)
  if (req.method === "GET") {
    const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
    if (url.searchParams.get("error")) return page("Ligação cancelada", "Não foi dada autorização no Zoho. Podes tentar de novo na plataforma.", false);
    if (!/^[a-f0-9-]{36}$/.test(state) || !code) return page("Link inválido", "Volta à plataforma e tenta de novo.", false);
    const { data: sh } = await admin.from("zoho_shared_tokens").select("*").eq("state_nonce", state).maybeSingle();
    if (sh) {
      if (!sh.state_expires || new Date(sh.state_expires).getTime() < Date.now()) return page("Pedido expirado", "Volta à plataforma e gera outra vez o link da caixa partilhada.", false);
      const c = await cfg();
      const server = url.searchParams.get("accounts-server") || DEFAULT_ACCOUNTS;
      if (!okAccounts(server)) return page("Servidor Zoho desconhecido", "Tenta de novo.", false);
      try {
        const j = await tokenRequest(server, { grant_type: "authorization_code", client_id: c.mail_client_id, client_secret: c.mail_client_secret, code, redirect_uri: REDIRECT });
        if (!j.refresh_token) throw new Error("O Zoho não devolveu autorização permanente. Tenta de novo.");
        const apiDomain = server.replace("accounts.", "mail.");
        const r = await fetch(`${apiDomain}/api/accounts`, { headers: { Authorization: `Zoho-oauthtoken ${j.access_token}` } });
        const a = await r.json().catch(() => ({}));
        const list = Array.isArray(a?.data) ? a.data : [];
        const acc = list.find((x: any) => [x.primaryEmailAddress, x.mailboxAddress, x.incomingUserName].some((e: any) => String(e || "").toLowerCase() === sh.address));
        if (!acc?.accountId) {
          const who = list[0]?.primaryEmailAddress || "outra conta";
          await setShared(sh.address, { state_nonce: null, state_expires: null, last_error: `Autorizado com ${who}, não com ${sh.address}.` });
          return page("Conta errada", `Entraste no Zoho com ${who}. Abre o link numa janela privada e entra com ${sh.address}.`, false);
        }
        await setShared(sh.address, { refresh_token: j.refresh_token, access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString(),
          accounts_server: server, api_domain: apiDomain, account_id: String(acc.accountId), email: sh.address, display_name: acc.displayName || null,
          connected_at: new Date().toISOString(), state_nonce: null, state_expires: null, last_error: null });
        return page("Caixa ligada", `A caixa ${sh.address} ficou ligada à plataforma. As faturas passam a sair daqui. Podes fechar esta janela.`, true);
      } catch (e) {
        await setShared(sh.address, { last_error: String((e as Error).message || e).slice(0, 400) });
        return page("Não foi possível ligar", String((e as Error).message || e), false);
      }
    }
    const { data: t } = await admin.from("zoho_mail_tokens").select("*").eq("state_nonce", state).maybeSingle();
    if (!t || !t.state_expires || new Date(t.state_expires).getTime() < Date.now()) return page("Pedido expirado", "Volta à plataforma e carrega outra vez em “Ligar o Zoho Mail”.", false);
    const c = await cfg();
    const server = url.searchParams.get("accounts-server") || DEFAULT_ACCOUNTS;
    if (!okAccounts(server)) return page("Servidor Zoho desconhecido", "Tenta de novo.", false);
    try {
      const j = await tokenRequest(server, { grant_type: "authorization_code", client_id: c.mail_client_id, client_secret: c.mail_client_secret, code, redirect_uri: REDIRECT });
      if (!j.refresh_token) throw new Error("O Zoho não devolveu autorização permanente. Tenta de novo.");
      const apiDomain = server.replace("accounts.", "mail.");
      const r = await fetch(`${apiDomain}/api/accounts`, { headers: { Authorization: `Zoho-oauthtoken ${j.access_token}` } });
      const a = await r.json().catch(() => ({}));
      const acc = Array.isArray(a?.data) ? (a.data.find((x: any) => x.isDefaultAccount) || a.data[0]) : null;
      if (!r.ok || !acc?.accountId) throw new Error(`Não foi possível ler a conta de email (${r.status}).`);
      await setTok(t.user_id, { refresh_token: j.refresh_token, access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString(),
        accounts_server: server, api_domain: apiDomain, account_id: String(acc.accountId), email: acc.primaryEmailAddress || acc.mailboxAddress || acc.incomingUserName || null,
        display_name: acc.displayName || acc.accountDisplayName || null, connected_at: new Date().toISOString(), state_nonce: null, state_expires: null, last_error: null, scopes_v: SCOPES_V });
      return page("Zoho ligado", `O teu Zoho Mail${acc.primaryEmailAddress ? ` (${acc.primaryEmailAddress})` : ""} e o teu Zoho Calendar ficaram ligados. Podes fechar esta janela.`, true);
    } catch (e) {
      await setTok(t.user_id, { last_error: String((e as Error).message || e).slice(0, 400) });
      return page("Não foi possível ligar", String((e as Error).message || e), false);
    }
  }

  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }
  const c = await cfg();
  // email das faturas também por chave interna (rascunhos preparados pelo assistente, só em modo rascunho)
  if (body.action === "shared_signatures" && body.key) { // diagnóstico (só leitura): assinaturas que o Zoho tem para a caixa billing@
    const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
    if (!k?.value || body.key !== k.value) return json({ error: "no" }, 403);
    try {
      const sh = await sharedTok(BILLING); if (!sh?.refresh_token) return json({ error: "billing@ não ligado" }, 400);
      const access = await sharedAccess(sh, c);
      const list = await zohoSignatures(`${sh.api_domain || "https://mail.zoho.eu"}/api/accounts/${sh.account_id}`, { Authorization: `Zoho-oauthtoken ${access}` });
      return json({ signatures: list.map((x: any) => ({ id: x.id, name: x.name, type: x.signatureType, position: x.position, len: String(x.content || "").length, preview: String(x.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200) })), picked: pickSignature(list)?.name || null });
    } catch (e) { return json({ error: String((e as Error).message || e) }, 400); }
  }
  if (body.action === "invoice_mail" && body.key) {
    const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
    if (!k?.value || body.key !== k.value) return json({ error: "no" }, 403);
    const { data: p } = await admin.from("profiles").select("id").ilike("email", String(body.user_email || "")).maybeSingle();
    if (!p) return json({ error: "pessoa não encontrada" }, 404);
    try { return json(await invoiceMail(p.id, { ...body, mode: "draft" }, c)); }
    catch (e) { return json({ error: String((e as Error).message || e) }, 400); }
  }
  // ações com sessão
  const auth = req.headers.get("authorization") || "";
  const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sessão inválida." }, 401);
  const { data: prof } = await admin.from("profiles").select("role,status").eq("id", u.user.id).maybeSingle();
  if (prof?.status !== "ativo") return json({ error: "Sem acesso." }, 403);
  const uid = u.user.id;
  try {
    if (body.action === "invoice_mail") return json(await invoiceMail(uid, body, c));
    if (body.action === "billing_mail") return json(await billingMail(body, c));
    if (body.action === "shared_status") {
      const sh = await sharedTok(BILLING);
      return json({ address: BILLING, connected: !!(sh?.refresh_token && sh.account_id), connected_at: sh?.connected_at || null, last_error: sh?.last_error || null, is_admin: prof?.role === "admin" });
    }
    if (body.action === "shared_authurl") {
      if (prof?.role !== "admin") return json({ error: "Só administradores podem ligar a caixa da faturação." }, 403);
      if (!c.mail_client_id) return json({ error: "Falta configurar a aplicação Zoho (Client ID e Secret)." }, 400);
      const nonce = crypto.randomUUID();
      await setShared(BILLING, { state_nonce: nonce, state_expires: new Date(Date.now() + 30 * 60000).toISOString(), connected_by: uid });
      const q = new URLSearchParams({ scope: SCOPES, client_id: c.mail_client_id, response_type: "code", access_type: "offline", prompt: "consent", redirect_uri: REDIRECT, state: nonce });
      return json({ url: `${DEFAULT_ACCOUNTS}/oauth/v2/auth?${q}`, address: BILLING });
    }
    if (body.action === "status") {
      const t = await tok(uid);
      return json({ configured: !!(c.mail_client_id && c.mail_client_secret), connected: !!t?.refresh_token, email: t?.email || null, last_error: t?.last_error || null, redirect_uri: REDIRECT, is_admin: prof?.role === "admin", scopes_ok: (t?.scopes_v || 1) >= SCOPES_V });
    }
    if (body.action === "setup") {
      if (prof?.role !== "admin") return json({ error: "Só administradores." }, 403);
      const id = String(body.client_id || "").trim(), sec = String(body.client_secret || "").trim();
      if (!id || !sec) return json({ error: "Preenche o Client ID e o Client Secret." }, 400);
      await admin.from("zoho_config").update({ mail_client_id: id, mail_client_secret: sec }).eq("id", 1);
      return json({ ok: true });
    }
    if (body.action === "authurl") {
      if (!c.mail_client_id) return json({ error: "Falta configurar a aplicação Zoho (Client ID e Secret)." }, 400);
      const nonce = crypto.randomUUID();
      await setTok(uid, { state_nonce: nonce, state_expires: new Date(Date.now() + 15 * 60000).toISOString() });
      const q = new URLSearchParams({ scope: SCOPES, client_id: c.mail_client_id, response_type: "code", access_type: "offline", prompt: "consent", redirect_uri: REDIRECT, state: nonce });
      return json({ url: `${DEFAULT_ACCOUNTS}/oauth/v2/auth?${q}` });
    }
    // a minha agenda (Zoho Calendar, só leitura): eventos de todos os meus calendários entre duas datas (AAAA-MM-DD)
    if (body.action === "agenda") {
      const t = await tok(uid);
      if (!t?.refresh_token) return json({ connected: false, events: [] });
      const access = await accessToken(uid, t, c);
      const cal = String(t.accounts_server || DEFAULT_ACCOUNTS).replace("accounts.", "calendar.");
      const from = /^\d{4}-\d{2}-\d{2}$/.test(body.from) ? body.from : new Date().toISOString().slice(0, 10);
      const to = /^\d{4}-\d{2}-\d{2}$/.test(body.to) ? body.to : from;
      const H = { Authorization: `Zoho-oauthtoken ${access}` };
      const cr = await fetchRetry(`${cal}/api/v1/calendars`, { headers: H });
      const cj = await cr.json().catch(() => ({}));
      if (!cr.ok && (cr.status === 401 || /scope|OAUTH/i.test(JSON.stringify(cj).slice(0, 300)))) return json({ connected: true, needs_reconnect: true, events: [] });
      if (!cr.ok) throw new Error(`Zoho Calendar respondeu ${cr.status}`);
      const cals = (cj.calendars || []).filter((x: any) => x.include_infreebusy !== false || x.isdefault);
      const range = JSON.stringify({ start: from.replaceAll("-", ""), end: to.replaceAll("-", "") });
      const events: any[] = [];
      for (const k of cals.slice(0, 12)) {
        const r = await fetchRetry(`${cal}/api/v1/calendars/${encodeURIComponent(k.uid)}/events?range=${encodeURIComponent(range)}`, { headers: H });
        const j = await r.json().catch(() => ({}));
        for (const e of j.events || []) {
          if (e.isprivate && e.role === "attendee" && !e.title) continue;
          events.push({ title: e.title || "(sem título)", start: e.dateandtime?.start || null, end: e.dateandtime?.end || null, allday: !!e.isallday, calendar: k.name || "", color: k.color || null, location: e.location || null, url: e.viewEventURL || null });
        }
      }
      events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
      return json({ connected: true, events, scopes_ok: (t.scopes_v || 1) >= SCOPES_V });
    }
    if (body.action === "disconnect") {
      await setTok(uid, { refresh_token: null, access_token: null, access_expires: null, account_id: null, email: null, connected_at: null });
      return json({ ok: true });
    }
    if (body.action === "draft") {
      const t = await tok(uid);
      if (!t?.refresh_token || !t.account_id) return json({ error: "Liga primeiro a tua conta Zoho Mail.", needs_connect: true }, 400);
      const to = String(body.to || "").trim();
      if (!/^[^@\s]+@[^@\s]+[.][^@\s]+$/.test(to.split(",")[0].trim())) return json({ error: "Indica o email do cliente." }, 400);
      const access = await accessToken(uid, t, c);
      const base = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`;
      const attachments: Record<string, unknown>[] = [];
      if (body.file_b64) {
        const fileName = String(body.file_name || "Proposta.pdf").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120);
        const bin = Uint8Array.from(atob(String(body.file_b64)), (ch) => ch.charCodeAt(0));
        if (!bin.length || bin.length > 15 * 1024 * 1024) return json({ error: "O anexo não foi gerado." }, 400);
        const up = await fetch(`${base}/messages/attachments?fileName=${encodeURIComponent(fileName)}`, { method: "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/octet-stream" }, body: bin });
        const uj = await up.json().catch(() => ({}));
        const att = Array.isArray(uj?.data) ? uj.data[0] : uj?.data;
        if (!up.ok || !att?.storeName) throw new Error(`O Zoho não aceitou o anexo (${up.status}): ${JSON.stringify(uj).slice(0, 200)}`);
        attachments.push({ storeName: att.storeName, attachmentPath: att.attachmentPath, attachmentName: att.attachmentName || fileName });
      }
      const msg: Record<string, unknown> = { fromAddress: t.email, toAddress: to, subject: String(body.subject || ""), content: String(body.html || ""), mailFormat: "html", mode: "draft" };
      if (attachments.length) msg.attachments = attachments;
      if (body.cc) msg.ccAddress = String(body.cc);
      const r = await fetch(`${base}/messages`, { method: "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
      const rj = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`O Zoho não criou o rascunho (${r.status}): ${JSON.stringify(rj).slice(0, 200)}`);
      await setTok(uid, { last_error: null });
      return json({ ok: true, open_url: `${(t.api_domain || "https://mail.zoho.eu")}/zm/#mail/folder/drafts`, data: rj?.data || null });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) {
    const m = String((e as Error).message || e);
    await setTok(uid, { last_error: m.slice(0, 400) });
    return json({ error: m }, 400);
  }
});
