// Are&Be · Plataforma interna — Envios comerciais (emails individuais pelo Zoho Mail)
// Cada email sai da caixa Zoho Mail de quem criou o envio, só com o destinatário no "Para".
//
// POST com cabeçalho x-outreach-secret  { action: "tick" }   → chamado pelo agendamento a cada minuto
// POST com sessão de utilizador          { action: "test" | "start", campaign_id }
//
// Regras do tick, por remetente: no máximo 1 email por intervalo (por defeito 2 min), só no horário
// definido (hora de Lisboa, dias úteis por defeito) e até ao limite diário do envio.
import { createClient } from "npm:@supabase/supabase-js@2";

const DEFAULT_ACCOUNTS = "https://accounts.zoho.eu";
const TZ = "Europe/Lisbon";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-outreach-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

/* ---------- texto do email (mesmo formato dos emails da plataforma: Arial 10, preto, legível em tema escuro) ---------- */
const NL = "\n";
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const MAIL_TXT = "color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1.45";
const MAIL_DARK = '<style>:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme:dark){.arebe-mail,.arebe-mail span{color:#f2f2f2!important}.arebe-mail a{color:#8ab4f8!important}}[data-ogsc] .arebe-mail,[data-ogsc] .arebe-mail span{color:#f2f2f2!important}[data-ogsc] .arebe-mail a{color:#8ab4f8!important}</style>';
const MAIL_A = "color:#1a5fb4;text-decoration:underline";
const MDLINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
const linkifyEsc = (s: string) => s.replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="${MAIL_A}">$1</a>`);
function htmlOfMd(s: string) {
  return String(s || "").replace(/\r\n?/g, NL).split(NL).map((l) => {
    let out = "", last = 0;
    for (const m of l.matchAll(MDLINK)) { out += linkifyEsc(esc(l.slice(last, m.index))) + `<a href="${esc(m[2])}" style="${MAIL_A}">${esc(m[1])}</a>`; last = (m.index || 0) + m[0].length; }
    return (out + linkifyEsc(esc(l.slice(last)))).replace(/\*\*([^*]+?)\*\*/g, '<strong style="font-weight:bold">$1</strong>');
  }).map((l) => `<span style="color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:10pt">${l || "&nbsp;"}</span>`).join("<br>");
}
const fill = (s: string, v: Record<string, string>) => String(s || "")
  .replace(/[{]([a-z_]+)[}]/g, (m, k) => (v[k] != null ? v[k] : m))
  .replace(/Olá ,/g, "Olá,").replace(/Caro\(a\) ,/g, "Caro(a),").replace(/ ,/g, ",");
export const OPTOUT_LINE = "Se preferir não voltar a receber emails nossos, basta responder a este email com «Remover».";
const SIG = "\u0000ASSINATURA\u0000";
// sig: HTML da assinatura do Zoho Mail de quem envia; sem ela, usa nome + Are&Be
function render(c: any, r: any, senderName: string, sig?: string | null) {
  const vars = { nome: r?.first_name || "", empresa: r?.company || "", assinatura: sig ? SIG : `${senderName || ""}${NL}Are&Be` };
  let body = fill(c.body || "", vars);
  let html = htmlOfMd(body);
  if (sig) html = html.replace(new RegExp(`<span[^>]*>${SIG}</span>`, "g"), `</div><div class="arebe-sig">${sig}</div><div class="arebe-mail" style="${MAIL_TXT}">`).split(SIG).join(sig);
  // frase para sair: depois da assinatura, pequena e a cinza (legível, sem parecer escondida)
  const optout = c.include_optout ? `<div style="margin-top:18px;font-family:Arial,Helvetica,sans-serif;font-size:8pt;line-height:1.4;color:#8c8c8c">${esc(OPTOUT_LINE)}</div>` : "";
  return { subject: fill(c.subject || "", vars).trim(), html: `${MAIL_DARK}<div class="arebe-mail" style="${MAIL_TXT}">${html}</div>${optout}` };
}

/* ---------- hora de Lisboa ---------- */
function lisbon(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24, minute = Number(p.minute);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, hour, minute);
  const offset = wall - Math.floor(now.getTime() / 60000) * 60000; // ms à frente de UTC
  const midnight = new Date(Date.UTC(+p.year, +p.month - 1, +p.day) - offset);
  return { hour, weekend: p.weekday === "Sat" || p.weekday === "Sun", midnight, ymd: `${p.year}-${p.month}-${p.day}` };
}
const inWindow = (c: any, L: ReturnType<typeof lisbon>) => (!c.weekdays_only || !L.weekend) && L.hour >= c.start_hour && L.hour < c.end_hour;
const addDays = (ymd: string, n: number) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/* ---------- Zoho Mail (a caixa de cada pessoa, ligada na plataforma) ---------- */
async function cfg() { const { data } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single(); return (data || {}) as any; }
async function tok(uid: string) { const { data } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", uid).maybeSingle(); return data as any; }
class AuthErr extends Error {}
async function accessToken(uid: string, t: any, c: any) {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 60000) return t.access_token as string;
  if (!t.refresh_token) throw new AuthErr("A conta Zoho Mail não está ligada na plataforma.");
  const r = await fetch(`${t.accounts_server || DEFAULT_ACCOUNTS}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: t.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !j.access_token) throw new AuthErr(`O Zoho recusou a ligação (${j.error || r.status}). Volta a ligar o Zoho Mail na plataforma.`);
  await admin.from("zoho_mail_tokens").update({ access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString(), updated_at: new Date().toISOString() }).eq("user_id", uid);
  return j.access_token as string;
}
async function sender(uid: string) {
  const [t, c] = await Promise.all([tok(uid), cfg()]);
  if (!c.mail_client_id || !c.mail_client_secret) throw new AuthErr("O Zoho Mail ainda não está configurado na plataforma.");
  if (!t?.refresh_token || !t.account_id || !t.email) throw new AuthErr("A conta Zoho Mail não está ligada na plataforma.");
  return { t, c };
}
async function zohoSend(uid: string, s: { t: any; c: any }, to: string, subject: string, html: string) {
  const access = await accessToken(uid, s.t, s.c);
  const r = await fetch(`${s.t.api_domain || "https://mail.zoho.eu"}/api/accounts/${s.t.account_id}/messages`, {
    method: "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fromAddress: s.t.email, toAddress: to, subject, content: html, mailFormat: "html" }),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 || j?.data?.errorCode === "INVALID_OAUTHTOKEN") throw new AuthErr("O Zoho recusou o envio (sessão expirada). Volta a ligar o Zoho Mail na plataforma.");
  if (!r.ok || (j?.status?.code && j.status.code >= 300)) throw new Error(`O Zoho não enviou (${r.status}): ${String(j?.data?.moreInfo || j?.status?.description || JSON.stringify(j)).slice(0, 200)}`);
  return String(j?.data?.messageId || "");
}
// assinatura definida no Zoho Mail (a da caixa que envia; senão a primeira)
async function zohoSignature(uid: string, s: { t: any; c: any }, raw = false): Promise<any> {
  const access = await accessToken(uid, s.t, s.c);
  const r = await fetch(`${s.t.api_domain || "https://mail.zoho.eu"}/api/accounts/signature`, { headers: { Authorization: `Zoho-oauthtoken ${access}` } });
  const j = await r.json().catch(() => ({}));
  if (raw) return { status: r.status, body: j };
  const list = Array.isArray(j?.data) ? j.data : [];
  const mine = list.find((x: any) => JSON.stringify(x.assignUsers || x.assignedTo || "").toLowerCase().includes(String(s.t.email).toLowerCase()))
    || list.find((x: any) => x.isDefault || x.default) || list[0];
  const html = String(mine?.content || "").trim();
  return html || null;
}
const sigCache = new Map<string, string | null>();
// 1.º a assinatura guardada na plataforma (perfil); 2.º a do Zoho Mail; sem nenhuma, nome + Are&Be
async function signatureFor(uid: string, s: { t: any; c: any }) {
  if (!sigCache.has(uid)) {
    const { data } = await admin.from("profiles").select("mail_signature").eq("id", uid).maybeSingle();
    const own = String(data?.mail_signature || "").trim();
    if (own) sigCache.set(uid, own);
    else { try { sigCache.set(uid, await zohoSignature(uid, s)); } catch { sigCache.set(uid, null); } }
  }
  return sigCache.get(uid) || null;
}
const validEmail = (e: string) => /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(e);

async function notify(uid: string, title: string, body: string, url: string) {
  await admin.from("notifications").insert({ user_id: uid, kind: "envio", title, body, url }).then(() => {}, () => {});
}
async function profileName(uid: string) { const { data } = await admin.from("profiles").select("full_name").eq("id", uid).maybeSingle(); return data?.full_name || ""; }

/* ---------- um passo do agendamento ---------- */
async function tick() {
  const now = new Date(), L = lisbon(now), log: string[] = [];
  // envios que ficaram a meio (ex.: a função foi interrompida): não se reenviam sozinhos, para não duplicar
  await admin.from("outreach_recipients").update({ status: "erro", error: "Envio interrompido. Confirma nos Enviados do Zoho se saiu antes de voltar a pôr em pendente." })
    .eq("status", "a_enviar").lt("claimed_at", new Date(now.getTime() - 10 * 60000).toISOString());

  const { data: camps } = await admin.from("outreach_campaigns").select("*").eq("status", "a_enviar").order("started_at", { ascending: true });
  const byOwner = new Map<string, any[]>();
  for (const c of camps || []) { if (!byOwner.has(c.owner_id)) byOwner.set(c.owner_id, []); byOwner.get(c.owner_id)!.push(c); }

  for (const [owner, list] of byOwner) {
    // ritmo por remetente (vários envios da mesma pessoa não aceleram o ritmo)
    const last = Math.max(0, ...list.map((c) => (c.last_sent_at ? new Date(c.last_sent_at).getTime() : 0)));
    const gap = Math.min(...list.map((c) => c.interval_min)) * 60000 - 20000;
    if (now.getTime() - last < gap) { log.push(`${owner}: a aguardar intervalo`); continue; }

    for (const c of list) {
      if (!inWindow(c, L)) { log.push(`${c.name}: fora do horário`); continue; }
      const { count: today } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true })
        .eq("campaign_id", c.id).eq("status", "enviado").gte("sent_at", L.midnight.toISOString());
      if ((today || 0) >= c.daily_cap) { log.push(`${c.name}: limite diário`); continue; }

      let s: any;
      try { s = await sender(owner); }
      catch (e) {
        const m = String((e as Error).message);
        await admin.from("outreach_campaigns").update({ status: "pausado", last_error: m }).eq("id", c.id);
        await notify(owner, `Envio "${c.name}" em pausa`, m, `#/envio/${c.id}`);
        continue;
      }

      // próximo destinatário (salta quem pediu para sair)
      let r: any = null;
      for (let i = 0; i < 10 && !r; i++) {
        const { data: claimed, error } = await admin.rpc("outreach_claim", { p_campaign: c.id });
        if (error) { log.push(`${c.name}: ${error.message}`); break; }
        const row = Array.isArray(claimed) ? claimed[0] : claimed;
        if (!row) break;
        const email = String(row.email || "").trim().toLowerCase();
        const { data: opt } = await admin.from("mail_optouts").select("email").eq("email", email).maybeSingle();
        if (opt) { await admin.from("outreach_recipients").update({ status: "excluido", error: "Pediu para não receber emails." }).eq("id", row.id); continue; }
        if (!validEmail(email)) { await admin.from("outreach_recipients").update({ status: "erro", error: "Email inválido." }).eq("id", row.id); continue; }
        r = row;
      }
      if (!r) {
        const { count: busy } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).in("status", ["pendente", "a_enviar"]);
        if (!busy) {
          await admin.from("outreach_campaigns").update({ status: "concluido", finished_at: now.toISOString() }).eq("id", c.id);
          const { count: sent } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", "enviado");
          await notify(owner, `Envio "${c.name}" concluído`, `${sent || 0} email${sent === 1 ? "" : "s"} enviado${sent === 1 ? "" : "s"}.`, `#/envio/${c.id}`);
        }
        continue;
      }

      const msg = render(c, r, await profileName(owner), await signatureFor(owner, s));
      try {
        const id = await zohoSend(owner, s, r.email.trim(), msg.subject, msg.html);
        const at = new Date().toISOString();
        await admin.from("outreach_recipients").update({ status: "enviado", sent_at: at, error: null, zoho_message_id: id || null }).eq("id", r.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: at, last_error: null }).eq("id", c.id);
        // CRM: oportunidades ainda "Por contactar" deste contacto (ou da entidade) passam a "Contactado"
        const deals = admin.from("deals").update({ stage: "contactado", next_step: `Follow-up do email comercial "${c.name}"`, next_step_date: addDays(L.ymd, 4) }).eq("stage", "por_contactar");
        if (r.contact_id) await deals.eq("contact_id", r.contact_id);
        else if (r.client_id) await deals.eq("client_id", r.client_id).is("contact_id", null);
        log.push(`${c.name}: enviado para ${r.email}`);
      } catch (e) {
        const m = String((e as Error).message || e).slice(0, 400);
        await admin.from("outreach_recipients").update({ status: e instanceof AuthErr ? "pendente" : "erro", error: e instanceof AuthErr ? null : m, claimed_at: null }).eq("id", r.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: new Date().toISOString(), last_error: m }).eq("id", c.id);
        // sessão do Zoho em baixo, ou 3 erros seguidos: pausa e avisa
        const { data: lastRows } = await admin.from("outreach_recipients").select("status").eq("campaign_id", c.id).in("status", ["enviado", "erro"]).order("updated_at", { ascending: false }).limit(3);
        if (e instanceof AuthErr || ((lastRows || []).length === 3 && lastRows!.every((x: any) => x.status === "erro"))) {
          await admin.from("outreach_campaigns").update({ status: "pausado" }).eq("id", c.id);
          await notify(owner, `Envio "${c.name}" em pausa`, m, `#/envio/${c.id}`);
        }
        log.push(`${c.name}: erro ${m}`);
      }
      break; // um email por remetente em cada intervalo
    }
  }
  return log;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método não suportado." }, 405);
  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }

  // agendamento
  const secret = req.headers.get("x-outreach-secret");
  if (secret) {
    const { data: k } = await admin.from("outreach_config").select("hook_secret").eq("id", 1).single();
    if (!k?.hook_secret || secret !== k.hook_secret) return json({ error: "no" }, 403);
    if (body.action === "signature") { try { return json(await zohoSignature(String(body.user_id), await sender(String(body.user_id)), true)); } catch (e) { return json({ error: String(e) }, 500); } }
    try { return json({ ok: true, log: await tick() }); } catch (e) { return json({ error: String(e) }, 500); }
  }

  // ações com sessão
  const auth = req.headers.get("authorization") || "";
  const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sessão inválida." }, 401);
  const { data: prof } = await admin.from("profiles").select("full_name,status").eq("id", u.user.id).maybeSingle();
  if (prof?.status !== "ativo") return json({ error: "Sem acesso." }, 403);
  const uid = u.user.id;
  const { data: c } = await admin.from("outreach_campaigns").select("*").eq("id", String(body.campaign_id || "")).maybeSingle();
  if (!c) return json({ error: "Envio não encontrado." }, 404);

  try {
    if (body.action === "test") {
      const s = await sender(uid);
      const { data: sample } = await admin.from("outreach_recipients").select("*").eq("campaign_id", c.id).order("position").limit(1).maybeSingle();
      const msg = render(c, sample || { first_name: (prof?.full_name || "").split(" ")[0], company: "Entidade de exemplo" }, await profileName(c.owner_id), await signatureFor(uid, s));
      if (!msg.subject) return json({ error: "Falta o assunto do email." }, 400);
      await zohoSend(uid, s, s.t.email, `[Teste] ${msg.subject}`, msg.html);
      return json({ ok: true, to: s.t.email, sample: sample ? (sample.first_name || sample.email) : null });
    }
    if (body.action === "signature") {
      const s = await sender(uid);
      return json({ html: await zohoSignature(uid, s) });
    }
    if (body.action === "start") {
      if (c.owner_id !== uid) return json({ error: "Só quem criou o envio o pode iniciar: os emails saem da caixa dessa pessoa." }, 403);
      if (!String(c.subject || "").trim() || !String(c.body || "").trim()) return json({ error: "Escreve o assunto e a mensagem antes de iniciar." }, 400);
      if (!["rascunho", "pausado"].includes(c.status)) return json({ error: "Este envio não pode ser iniciado no estado atual." }, 400);
      await sender(uid);
      const { count } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", "pendente");
      if (!count) return json({ error: "Não há destinatários pendentes neste envio." }, 400);
      await admin.from("outreach_campaigns").update({ status: "a_enviar", started_at: c.started_at || new Date().toISOString(), last_error: null }).eq("id", c.id);
      return json({ ok: true, pending: count, in_window: inWindow(c, lisbon()) });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 400);
  }
});
