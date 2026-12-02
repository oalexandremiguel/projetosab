import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
const DEFAULT_ACCOUNTS = "https://accounts.zoho.eu";
const TZ = "Europe/Lisbon";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-outreach-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const NL = "\n";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MAIL_TXT = "color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1.45";
const MAIL_DARK = "<style>:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme:dark){.arebe-mail,.arebe-mail span{color:#f2f2f2!important}.arebe-mail a{color:#8ab4f8!important}}[data-ogsc] .arebe-mail,[data-ogsc] .arebe-mail span{color:#f2f2f2!important}[data-ogsc] .arebe-mail a{color:#8ab4f8!important}</style>";
const MAIL_A = "color:#1a5fb4;text-decoration:underline";
const MDLINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
const linkifyEsc = (s) => s.replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="${MAIL_A}">$1</a>`);
const AREBE_HL = '<b style="background-color:#FCCB00;color:#000000;font-weight:bold;padding:0 2px">Are&amp;Be</b>';
const hlAreBe = (h) => h.replace(/(^|>)([^<]*)/g, (_m, a, t) => a + t.replace(/Are&amp;Be/g, AREBE_HL));
function htmlOfMd(s) {
  return String(s || "").replace(/\r\n?/g, NL).split(NL).map((l) => {
    let out = "", last = 0;
    for (const m of l.matchAll(MDLINK)) {
      out += linkifyEsc(esc(l.slice(last, m.index))) + `<a href="${esc(m[2])}" style="${MAIL_A}">${esc(m[1])}</a>`;
      last = (m.index || 0) + m[0].length;
    }
    return (out + linkifyEsc(esc(l.slice(last)))).replace(/\*\*([^*]+?)\*\*/g, '<strong style="font-weight:bold">$1</strong>');
  }).map(hlAreBe).map((l) => `<span style="color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:10pt">${l || "&nbsp;"}</span>`).join("<br>");
}
const fill = (s, v) => String(s || "").replace(/[{]([a-z_]+)[}]/g, (m, k) => v[k] != null ? v[k] : m).replace(/Olá ,/g, "Ol\xE1,").replace(/Caro\(a\) ,/g, "Caro(a),").replace(/ ,/g, ",");
const DEFAULT_FU_BODY = "Ol\xE1 {nome}, tudo bem por a\xED?\n\nVolto ao email que vos enviei h\xE1 uns dias, para saber se tiveram oportunidade de ver.\n\nSe fizer sentido, podemos falar **30 minutos esta semana**. [Podem escolher aqui o hor\xE1rio](https://projetosab.areandbe.pt/reuniao?origem=follow-up)\n\n{assinatura}";
const OPTOUT_LINE = "Se preferirem n\xE3o voltar a receber emails nossos, basta responder a este email com \xABRemover\xBB.";
const SIG = "\0ASSINATURA\0";
const TRACK = "https://projetosab.areandbe.pt/t";
const decAmp = (s) => s.replace(/&amp;/g, "&");
const b64u = (s) => {
  let b = "";
  for (const x of new TextEncoder().encode(s)) b += String.fromCharCode(x);
  return btoa(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const filesMd = (c) => (Array.isArray(c?.press_files) ? c.press_files : []).filter((f) => f && f.url).map((f) => `- [${String(f.label || f.name || "Ficheiro").replace(/[\[\]]/g, "")}](${f.url})`).join(NL);
function render(c, r, senderName, sig, track) {
  const vars = { nome: r?.first_name || "", empresa: r?.company || "", ficheiros: filesMd(c), link: r?.link_url || "", assinatura: sig ? SIG : `${senderName || ""}${NL}Are&Be` };
  let body = fill(c.body || "", vars);
  let html = htmlOfMd(body);
  if (track) html = html.replace(/href="(https?:\/\/[^"]+)"/g, (_m, u) => `href="${TRACK}/c/${track}/${b64u(decAmp(u))}"`);
  if (sig) html = html.replace(new RegExp(`<span[^>]*>${SIG}</span>`, "g"), `</div><div class="arebe-sig">${sig}</div><div class="arebe-mail" style="${MAIL_TXT}">`).split(SIG).join(sig);
  const optout = c.include_optout ? `<div style="margin-top:18px;font-family:Arial,Helvetica,sans-serif;font-size:8pt;line-height:1.4;color:#8c8c8c">${esc(OPTOUT_LINE)}</div>` : "";
  const pixel = track ? `<img src="${TRACK}/o/${track}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0">` : "";
  return { subject: fill(c.subject || "", vars).trim(), html: `${MAIL_DARK}<div class="arebe-mail" style="${MAIL_TXT}">${html}</div>${optout}${pixel}` };
}
function quoteOriginal(c, r, senderName, senderEmail, sig) {
  const orig = render(c, r, senderName, sig, null);
  const when = r?.sent_at ? new Date(r.sent_at) : /* @__PURE__ */ new Date();
  const dia = when.toLocaleDateString("pt-PT", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const hora = when.toLocaleTimeString("pt-PT", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const who = esc(`${senderName || ""}${senderEmail ? ` <${senderEmail}>` : ""}`.trim());
  return `<div style="margin-top:24px;font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#555555">No dia ${esc(dia)}, \xE0s ${esc(hora)}, ${who} escreveu:</div><blockquote style="margin:8px 0 0 0;padding:0 0 0 12px;border-left:2px solid #cccccc"><div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#555555"><b>Assunto:</b> ${esc(orig.subject)}</div>${orig.html}</blockquote>`;
}
function lisbon(now = /* @__PURE__ */ new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" }).formatToParts(now).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24, minute = Number(p.minute);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, hour, minute);
  const offset = wall - Math.floor(now.getTime() / 6e4) * 6e4;
  const midnight = new Date(Date.UTC(+p.year, +p.month - 1, +p.day) - offset);
  return { hour, weekend: p.weekday === "Sat" || p.weekday === "Sun", midnight, ymd: `${p.year}-${p.month}-${p.day}` };
}
const inWindow = (c, L) => (!c.weekdays_only || !L.weekend) && L.hour >= c.start_hour && L.hour < c.end_hour;
const addDays = (ymd, n) => {
  const d = /* @__PURE__ */ new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
async function cfg() {
  const { data } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single();
  return data || {};
}
async function tok(uid) {
  const { data } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", uid).maybeSingle();
  return data;
}
class AuthErr extends Error {
}
async function accessToken(uid, t, c) {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 6e4) return t.access_token;
  if (!t.refresh_token) throw new AuthErr("A conta Zoho Mail n\xE3o est\xE1 ligada na plataforma.");
  const r = await fetch(`${t.accounts_server || DEFAULT_ACCOUNTS}/oauth/v2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.mail_client_id, client_secret: c.mail_client_secret, refresh_token: t.refresh_token })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !j.access_token) throw new AuthErr(`O Zoho recusou a liga\xE7\xE3o (${j.error || r.status}). Volta a ligar o Zoho Mail na plataforma.`);
  await admin.from("zoho_mail_tokens").update({ access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1e3).toISOString(), updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("user_id", uid);
  return j.access_token;
}
async function sender(uid) {
  const [t, c] = await Promise.all([tok(uid), cfg()]);
  if (!c.mail_client_id || !c.mail_client_secret) throw new AuthErr("O Zoho Mail ainda n\xE3o est\xE1 configurado na plataforma.");
  if (!t?.refresh_token || !t.account_id || !t.email) throw new AuthErr("A conta Zoho Mail n\xE3o est\xE1 ligada na plataforma.");
  return { t, c };
}
async function zohoSend(uid, s, to, subject, html) {
  const access = await accessToken(uid, s.t, s.c);
  const r = await fetch(`${s.t.api_domain || "https://mail.zoho.eu"}/api/accounts/${s.t.account_id}/messages`, {
    method: "POST",
    headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fromAddress: s.t.email, toAddress: to, subject, content: html, mailFormat: "html" })
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 || j?.data?.errorCode === "INVALID_OAUTHTOKEN") throw new AuthErr("O Zoho recusou o envio (sess\xE3o expirada). Volta a ligar o Zoho Mail na plataforma.");
  if (!r.ok || j?.status?.code && j.status.code >= 300) throw new Error(`O Zoho n\xE3o enviou (${r.status}): ${String(j?.data?.moreInfo || j?.status?.description || JSON.stringify(j)).slice(0, 200)}`);
  return String(j?.data?.messageId || "");
}
async function zohoSignature(uid, s, raw = false) {
  const access = await accessToken(uid, s.t, s.c);
  const r = await fetch(`${s.t.api_domain || "https://mail.zoho.eu"}/api/accounts/signature`, { headers: { Authorization: `Zoho-oauthtoken ${access}` } });
  const j = await r.json().catch(() => ({}));
  if (raw) return { status: r.status, body: j };
  const list = Array.isArray(j?.data) ? j.data : [];
  const mine = list.find((x) => JSON.stringify(x.assignUsers || x.assignedTo || "").toLowerCase().includes(String(s.t.email).toLowerCase())) || list.find((x) => x.isDefault || x.default) || list[0];
  const html = String(mine?.content || "").trim();
  return html || null;
}
const sigCache = /* @__PURE__ */ new Map();
async function signatureFor(uid, s) {
  if (!sigCache.has(uid)) {
    const { data } = await admin.from("profiles").select("mail_signature").eq("id", uid).maybeSingle();
    const own = String(data?.mail_signature || "").trim();
    if (own) sigCache.set(uid, own);
    else {
      try {
        sigCache.set(uid, await zohoSignature(uid, s));
      } catch {
        sigCache.set(uid, null);
      }
    }
  }
  return sigCache.get(uid) || null;
}
const ACC = "https://accounts.zoho.eu";
const DAY = 864e5;
const AUTO_RE = /(fora do escrit[oó]rio|aus[eê]ncia|ausente|out of (the )?office|automatic reply|resposta autom[aá]tica|auto.?reply|autoresponder|f[eé]rias|vacation|risposta automatica|respuesta autom[aá]tica|r[eé]ponse automatique|automatische antwort|abwesenheit|fuera de la oficina)/i;
const AUTO_BODY = /(mensagem (gerada )?autom[aá]tica|resposta autom[aá]tica|email autom[aá]tico|n[aã]o responda a (este|esta)|do not reply|this is an automated|foi rece[cp]ionad[oa]|objeto do devido tratamento|automatically generated|estarei ausente|encontro-me ausente|i am (currently )?out of|(maternity|paternity|parental) leave|licen[cç]a (de )?(maternidade|parentalidade|paternidade)|won(&#39;|'|’)?t be checking|n[aã]o estarei a (consultar|ver)|currently away|limited access to (my )?e-?mail|registad[oa] (sob|com) (o |a )?(n\.?\s?º|n[uú]mero|refer[eê]ncia)|sistema de gest[aã]o documental|confirmamos a rece[cç][aã]o do seu e-?mail|acus(amos|a|o) (a )?rece[cç][aã]o|recebemos (o seu|a sua|o vosso|a vossa) (e-?mail|mensagem|pedido|contacto|comunica[cç][aã]o)|tentaremos ser breves|(encontra-se|est[aá]) (atualmente )?em an[aá]lise pel[oa]|unidade org[aâ]nica|foi (registad|encaminhad)[oa] (para|com|sob)|(n[uú]mero|n\.?\s?º) (de )?(ticket|pedido|processo|registo))/i;
const AUTO_SUBJ = /\[(ticket|case|caso|pedido|req(uest)?|incidente)[^\]]*\]|\bticket\s*#|\b(case|caso|pedido)\s*#\s*\w+/i;
const RECEIPT = /^\s*(not read|read|lida|lido|n[aã]o lida|n[aã]o lido|le[ií]do|lu|gelesen)\s*:/i;
const RECEIPT_BODY = /(eliminada sem ser lida|foi lida em|was deleted without being read|was read on)/i;
const subjWords = (s) => new Set(String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[{][a-z_]+[}]/g, " ").replace(/^\s*((re|res|fw|fwd|enc|reenc|aw|wg|tr)\s*:\s*)+/i, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2));
function aboutCampaign(subj, c) {
  const R = subjWords(subj);
  if (!R.size) return true;
  return [c?.subject, c?.followup_subject].filter(Boolean).some((cs) => {
    const C = subjWords(cs);
    if (!C.size) return false;
    let n = 0;
    C.forEach((w) => {
      if (R.has(w)) n++;
    });
    return n / C.size >= 0.6;
  });
}
const BOUNCE_FROM = /(mailer-daemon|postmaster|mail delivery)/i;
const BOUNCE_SUBJ = /(undeliver|n[aã]o (foi )?entregue|delivery (status|failure)|failure notice|returned mail|falha na entrega|mail delivery failed)/i;
const OPTOUT_RE = /\bremov(er|a|am)\b|unsubscribe|n[aã]o (quero|pretendo|desejo) (voltar a )?receber/i;
const fresh = (s) => String(s || "").split(/\s(?:De|From|Enviado|Sent|Data|Date)\s*:|-{3,}\s*(?:Original|Mensagem)|\sEm .{5,80} escreveu|\sOn .{5,80} wrote/i)[0];
const REFUSAL = /(n[aã]o (temos|teremos|tenho|terei|estamos|estaremos|estou) (qualquer |nenhum |grande |muito )?interes+e|sem interes+e|n[aã]o (estamos|estou|ficamos) interessad|not interested|no interest|n[aã]o (nos |me )?(faz|far[aá]|fazia) (muito )?sentido|n[aã]o se (enquadra|adequa|adequam|enquadram|aplica)|n[aã]o (fazemos|organizamos|realizamos|temos) (festas?|jantar|eventos?)|n[aã]o (estamos|estaremos) a (assumir|aceitar|receber|programar)|n[aã]o (podemos|poderemos|conseguimos) (atender|aceitar|avan[cç]ar)|j[aá] (temos|tem|t[eê]m|est[aá]|est[aã]o|foi|foram|fech[aá]mos|fechamos|definimos|organiz[aá]mos) [^.]{0,40}(organizad|fechad|definid|planead|tratad|conclu[ií]d|programa[cç][aã]o)|(temos|tem|t[eê]m|est[aá]|est[aã]o) j[aá] [^.]{0,20}(organizad|fechad|definid|planead|tratad)|planos fechados|programa[cç][aã]o [^.]{0,30}(fechad|conclu[ií]d|definid|complet))/i;
const INTEREST = /(gostar[ií]amos|(?<!n[aã]o )(tenho|temos) (todo o |muito )?interesse|podemos (marcar|agendar|falar|reunir)|marcar (uma )?reuni|enviem?(-nos| nos)? (uma |a )?(proposta|or[cç]amento)|or[cç]amento para|quanto (custa|fica)|valores?\b|pre[cç]os?\b|disponibilidade|kick-?off)/i;
const NATAL_DONE = /(natal|festa|jantar|evento)[^.]{0,80}(j[aá] |est[aá] |est[aã]o |foi )[^.]{0,20}(organizad|fechad|definid|planead|confirmad|tratad)|planos fechados|j[aá] (temos|t[eê]m) (o |a )?(evento|festa|jantar)[^.]{0,30}(organizad|fechad|definid)|(temos|tem|t[eê]m) j[aá] (organizad|fechad|definid|planead)[^.]{0,30}(evento|festa|jantar|natal)/i;
const isRefusal = (sum) => {
  const t = fresh(sum);
  return REFUSAL.test(t) && !INTEREST.test(t);
};
function sameperson(from, list) {
  const [lp, dom] = from.split("@");
  if (!lp || !dom || !lp.includes(".")) return null;
  const d1 = dom.split(".")[0];
  const hits = list.filter((r) => {
    const [l2, dm2] = String(r.email).toLowerCase().trim().split("@");
    if (l2 !== lp || !dm2) return false;
    const d2 = dm2.split(".")[0];
    return d1.length >= 4 && d2.length >= 4 && (d1.startsWith(d2) || d2.startsWith(d1));
  });
  return hits.length === 1 ? hits[0] : null;
}
const emailsIn = (s) => String(s || "").toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || [];
const OPTOUT_SUBJ = /^\s*((re|res|aw)\s*:\s*)*(remover|remove|remova|unsubscribe|sair da lista|cancelar subscri[cç][aã]o)\b/i;
const GENERIC_DOMAINS = /* @__PURE__ */ new Set(["gmail.com", "googlemail.com", "hotmail.com", "hotmail.pt", "outlook.com", "outlook.pt", "live.com", "live.com.pt", "msn.com", "sapo.pt", "yahoo.com", "yahoo.com.br", "icloud.com", "me.com", "netcabo.pt", "clix.pt", "iol.pt", "mail.telepac.pt", "gmx.com", "gmx.net", "protonmail.com", "proton.me", "aol.com", "zoho.com", "zohomail.eu"]);
const GENERIC_LOCAL = /* @__PURE__ */ new Set(["info", "geral", "general", "mail", "email", "contact", "contacto", "contato", "contactos", "office", "secretaria", "admin", "comercial", "reservas", "cultura"]);
function orgOf(email) {
  const d = String(email || "").toLowerCase().trim().split("@")[1] || "";
  if (!d || GENERIC_DOMAINS.has(d)) return null;
  const parts = d.split(".");
  if (parts.length > 1) parts.pop();
  if (parts.length > 1 && ["com", "co", "org", "gov", "net", "edu", "pt"].includes(parts[parts.length - 1])) parts.pop();
  const k = parts.slice(-1)[0].replace(/[^a-z0-9]/g, "");
  return k.length >= 3 ? k : null;
}
const domainOf = (email) => String(email || "").toLowerCase().trim().split("@")[1] || "";
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function matchOther(from, subj, watch, cById) {
  const [lp, dom] = from.split("@");
  if (!lp || !dom) return [];
  const open = watch.filter((r) => !r.outcome && aboutCampaign(subj, cById.get(r.campaign_id)));
  if (!open.length) return [];
  if (lp.includes(".") && lp.length >= 6) {
    const same = open.filter((r) => String(r.email).toLowerCase().split("@")[0] === lp);
    if (same.length === 1) return same;
  }
  const org = orgOf(from);
  if (org) return open.filter((r) => orgOf(r.email) === org);
  const L = norm(lp);
  const hits = open.filter((r) => {
    const [l2] = String(r.email).toLowerCase().split("@");
    const o2 = orgOf(r.email);
    return o2 && o2.length >= 5 && (L === o2 || L.includes(o2)) || !GENERIC_LOCAL.has(l2) && norm(l2).length >= 4 && L.includes(norm(l2));
  });
  return hits.length === 1 ? hits : [];
}
async function readerFor(owner) {
  const [{ data: t }, { data: p }, { data: rows }] = await Promise.all([
    admin.from("zoho_mail_tokens").select("email").eq("user_id", owner).maybeSingle(),
    admin.from("profiles").select("email").eq("id", owner).maybeSingle(),
    admin.from("integration_tokens").select("*").like("provider", "zoho_mail%")
  ]);
  const want = [t?.email, p?.email].filter(Boolean).map((x) => x.toLowerCase());
  for (const r of rows || []) {
    const accs = Array.isArray(r.account) ? r.account : r.account ? [r.account] : [];
    const a = accs.find((x) => want.includes(String(x.primaryEmailAddress || x.mailboxAddress || "").toLowerCase()));
    if (a) return { row: r, accountId: String(a.accountId) };
  }
  return null;
}
async function readerToken(r) {
  if (r.access_token && r.access_exp && new Date(r.access_exp).getTime() > Date.now() + 6e4) return r.access_token;
  const u = `${ACC}/oauth/v2/token?refresh_token=${encodeURIComponent(r.refresh_token)}&client_id=${encodeURIComponent(r.client_id)}&client_secret=${encodeURIComponent(r.client_secret)}&grant_type=refresh_token`;
  const j = await (await fetch(u, { method: "POST" })).json().catch(() => ({}));
  if (!j.access_token) throw new Error("A leitura da caixa Zoho n\xE3o est\xE1 autorizada.");
  await admin.from("integration_tokens").update({ access_token: j.access_token, access_exp: new Date(Date.now() + 50 * 6e4).toISOString() }).eq("provider", r.provider);
  return j.access_token;
}
async function zget(tok2, path) {
  const r = await fetch("https://mail.zoho.eu/api" + path, { headers: { Authorization: "Zoho-oauthtoken " + tok2 } });
  return await r.json().catch(() => ({}));
}
const todayYmd = () => lisbon().ymd;
async function ensureDeal(rec, c, owner, snippet) {
  if (rec.deal_id) return rec.deal_id;
  const first = rec.first_name || (rec.name || "").split(" ")[0] || rec.email;
  const step = { next_step: `Responder a ${first}: respondeu ao envio "${c.name}"`, next_step_date: todayYmd() };
  const org = orgOf(rec.email);
  if (org) {
    const { data: sib } = await admin.from("outreach_recipients").select("email,deal_id").eq("campaign_id", rec.campaign_id).not("deal_id", "is", null);
    const hit = (sib || []).find((x) => orgOf(x.email) === org);
    if (hit) return hit.deal_id;
  }
  if (rec.client_id) {
    const { data: open } = await admin.from("deals").select("id,stage").eq("client_id", rec.client_id).in("stage", ["por_contactar", "contactado", "follow_up", "em_conversa", "reuniao_agendada", "proposta", "negociacao"]).order("created_at", { ascending: false }).limit(1);
    if (open && open[0]) {
      const d2 = open[0];
      if (["por_contactar", "contactado", "follow_up"].includes(d2.stage)) await admin.from("deals").update({ stage: "em_conversa", ...step }).eq("id", d2.id);
      return d2.id;
    }
  }
  const { data: d } = await admin.from("deals").insert({
    name: `${c.deal_name || c.name}${rec.company ? " \xB7 " + rec.company : ""}`.slice(0, 200),
    client_id: rec.client_id,
    client_name: rec.company || "",
    contact_id: rec.contact_id,
    client_contact: rec.name,
    client_email: rec.email,
    stage: "em_conversa",
    owner_id: owner,
    created_by: owner,
    source: "Prospe\xE7\xE3o ativa (email)",
    icp: rec.icp,
    ...step,
    notes: `Respondeu ao envio comercial "${c.name}" (${(/* @__PURE__ */ new Date()).toLocaleDateString("pt-PT", { timeZone: TZ })}).${snippet ? "\n\n" + snippet : ""}`.slice(0, 4e3)
  }).select("id").single();
  return d?.id || null;
}
async function checkReplies(owner, force = false) {
  const { data: sy } = await admin.from("outreach_sync").select("*").eq("owner_id", owner).maybeSingle();
  if (!force && sy?.last_checked_at && Date.now() - new Date(sy.last_checked_at).getTime() < 10 * 6e4) return [];
  if (force && sy?.last_checked_at && Date.now() - new Date(sy.last_checked_at).getTime() < 9e4) return [];
  const log = [];
  const { data: camps } = await admin.from("outreach_campaigns").select("*").eq("owner_id", owner);
  const cById = new Map((camps || []).map((c) => [c.id, c]));
  if (!cById.size) return log;
  const since = new Date(Date.now() - 45 * DAY).toISOString();
  const { data: watch } = await admin.from("outreach_recipients").select("*").in("campaign_id", [...cById.keys()]).eq("status", "enviado").gt("sent_at", since).or("outcome.is.null,outcome.eq.respondeu");
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!watch?.length) {
    await admin.from("outreach_sync").upsert({ owner_id: owner, last_checked_at: now, last_error: null });
    return log;
  }
  const byEmail = /* @__PURE__ */ new Map();
  watch.forEach((r) => byEmail.set(String(r.email).toLowerCase(), r));
  async function handleMessage(m, t) {
    const from = String(m.fromAddress || "").toLowerCase().trim(), subj = String(m.subject || ""), sum = String(m.summary || "");
    if (BOUNCE_FROM.test(from) || BOUNCE_SUBJ.test(subj)) {
      const full = /(cheia|mailbox (is )?full|quota)/i.test(sum) ? "Email devolvido: a caixa de correio do destinat\xE1rio est\xE1 cheia." : "Email devolvido: o endere\xE7o n\xE3o existe ou recusou a mensagem.";
      for (const e of emailsIn(sum + " " + subj)) {
        const r = byEmail.get(e);
        if (r && !r.outcome && t > new Date(r.sent_at).getTime()) {
          await admin.from("outreach_recipients").update({ status: "erro", error: full }).eq("id", r.id);
          byEmail.delete(e);
          r.status = "erro";
          r.outcome = r.outcome || null;
          log.push(`devolvido: ${e}`);
        }
      }
      return;
    }
    if (RECEIPT.test(subj) || RECEIPT_BODY.test(sum.slice(0, 400))) return;
    if (from.endsWith("@areandbe.pt")) return;
    const own = byEmail.get(from) || sameperson(from, watch || []);
    if (own && !own.outcome && own.status === "enviado" && t > new Date(own.sent_at).getTime()) {
      if (OPTOUT_SUBJ.test(subj)) {
        const c = cById.get(own.campaign_id);
        for (const e of /* @__PURE__ */ new Set([from, String(own.email).toLowerCase().trim()]))
          await admin.from("mail_optouts").upsert({ email: e, reason: `Respondeu a pedir para sair \xB7 envio "${c?.name || ""}"` }, { onConflict: "email", ignoreDuplicates: true });
        await admin.from("outreach_recipients").update({ outcome: "saiu", replied_at: new Date(t).toISOString(), reply_subject: subj.slice(0, 300), reply_snippet: sum.slice(0, 400) }).eq("id", own.id);
        own.outcome = "saiu";
        log.push(`saiu: ${from}`);
        return;
      }
      if (AUTO_RE.test(subj) || AUTO_SUBJ.test(subj) || AUTO_BODY.test(sum.slice(0, 400))) {
        if (!own.auto_reply_at) {
          await admin.from("outreach_recipients").update({ auto_reply_at: new Date(t).toISOString(), auto_reply_subject: subj.slice(0, 300) }).eq("id", own.id);
          own.auto_reply_at = new Date(t).toISOString();
          log.push(`autom\xE1tica: ${from}`);
        }
        return;
      }
      if (aboutCampaign(subj, cById.get(own.campaign_id))) await replied(own, from, subj, sum, t, true);
      return;
    }
    if (own) return;
    if (AUTO_RE.test(subj) || AUTO_SUBJ.test(subj) || AUTO_BODY.test(sum.slice(0, 400))) return;
    const hits = matchOther(from, subj, watch || [], cById).filter((r) => r.status === "enviado" && t > new Date(r.sent_at).getTime());
    let dealId = null;
    for (const r of hits) dealId = await replied(r, from, subj, sum, t, false, dealId);
  }
  async function replied(r, from, subj, sum, t, own, dealHint = null) {
    const c = cById.get(r.campaign_id);
    const snippet = `${own ? "" : `[Respondeu de ${from}] `}${sum}`.slice(0, 400);
    const base = { replied_at: new Date(t).toISOString(), reply_subject: subj.slice(0, 300), reply_snippet: snippet };
    if (OPTOUT_RE.test(subj + " " + sum.slice(0, 300))) {
      if (own) for (const e of /* @__PURE__ */ new Set([from, String(r.email).toLowerCase().trim()]))
        await admin.from("mail_optouts").upsert({ email: e, reason: `Respondeu a pedir para sair \xB7 envio "${c?.name || ""}"` }, { onConflict: "email", ignoreDuplicates: true });
      else await admin.from("mail_optouts").upsert({ email: String(r.email).toLowerCase().trim(), reason: `${from} pediu para sair \xB7 envio "${c?.name || ""}"` }, { onConflict: "email", ignoreDuplicates: true });
      await admin.from("outreach_recipients").update({ outcome: "saiu", ...base }).eq("id", r.id);
      r.outcome = "saiu";
      log.push(`saiu: ${r.email}${own ? "" : " (por " + from + ")"}`);
      return dealHint;
    }
    if (c?.kind === "recrutamento") {
      await admin.from("outreach_recipients").update({ outcome: "respondeu", ...base }).eq("id", r.id);
      r.outcome = "respondeu";
      log.push(`recrutamento respondeu: ${from}`);
      await notify(owner, `${r.name || r.email} respondeu por email`, `Ao pedido "${c?.name || ""}". V\xEA a resposta e regista-a no pedido.`, `#/envio/${r.campaign_id}`);
      return dealHint;
    }
    if (c?.kind === "imprensa") {
      const stage = ["interessado", "publicado"].includes(r.press_stage) ? r.press_stage : "respondeu";
      await admin.from("outreach_recipients").update({ outcome: "respondeu", press_stage: stage, ...base }).eq("id", r.id);
      r.outcome = "respondeu";
      log.push(`imprensa respondeu: ${from}`);
      await notify(owner, `${r.name || r.email}${r.company ? " (" + r.company + ")" : ""} respondeu`, `Ao comunicado "${c?.name || ""}". Responde hoje e atualiza o pipeline.`, `#/envio/${r.campaign_id}`);
      return dealHint;
    }
    if (dealHint === "recusa" || !dealHint && isRefusal(sum)) {
      await admin.from("outreach_recipients").update({ outcome: "respondeu", reply_kind: "recusa", ...base }).eq("id", r.id);
      r.outcome = "respondeu";
      log.push(`recusou: ${r.email}${own ? "" : " (por " + from + ")"}`);
      if (dealHint !== "recusa") {
        const who = `${own ? r.name || r.email : from}${r.company ? " (" + r.company + ")" : ""}`;
        let extra = "";
        if (/vistoria corporate|natal/i.test(`${c?.name || ""} ${c?.deal_name || ""}`) && NATAL_DONE.test(fresh(sum))) {
          const L = lisbon(), y = Number(L.ymd.slice(0, 4)), m = Number(L.ymd.slice(5, 7)), ny = m >= 3 ? y + 1 : y;
          const title = `Vistoria Corporate \xB7 nova proposta para o Natal ${ny} \xB7 ${r.company || from}`.slice(0, 200);
          const { data: ex } = await admin.from("tasks").select("id").eq("title", title).limit(1);
          if (!ex?.length) await admin.from("tasks").insert({
            title,
            status: "por_fazer",
            priority: "normal",
            due_date: `${ny}-08-31`,
            assignee_id: owner,
            created_by: owner,
            description: `Responderam ao envio "${c?.name || ""}" que a festa de Natal deste ano j\xE1 estava organizada (${from}). Enviar nova proposta em agosto/setembro.

${fresh(sum).slice(0, 400)}`
          });
          extra = ` Deixei uma tarefa para enviar nova proposta em agosto de ${ny}.`;
        }
        await notify(owner, `${who} n\xE3o tem interesse`, `Respondeu ao envio "${c?.name || ""}". N\xE3o abri oportunidade no CRM.${extra} Se n\xE3o for recusa, abre a oportunidade no envio.`, `#/envio/${r.campaign_id}`);
      }
      return "recusa";
    }
    const dealId = dealHint || await ensureDeal(r, c, owner, snippet).catch(() => null);
    await admin.from("outreach_recipients").update({ outcome: "respondeu", ...base, deal_id: dealId }).eq("id", r.id);
    r.outcome = "respondeu";
    log.push(`respondeu: ${r.email}${own ? "" : " (por " + from + ")"}`);
    if (!dealHint) await notify(owner, `${own ? r.name || r.email : from}${r.company ? " (" + r.company + ")" : ""} respondeu`, `Ao envio "${c?.name || ""}". J\xE1 est\xE1 no CRM em "Em conversa": responde hoje.`, dealId ? `#/oportunidade/${dealId}` : `#/envio/${r.campaign_id}`);
    return dealId;
  }
  try {
    const { data: books } = await admin.from("booking_requests").select("email,deal_id,created_at").gt("created_at", since);
    for (const b of books || []) {
      const be = String(b.email || "").toLowerCase().trim();
      const own = byEmail.get(be), org = orgOf(be);
      const hits = own ? [own] : org ? (watch || []).filter((x) => orgOf(x.email) === org) : [];
      for (const r of hits) {
        if (r.outcome === "reuniao" || r.outcome === "saiu" || new Date(b.created_at) < new Date(r.sent_at)) continue;
        await admin.from("outreach_recipients").update({ outcome: "reuniao", replied_at: r.replied_at || b.created_at, deal_id: r.deal_id || b.deal_id || null }).eq("id", r.id);
        r.outcome = "reuniao";
        log.push(`reuni\xE3o: ${r.email}${own ? "" : " (marcada por " + be + ")"}`);
      }
    }
    const rd = await readerFor(owner);
    if (!rd) throw new Error("A leitura da caixa Zoho desta pessoa ainda n\xE3o est\xE1 ligada: as respostas n\xE3o s\xE3o detetadas.");
    const tok2 = await readerToken(rd.row);
    const fol = await zget(tok2, `/accounts/${rd.accountId}/folders`);
    const SKIP_FOLDERS = /^(sent|drafts|templates|outbox|trash|spam)$/i;
    const folders = (fol?.data || []).filter((f) => f.folderId && !SKIP_FOLDERS.test(String(f.folderType || "")) && !SKIP_FOLDERS.test(String(f.folderName || ""))).slice(0, 40);
    if (!folders.length) throw new Error("N\xE3o encontrei a caixa de entrada no Zoho.");
    const minSent = Math.min(...watch.map((r) => new Date(r.sent_at).getTime()));
    const floor = Math.max(minSent, sy?.last_seen_at ? new Date(sy.last_seen_at).getTime() - 5 * 6e4 : 0);
    let seen = sy?.last_seen_at ? new Date(sy.last_seen_at).getTime() : 0;
    const done = /* @__PURE__ */ new Set();
    for (const folder of folders) {
      let start = 1;
      for (let page = 0; page < 5; page++) {
        const res = await zget(tok2, `/accounts/${rd.accountId}/messages/view?folderId=${folder.folderId}&start=${start}&limit=200&sortBy=date&sortorder=false&includeto=true`);
        const list = Array.isArray(res?.data) ? res.data : [];
        if (!list.length) break;
        for (const m of list) {
          const t = Number(m.receivedTime) || 0;
          if (t < floor) continue;
          const key = String(m.messageId || "");
          if (key && done.has(key)) continue;
          if (key) done.add(key);
          seen = Math.max(seen, t);
          await handleMessage(m, t);
        }
        if (list.length < 200 || (Number(list[list.length - 1].receivedTime) || 0) < floor) break;
        start += list.length;
      }
    }
    await admin.from("outreach_sync").upsert({ owner_id: owner, last_checked_at: now, last_seen_at: seen ? new Date(seen).toISOString() : sy?.last_seen_at || null, last_error: null });
  } catch (e) {
    await admin.from("outreach_sync").upsert({ owner_id: owner, last_checked_at: now, last_seen_at: sy?.last_seen_at || null, last_error: String(e.message || e).slice(0, 300) });
    log.push(`verifica\xE7\xE3o: ${String(e.message || e)}`);
  }
  return log;
}
function workdaysSince(iso) {
  let d = new Date(iso), n = 0;
  const end = /* @__PURE__ */ new Date();
  d = new Date(d.getTime() + DAY);
  while (d <= end) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
    d = new Date(d.getTime() + DAY);
  }
  return n;
}
async function zohoReply(uid, s, messageId, to, subject, html) {
  if (messageId) {
    try {
      const access = await accessToken(uid, s.t, s.c);
      const r = await fetch(`${s.t.api_domain || "https://mail.zoho.eu"}/api/accounts/${s.t.account_id}/messages/${messageId}`, {
        method: "POST",
        headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reply", fromAddress: s.t.email, toAddress: to, subject, content: html, mailFormat: "html" })
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && !(j?.status?.code >= 300)) return String(j?.data?.messageId || messageId);
    } catch (_) {
    }
  }
  return await zohoSend(uid, s, to, subject, html);
}
const validEmail = (e) => /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(e);
async function notify(uid, title, body, url) {
  await admin.from("notifications").insert({ user_id: uid, kind: "envio", title, body, url }).then(() => {
  }, () => {
  });
}
async function profileName(uid) {
  const { data } = await admin.from("profiles").select("full_name").eq("id", uid).maybeSingle();
  return data?.full_name || "";
}
async function sentTodayCount(campaignId, L) {
  const since = L.midnight.toISOString();
  const [{ count: a }, { count: b }] = await Promise.all([
    admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).eq("status", "enviado").gte("sent_at", since),
    admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).gte("followup_sent_at", since)
  ]);
  return (a || 0) + (b || 0);
}
const STAGE_PT = { em_conversa: "Em conversa", reuniao_agendada: "Reuni\xE3o agendada", proposta: "Proposta de pre\xE7o", negociacao: "Negocia\xE7\xE3o/Revis\xE3o" };
const OPEN_STAGES = Object.keys(STAGE_PT);
const ddmm = (iso) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: TZ, day: "2-digit", month: "2-digit" });
const NOT_PERSONAL = /(no-?reply|newsletter|news@|marketing@|mailer|notifica|notification|bounce|postmaster|mailer-daemon)/i;
async function followupBlock(r, c) {
  const email = String(r.email || "").toLowerCase().trim(), dom = domainOf(email), org = orgOf(email);
  const since = r.sent_at;
  const ors = [r.client_id ? `client_id.eq.${r.client_id}` : null, org ? `email.ilike.*@${dom}` : null].filter(Boolean).join(",");
  if (ors) {
    const { data: mates } = await admin.from("outreach_recipients").select("email,outcome,replied_at").neq("id", r.id).in("outcome", ["respondeu", "reuniao", "saiu"]).or(ors).limit(5);
    const m = (mates || [])[0];
    if (m) return m.outcome === "reuniao" ? `Reuni\xE3o marcada por outro contacto da mesma entidade (${m.email}${m.replied_at ? ", " + ddmm(m.replied_at) : ""}).` : m.outcome === "saiu" ? `Outro contacto da mesma entidade pediu para sair (${m.email}).` : `Outro contacto da mesma entidade j\xE1 respondeu (${m.email}${m.replied_at ? ", " + ddmm(m.replied_at) : ""}).`;
  }
  if ((c?.kind || "comercial") !== "comercial") return null;
  const bq = admin.from("booking_requests").select("email,name,created_at,status").gt("created_at", new Date(new Date(since).getTime() - 30 * DAY).toISOString()).neq("status", "recusado");
  const { data: books } = org ? await bq.ilike("email", `%@${dom}`).limit(3) : await bq.ilike("email", email).limit(3);
  if (books?.length) return `Reuni\xE3o marcada por ${books[0].name || books[0].email} (${ddmm(books[0].created_at)}).`;
  const dq = admin.from("deals").select("name,stage,client_email").in("stage", OPEN_STAGES);
  const dors = [r.client_id ? `client_id.eq.${r.client_id}` : null, org ? `client_email.ilike.*@${dom}` : `client_email.ilike.${email}`].filter(Boolean).join(",");
  const { data: deals } = await dq.or(dors).limit(3);
  if (deals?.length) return `Oportunidade em curso: \xAB${deals[0].name}\xBB (${STAGE_PT[deals[0].stage] || deals[0].stage}).`;
  const who = org ? `*@${dom}*` : `*${email}*`;
  const { data: mails } = await admin.from("mail_index").select("folder,from_addr,to_addr,subject,summary,received_at").gt("received_at", since).or(`from_addr.ilike.${who},to_addr.ilike.${who},cc_addr.ilike.${who}`).order("received_at", { ascending: false }).limit(40);
  const { data: allc } = await admin.from("outreach_campaigns").select("subject,followup_subject");
  const anyCampaign = (subj) => (allc || []).some((x) => aboutCampaign(subj, x));
  for (const m of mails || []) {
    const subj = String(m.subject || ""), sum = String(m.summary || ""), fromA = String(m.from_addr || "").toLowerCase();
    const sent = /^sent$/i.test(String(m.folder || "")) || fromA.includes("@areandbe.pt");
    if (RECEIPT.test(subj) || RECEIPT_BODY.test(sum.slice(0, 400)) || BOUNCE_FROM.test(fromA) || BOUNCE_SUBJ.test(subj)) continue;
    if (/newsletter|notifica|promo/i.test(String(m.folder || ""))) continue;
    if (sent && anyCampaign(subj)) continue;
    if (!sent && (AUTO_RE.test(subj) || AUTO_SUBJ.test(subj) || AUTO_BODY.test(sum.slice(0, 400)) || NOT_PERSONAL.test(fromA) || /(unsubscribe|cancelar (a )?subscri|anular (a )?subscri)/i.test(sum))) continue;
    const quem = sent ? "enviado pela equipa" : fromA.match(/[a-z0-9._%+-]+@[a-z0-9.-]+/)?.[0] || fromA;
    return aboutCampaign(subj, c) ? `Resposta recebida de ${quem} (\xAB${subj.slice(0, 70)}\xBB, ${ddmm(m.received_at)}).` : `Conversa em curso por email (\xAB${subj.slice(0, 70)}\xBB, ${quem}, ${ddmm(m.received_at)}).`;
  }
  return null;
}
async function tick() {
  const now = /* @__PURE__ */ new Date(), L = lisbon(now), log = [];
  await admin.from("outreach_recipients").update({ status: "erro", error: "Envio interrompido. Confirma nos Enviados do Zoho se saiu antes de voltar a p\xF4r em pendente." }).eq("status", "a_enviar").lt("claimed_at", new Date(now.getTime() - 10 * 6e4).toISOString());
  const { data: camps } = await admin.from("outreach_campaigns").select("*").in("status", ["a_enviar", "concluido"]).order("started_at", { ascending: true });
  const byOwner = /* @__PURE__ */ new Map();
  for (const c of camps || []) {
    if (!byOwner.has(c.owner_id)) byOwner.set(c.owner_id, []);
    byOwner.get(c.owner_id).push(c);
  }
  const { data: watchers } = await admin.from("outreach_campaigns").select("owner_id").in("status", ["a_enviar", "concluido", "pausado", "cancelado"]).gt("last_sent_at", new Date(now.getTime() - 45 * DAY).toISOString());
  for (const o of new Set((watchers || []).map((x) => x.owner_id))) log.push(...await checkReplies(o));
  for (const [owner, list] of byOwner) {
    const last = Math.max(0, ...list.map((c) => c.last_sent_at ? new Date(c.last_sent_at).getTime() : 0));
    const gap = Math.min(...list.map((c) => c.interval_min)) * 6e4 - 2e4;
    if (now.getTime() - last < gap) {
      log.push(`${owner}: a aguardar intervalo`);
      continue;
    }
    let did = false;
    for (const c of list.filter((x) => x.followup_enabled)) {
      if (did || !inWindow(c, L)) continue;
      const { data: cand } = await admin.from("outreach_recipients").select("*").eq("campaign_id", c.id).eq("status", "enviado").is("outcome", null).is("followup_sent_at", null).is("followup_error", null).is("followup_skip", null).lt("sent_at", new Date(now.getTime() - c.followup_days * DAY).toISOString()).order("sent_at").limit(20);
      const dueList = (cand || []).filter((r) => workdaysSince(r.sent_at) >= c.followup_days);
      if (!dueList.length) continue;
      const sentToday = await sentTodayCount(c.id, L);
      if (sentToday >= c.daily_cap) continue;
      let s;
      try {
        s = await sender(owner);
      } catch (_) {
        continue;
      }
      log.push(...await checkReplies(owner, true));
      let fresh2 = null;
      for (const due of dueList) {
        const { data: f } = await admin.from("outreach_recipients").select("*").eq("id", due.id).single();
        if (!f || f.outcome || f.status !== "enviado" || f.followup_sent_at || f.followup_skip) continue;
        const { data: opt } = await admin.from("mail_optouts").select("email").eq("email", String(f.email).toLowerCase()).maybeSingle();
        if (opt) {
          await admin.from("outreach_recipients").update({ outcome: "saiu" }).eq("id", f.id);
          continue;
        }
        const why = await followupBlock(f, c);
        if (why) {
          await admin.from("outreach_recipients").update({ followup_skip: why, followup_skip_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", f.id);
          log.push(`${c.name}: sem follow-up para ${f.email} \u2014 ${why}`);
          continue;
        }
        fresh2 = f;
        break;
      }
      if (!fresh2) continue;
      const fc = { ...c, subject: c.followup_subject || `Re: ${c.subject || ""}`, body: c.followup_body || DEFAULT_FU_BODY };
      const ownerName = await profileName(owner), ownerSig = await signatureFor(owner, s);
      const msg = render(fc, fresh2, ownerName, ownerSig, fresh2.track_token || null);
      msg.html += quoteOriginal(c, fresh2, ownerName, s.t.email, ownerSig);
      try {
        const id = await zohoReply(owner, s, fresh2.zoho_message_id, fresh2.email.trim(), msg.subject, msg.html);
        const at = (/* @__PURE__ */ new Date()).toISOString();
        await admin.from("outreach_recipients").update({ followup_sent_at: at, followup_message_id: id || null, followup_error: null }).eq("id", fresh2.id);
        if (fresh2.track_token) await admin.from("outreach_recipients").update({ tracked: true }).eq("id", fresh2.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: at }).eq("id", c.id);
        log.push(`${c.name}: follow-up para ${fresh2.email}`);
      } catch (e) {
        await admin.from("outreach_recipients").update({ followup_error: String(e.message || e).slice(0, 300) }).eq("id", fresh2.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", c.id);
      }
      did = true;
    }
    if (did) continue;
    for (const c of list.filter((x) => x.status === "a_enviar")) {
      if (!inWindow(c, L)) {
        log.push(`${c.name}: fora do hor\xE1rio`);
        continue;
      }
      const today = await sentTodayCount(c.id, L);
      if ((today || 0) >= c.daily_cap) {
        log.push(`${c.name}: limite di\xE1rio`);
        continue;
      }
      let s;
      try {
        s = await sender(owner);
      } catch (e) {
        const m = String(e.message);
        await admin.from("outreach_campaigns").update({ status: "pausado", last_error: m }).eq("id", c.id);
        await notify(owner, `Envio "${c.name}" em pausa`, m, `#/envio/${c.id}`);
        continue;
      }
      let r = null;
      for (let i = 0; i < 10 && !r; i++) {
        const { data: claimed, error } = await admin.rpc("outreach_claim", { p_campaign: c.id });
        if (error) {
          log.push(`${c.name}: ${error.message}`);
          break;
        }
        const row = Array.isArray(claimed) ? claimed[0] : claimed;
        if (!row) break;
        const email = String(row.email || "").trim().toLowerCase();
        const { data: opt } = await admin.from("mail_optouts").select("email").eq("email", email).maybeSingle();
        if (opt) {
          await admin.from("outreach_recipients").update({ status: "excluido", error: "Pediu para n\xE3o receber emails." }).eq("id", row.id);
          continue;
        }
        if (!validEmail(email)) {
          await admin.from("outreach_recipients").update({ status: "erro", error: "Email inv\xE1lido." }).eq("id", row.id);
          continue;
        }
        r = row;
      }
      if (!r) {
        const { count: busy } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).in("status", ["pendente", "a_enviar"]);
        if (!busy) {
          await admin.from("outreach_campaigns").update({ status: "concluido", finished_at: now.toISOString() }).eq("id", c.id);
          const { count: sent } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", "enviado");
          await notify(owner, `Envio "${c.name}" conclu\xEDdo`, `${sent || 0} email${sent === 1 ? "" : "s"} enviado${sent === 1 ? "" : "s"}.`, `#/envio/${c.id}`);
        }
        continue;
      }
      const msg = render(c, r, await profileName(owner), await signatureFor(owner, s), r.track_token || null);
      try {
        const id = await zohoSend(owner, s, r.email.trim(), msg.subject, msg.html);
        const at = (/* @__PURE__ */ new Date()).toISOString();
        await admin.from("outreach_recipients").update({ status: "enviado", sent_at: at, error: null, zoho_message_id: id || null, ...c.kind === "imprensa" && !r.press_stage ? { press_stage: "enviado" } : {} }).eq("id", r.id);
        if (r.track_token) await admin.from("outreach_recipients").update({ tracked: true }).eq("id", r.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: at, last_error: null }).eq("id", c.id);
        if ((c.kind || "comercial") === "comercial") {
          const deals = admin.from("deals").update({ stage: "contactado", next_step: `Follow-up do email comercial "${c.name}"`, next_step_date: addDays(L.ymd, 4) }).eq("stage", "por_contactar");
          if (r.contact_id) await deals.eq("contact_id", r.contact_id);
          else if (r.client_id) await deals.eq("client_id", r.client_id).is("contact_id", null);
        }
        log.push(`${c.name}: enviado para ${r.email}`);
      } catch (e) {
        const m = String(e.message || e).slice(0, 400);
        const transient = /error sending request|connection (reset|refused|closed)|timed? ?out|os error/i.test(m);
        const retry = e instanceof AuthErr || transient;
        await admin.from("outreach_recipients").update({ status: retry ? "pendente" : "erro", error: retry ? null : m, claimed_at: null }).eq("id", r.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: (/* @__PURE__ */ new Date()).toISOString(), last_error: m }).eq("id", c.id);
        const { data: lastRows } = await admin.from("outreach_recipients").select("status,error").eq("campaign_id", c.id).in("status", ["enviado", "erro"]).or("error.is.null,error.not.like.Email devolvido*").order("updated_at", { ascending: false }).limit(3);
        if (e instanceof AuthErr || !transient && (lastRows || []).length === 3 && lastRows.every((x) => x.status === "erro")) {
          await admin.from("outreach_campaigns").update({ status: "pausado" }).eq("id", c.id);
          await notify(owner, `Envio "${c.name}" em pausa`, m, `#/envio/${c.id}`);
        }
        log.push(`${c.name}: erro ${m}`);
      }
      break;
    }
  }
  return log;
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "M\xE9todo n\xE3o suportado." }, 405);
  let body = {};
  try {
    body = await req.json();
  } catch {
  }
  const secret = req.headers.get("x-outreach-secret");
  if (secret) {
    const { data: k } = await admin.from("outreach_config").select("hook_secret").eq("id", 1).single();
    if (!k?.hook_secret || secret !== k.hook_secret) return json({ error: "no" }, 403);
    if (body.action === "signature") {
      try {
        return json(await zohoSignature(String(body.user_id), await sender(String(body.user_id)), true));
      } catch (e) {
        return json({ error: String(e) }, 500);
      }
    }
    if (body.action === "followup_preview") {
      try {
        const { data: camps } = await admin.from("outreach_campaigns").select("*").eq("followup_enabled", true);
        const out = [];
        if (Array.isArray(body.ids) && body.ids.length) {
          const { data: rs } = await admin.from("outreach_recipients").select("*").in("id", body.ids.slice(0, 50));
          for (const r of rs || []) {
            const c2 = (camps || []).find((x) => x.id === r.campaign_id);
            out.push({ email: r.email, company: r.company, block: await followupBlock({ ...r, outcome: null }, c2) });
          }
          return json({ ok: true, cases: out });
        }
        for (const c2 of camps || []) {
          const { data: cand } = await admin.from("outreach_recipients").select("*").eq("campaign_id", c2.id).eq("status", "enviado").is("outcome", null).is("followup_sent_at", null).is("followup_error", null).is("followup_skip", null).order("sent_at").limit(500);
          for (const r of cand || []) out.push({ campaign: c2.name, email: r.email, company: r.company, sent_at: r.sent_at, due: workdaysSince(r.sent_at) >= c2.followup_days, block: await followupBlock(r, c2) });
        }
        return json({ ok: true, total: out.length, blocked: out.filter((x) => x.block), send: out.filter((x) => !x.block).map((x) => `${x.email} (${x.company || ""})`) });
      } catch (e) {
        return json({ error: String(e) }, 500);
      }
    }
    try {
      return json({ ok: true, log: await tick() });
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  }
  const auth = req.headers.get("authorization") || "";
  const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sess\xE3o inv\xE1lida." }, 401);
  const { data: prof } = await admin.from("profiles").select("full_name,status").eq("id", u.user.id).maybeSingle();
  if (prof?.status !== "ativo") return json({ error: "Sem acesso." }, 403);
  const uid = u.user.id;
  const { data: c } = await admin.from("outreach_campaigns").select("*").eq("id", String(body.campaign_id || "")).maybeSingle();
  if (!c) return json({ error: "Envio n\xE3o encontrado." }, 404);
  try {
    if (body.action === "test") {
      const s = await sender(uid);
      const { data: sample } = await admin.from("outreach_recipients").select("*").eq("campaign_id", c.id).order("position").limit(1).maybeSingle();
      const src = body.followup ? { ...c, subject: c.followup_subject || `Re: ${c.subject || ""}`, body: c.followup_body || DEFAULT_FU_BODY } : c;
      const smp = sample || { first_name: (prof?.full_name || "").split(" ")[0], company: "Entidade de exemplo" };
      const tName = await profileName(c.owner_id), tSig = await signatureFor(uid, s);
      const msg = render(src, smp, tName, tSig);
      if (body.followup) msg.html += quoteOriginal(c, smp, tName, s.t.email, tSig);
      if (!msg.subject) return json({ error: "Falta o assunto do email." }, 400);
      await zohoSend(uid, s, s.t.email, `[Teste] ${msg.subject}`, msg.html);
      return json({ ok: true, to: s.t.email, sample: sample ? sample.first_name || sample.email : null });
    }
    if (body.action === "check") {
      const log = await checkReplies(c.owner_id, true);
      const { data: sy } = await admin.from("outreach_sync").select("last_checked_at,last_error").eq("owner_id", c.owner_id).maybeSingle();
      return json({ ok: true, log, last_checked_at: sy?.last_checked_at || null, error: sy?.last_error || null });
    }
    if (body.action === "signature") {
      const s = await sender(uid);
      return json({ html: await zohoSignature(uid, s) });
    }
    if (body.action === "start") {
      if (c.owner_id !== uid) return json({ error: "S\xF3 quem criou o envio o pode iniciar: os emails saem da caixa dessa pessoa." }, 403);
      if (!String(c.subject || "").trim() || !String(c.body || "").trim()) return json({ error: "Escreve o assunto e a mensagem antes de iniciar." }, 400);
      if (!["rascunho", "pausado"].includes(c.status)) return json({ error: "Este envio n\xE3o pode ser iniciado no estado atual." }, 400);
      await sender(uid);
      const { count } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", "pendente");
      if (!count) return json({ error: "N\xE3o h\xE1 destinat\xE1rios pendentes neste envio." }, 400);
      await admin.from("outreach_campaigns").update({ status: "a_enviar", started_at: c.started_at || (/* @__PURE__ */ new Date()).toISOString(), last_error: null }).eq("id", c.id);
      return json({ ok: true, pending: count, in_window: inWindow(c, lisbon()) });
    }
    return json({ error: "A\xE7\xE3o desconhecida." }, 400);
  } catch (e) {
    return json({ error: String(e.message || e) }, 400);
  }
});
export {
  DEFAULT_FU_BODY,
  OPTOUT_LINE
};
