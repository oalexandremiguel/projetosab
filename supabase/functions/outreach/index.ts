// Are&Be · Plataforma interna — Envios comerciais (emails individuais pelo Zoho Mail)
// Cada email sai da caixa Zoho Mail de quem criou o envio, só com o destinatário no "Para".
//
// POST com cabeçalho x-outreach-secret  { action: "tick" }   → chamado pelo agendamento a cada minuto
// POST com sessão de utilizador          { action: "test" | "start" | "check", campaign_id }
//
// Regras do tick, por remetente: no máximo 1 email por intervalo (por defeito 2 min), só no horário
// definido (hora de Lisboa, dias úteis por defeito) e até ao limite diário do envio.
// Um envio pode ser repartido entre várias pessoas: cada destinatário tem o seu remetente (sender_id) e sai
// da caixa dessa pessoa; o ritmo, o limite diário, os follow-ups e a leitura das respostas contam por remetente.
// Também: verifica respostas, devoluções e reuniões (de 10 em 10 min) e envia o follow-up a quem não respondeu.
// Envios de imprensa (kind = 'imprensa'): o mesmo motor, mas sem CRM — quem responde passa no pipeline de imprensa
// (press_stage) em vez de ganhar uma oportunidade; {ficheiros} no texto lista o comunicado, as fotografias, etc.
// Pedidos de proposta (kind = 'recrutamento'): sem CRM; {link} é o link pessoal para a página de resposta.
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
// "Are&Be" no texto: negrito com marcador amarelo (legível em fundo claro e em tema escuro); só no texto, nunca dentro de links/atributos
const AREBE_HL = '<b style="background-color:#FCCB00;color:#000000;font-weight:bold;padding:0 2px">Are&amp;Be</b>';
const hlAreBe = (h: string) => h.replace(/(^|>)([^<]*)/g, (_m: string, a: string, t: string) => a + t.replace(/Are&amp;Be/g, AREBE_HL));
function htmlOfMd(s: string) {
  return String(s || "").replace(/\r\n?/g, NL).split(NL).map((l) => {
    let out = "", last = 0;
    for (const m of l.matchAll(MDLINK)) { out += linkifyEsc(esc(l.slice(last, m.index))) + `<a href="${esc(m[2])}" style="${MAIL_A}">${esc(m[1])}</a>`; last = (m.index || 0) + m[0].length; }
    return (out + linkifyEsc(esc(l.slice(last)))).replace(/\*\*([^*]+?)\*\*/g, '<strong style="font-weight:bold">$1</strong>');
  }).map(hlAreBe).map((l) => `<span style="color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:10pt">${l || "&nbsp;"}</span>`).join("<br>");
}
const fill = (s: string, v: Record<string, string>) => String(s || "")
  .replace(/[{]([a-z_]+)[}]/g, (m, k) => (v[k] != null ? v[k] : m))
  .replace(/Olá ,/g, "Olá,").replace(/Caro\(a\) ,/g, "Caro(a),").replace(/ ,/g, ",");
export const DEFAULT_FU_BODY = "Olá {nome}, tudo bem por aí?\n\nVolto ao email que vos enviei há uns dias, para saber se tiveram oportunidade de ver.\n\nSe fizer sentido, podemos falar **30 minutos esta semana**. [Podem escolher aqui o horário](https://projetosab.areandbe.pt/reuniao?origem=follow-up)\n\n{assinatura}";
export const OPTOUT_LINE = "Se preferirem não voltar a receber emails nossos, basta responder a este email com «Remover».";
const SIG = "\u0000ASSINATURA\u0000";
// medição de aberturas e cliques: imagem invisível + links que passam por projetosab.areandbe.pt/t
const TRACK = "https://projetosab.areandbe.pt/t";
const decAmp = (s: string) => s.replace(/&amp;/g, "&");
// link de destino em base64url, no caminho (sem "?", para o Netlify não lhe acrescentar nada)
const b64u = (s: string) => { let b = ""; for (const x of new TextEncoder().encode(s)) b += String.fromCharCode(x); return btoa(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
// sig: HTML da assinatura do Zoho Mail de quem envia; sem ela, usa nome + Are&Be
// track: código do destinatário (só nos envios a sério; o teste não é medido)
// ficheiros para a imprensa (links públicos), um por linha
const filesMd = (c: any) => (Array.isArray(c?.press_files) ? c.press_files : []).filter((f: any) => f && f.url).map((f: any) => `- [${String(f.label || f.name || "Ficheiro").replace(/[\[\]]/g, "")}](${f.url})`).join(NL);
function render(c: any, r: any, senderName: string, sig?: string | null, track?: string | null) {
  const vars = { nome: firstOf(r), empresa: r?.company || "", ficheiros: filesMd(c), link: r?.link_url || "", assinatura: sig ? SIG : `${senderName || ""}${NL}Are&Be` };
  let body = fill(c.body || "", vars);
  // sem nome (endereço geral ou de gabinete): fala-se para a equipa, no plural
  if (!vars.nome) body = body.replace(/Olá, como está\?/g, "Olá, como estão?");
  let html = htmlOfMd(body);
  // só os links do texto (a assinatura entra depois e fica como está)
  if (track) html = html.replace(/href="(https?:\/\/[^"]+)"/g, (_m, u) => `href="${TRACK}/c/${track}/${b64u(decAmp(u))}"`);
  if (sig) html = html.replace(new RegExp(`<span[^>]*>${SIG}</span>`, "g"), `</div><div class="arebe-sig">${sig}</div><div class="arebe-mail" style="${MAIL_TXT}">`).split(SIG).join(sig);
  // frase para sair: depois da assinatura, pequena e a cinza (legível, sem parecer escondida)
  const optout = c.include_optout ? `<div style="margin-top:18px;font-family:Arial,Helvetica,sans-serif;font-size:8pt;line-height:1.4;color:#8c8c8c">${esc(OPTOUT_LINE)}</div>` : "";
  const pixel = track ? `<img src="${TRACK}/o/${track}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0">` : "";
  return { subject: fill(c.subject || "", vars).trim(), html: `${MAIL_DARK}<div class="arebe-mail" style="${MAIL_TXT}">${html}</div>${optout}${pixel}` };
}

// follow-up: junta por baixo o email original citado, como numa resposta normal (a API do Zoho não o faz sozinha)
function quoteOriginal(c: any, r: any, senderName: string, senderEmail: string, sig?: string | null) {
  const orig = render(c, r, senderName, sig, null);
  const when = r?.sent_at ? new Date(r.sent_at) : new Date();
  const dia = when.toLocaleDateString("pt-PT", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const hora = when.toLocaleTimeString("pt-PT", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const who = esc(`${senderName || ""}${senderEmail ? ` <${senderEmail}>` : ""}`.trim());
  return `<div style="margin-top:24px;font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#555555">No dia ${esc(dia)}, às ${esc(hora)}, ${who} escreveu:</div>`
    + `<blockquote style="margin:8px 0 0 0;padding:0 0 0 12px;border-left:2px solid #cccccc">`
    + `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#555555"><b>Assunto:</b> ${esc(orig.subject)}</div>${orig.html}</blockquote>`;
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
// feriados nacionais (não há envios nem follow-ups: passam para o dia útil seguinte)
function ptHolidays(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = Date.UTC(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return new Set([`${y}-01-01`, iso(easter - 2 * DAY), iso(easter), `${y}-04-25`, `${y}-05-01`, iso(easter + 60 * DAY), `${y}-06-10`, `${y}-08-15`, `${y}-10-05`, `${y}-11-01`, `${y}-12-01`, `${y}-12-08`, `${y}-12-25`]);
}
const isHoliday = (ymd: string) => ptHolidays(+ymd.slice(0, 4)).has(ymd);
const inWindow = (c: any, L: ReturnType<typeof lisbon>) => (!c.weekdays_only || (!L.weekend && !isHoliday(L.ymd))) && L.hour >= c.start_hour && L.hour < c.end_hour;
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
/* ---------- leitura da caixa: respostas, devoluções e reuniões ---------- */
const ACC = "https://accounts.zoho.eu";
const DAY = 864e5;
const AUTO_RE = /(fora do escrit[oó]rio|aus[eê]ncia|ausente|out of (the )?office|automatic reply|resposta autom[aá]tica|auto.?reply|autoresponder|f[eé]rias|vacation|risposta automatica|respuesta autom[aá]tica|r[eé]ponse automatique|automatische antwort|abwesenheit|fuera de la oficina)/i;
// respostas automáticas pelo conteúdo (ex.: "O seu e-mail foi rececionado… vai ser objeto do devido tratamento")
const AUTO_BODY = /(mensagem (gerada )?autom[aá]tica|resposta autom[aá]tica|email autom[aá]tico|n[aã]o responda a (este|esta)|do not reply|this is an automated|foi rece[cp]ionad[oa]|objeto do devido tratamento|automatically generated|estarei ausente|encontro-me ausente|i am (currently )?out of|(maternity|paternity|parental) leave|licen[cç]a (de )?(maternidade|parentalidade|paternidade)|won(&#39;|'|’)?t be checking|n[aã]o estarei a (consultar|ver)|currently away|limited access to (my )?e-?mail|registad[oa] (sob|com) (o |a )?(n\.?\s?º|n[uú]mero|refer[eê]ncia)|sistema de gest[aã]o documental|confirmamos a rece[cç][aã]o do seu e-?mail|acus(amos|a|o) (a )?rece[cç][aã]o|recebemos (o seu|a sua|o vosso|a vossa) (e-?mail|mensagem|pedido|contacto|comunica[cç][aã]o)|tentaremos ser breves|(encontra-se|est[aá]) (atualmente )?em an[aá]lise pel[oa]|unidade org[aâ]nica|foi (registad|encaminhad)[oa] (para|com|sob)|(n[uú]mero|n\.?\s?º) (de )?(ticket|pedido|processo|registo))/i;
// avisos de ticket/pedido no assunto (ex.: "[Ticket #Z5ZKLMOG] …"): são automáticos
const AUTO_SUBJ = /\[(ticket|case|caso|pedido|req(uest)?|incidente)[^\]]*\]|\bticket\s*#|\b(case|caso|pedido)\s*#\s*\w+/i;
// recibos de leitura ("Lida:", "Not read:", "foi eliminada sem ser lida"): não são respostas
const RECEIPT = /^\s*(not read|read|lida|lido|n[aã]o lida|n[aã]o lido|le[ií]do|lu|gelesen)\s*:/i;
const RECEIPT_BODY = /(eliminada sem ser lida|foi lida em|was deleted without being read|was read on)/i;
// a resposta tem de ser ao email do envio (mesmo assunto, com "RE:"), e não a outra conversa com a mesma pessoa
const subjWords = (s: string) => new Set(String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[{][a-z_]+[}]/g, " ")
  .replace(/^\s*((re|res|fw|fwd|enc|reenc|aw|wg|tr)\s*:\s*)+/i, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2));
function aboutCampaign(subj: string, c: any) {
  const R = subjWords(subj);
  if (!R.size) return true; // assunto vazio: conta (há quem responda sem assunto)
  return [c?.subject, c?.followup_subject].filter(Boolean).some((cs: string) => {
    const C = subjWords(cs); if (!C.size) return false;
    let n = 0; C.forEach((w) => { if (R.has(w)) n++; });
    return n / C.size >= 0.6;
  });
}
const BOUNCE_FROM = /(mailer-daemon|postmaster|mail delivery)/i;
const BOUNCE_SUBJ = /(undeliver|n[aã]o (foi )?entregue|delivery (status|failure)|failure notice|returned mail|falha na entrega|mail delivery failed)/i;
// resposta automática a dizer que o endereço já não está ativo ("já não trabalho aqui", "este email deixou de estar ativo")
const INACTIVE_RE = /(j[aá] n[aã]o (fa[cç]o parte|faz parte|trabalho|trabalha|me encontro|se encontra (a trabalhar|ao servi|na empresa|em fun[cç][oõ]es|ativ|activ)|estou (na|no) (empresa|equipa|ag[eê]ncia)|est[aá] (na|no|em) |pertence|colaboro|colabora|exer[cç]o|exerce)|deixou de (colaborar|trabalhar|fazer parte|estar ativ|estar activ|exercer|pertencer|ser utilizad|ser usad)|deixei de (colaborar|trabalhar|fazer parte)|no longer (with|work|part|monitor|active|in use|employed|at )|left the company|ya no (trabajo|trabaja|formo|forma|estoy|est[aá])|(endere[cç]o|conta|caixa|e-?mail)[^.]{0,40}(desativad|desactivad|inativ|inactiv|n[aã]o (est[aá]|se encontra) (ativ|activ|em uso)|n[aã]o (é|e) monitoriz|ser[aá] desativad|encerrad)|no longer monitored|(mailbox|address) is (no longer|not) (monitored|active|in use))/i;
// devolução definitiva (o endereço não existe / domínio não existe / grupo que só aceita emails internos)
const BOUNCE_DEAD = /(5\.1\.1|5\.1\.10|5\.4\.1|5\.4\.4|nxdomain|does ?n[o']t exist|n[aã]o existe|unknown (user|recipient)|user unknown|no such (user|mailbox)|mailbox (unavailable|not found)|address (not found|rejected)|recipient (address )?rejected|account (is )?(disabled|inactive)|only accepts messages from people in its organization|email account that you tried to reach does not exist)/i;
// o endereço está na lista dos inativos? devolve o motivo (ou null)
async function inactiveReason(email: string): Promise<string | null> {
  const e = String(email || "").trim().toLowerCase(); if (!e) return null;
  const { data, error } = await admin.from("mail_inactive").select("reason,detail").eq("email", e).maybeSingle();
  if (error || !data) return null;
  return data.reason === "devolvido" ? `Endereço devolvido noutro email${data.detail ? " (" + String(data.detail).slice(0, 90) + ")" : ""}.` : `Endereço inativo${data.detail ? ": " + String(data.detail).slice(0, 110) : ""}.`;
}
async function markInactive(email: string, reason: "devolvido" | "inativo", detail: string, source: string) {
  const e = String(email || "").trim().toLowerCase(); if (!e || e.endsWith("@areandbe.pt")) return;
  await admin.from("mail_inactive").upsert({ email: e, reason, detail: detail.slice(0, 300), source }, { onConflict: "email", ignoreDuplicates: true });
}
// primeiro nome a partir de "Apelido, Nome", "Nome Apelido | Empresa", "NOME" (a base de dados também corrige ao gravar)
// - endereços de gabinete (gap@, gab.presidencia@, gabinete@…): nunca levam nome, a saudação é "Olá, como estão?"
// - sem primeiro nome registado: fica sem nome (não se tira do nome completo, que muitas vezes é "Geral" ou o nome da entidade)
const GAB_RE = /^(gap|gab(?!r)|gabinete)/i;
const firstOf = (r: any) => {
  if (GAB_RE.test(String(r?.email || "").trim().split("@")[0])) return "";
  let f = String(r?.first_name || "").trim();
  if (!f) return "";
  const n = String(r?.name || "").trim();
  if (/[,|;_]/.test(f) || (/^[^ ,]+,\s/.test(n) && f === n.split(",")[0].trim())) {
    let s = n.split(/\s[|·–-]\s|_|\(|\s-\s?/)[0].trim();
    if (s.includes(",")) { const [a, b] = s.split(","); s = `${(b || "").trim()} ${a.trim()}`.trim(); }
    f = s.split(/\s+/).filter(Boolean)[0] || (f.replace(/[,|;_].*$/, "").trim());
  }
  if (f.length > 1 && f === f.toUpperCase()) f = f[0] + f.slice(1).toLowerCase();
  return f;
};
const OPTOUT_RE = /\bremov(er|a|am)\b|unsubscribe|n[aã]o (quero|pretendo|desejo) (voltar a )?receber/i;
// recusas ("não temos interesse", "a festa de Natal já está organizada"): ficam registadas como resposta,
// mas NÃO abrem oportunidade no CRM (senão contam como recusadas sem nunca terem sido oportunidades)
const fresh = (s: string) => String(s || "").split(/\s(?:De|From|Enviado|Sent|Data|Date)\s*:|-{3,}\s*(?:Original|Mensagem)|\sEm .{5,80} escreveu|\sOn .{5,80} wrote/i)[0];
const REFUSAL = /(n[aã]o (temos|teremos|tenho|terei|estamos|estaremos|estou) (qualquer |nenhum |grande |muito )?interes+e|sem interes+e|n[aã]o (estamos|estou|ficamos) interessad|not interested|no interest|n[aã]o (nos |me )?(faz|far[aá]|fazia) (muito )?sentido|n[aã]o se (enquadra|adequa|adequam|enquadram|aplica)|n[aã]o (fazemos|organizamos|realizamos|temos) (festas?|jantar|eventos?)|n[aã]o (estamos|estaremos) a (assumir|aceitar|receber|programar)|n[aã]o (podemos|poderemos|conseguimos) (atender|aceitar|avan[cç]ar)|j[aá] (temos|tem|t[eê]m|est[aá]|est[aã]o|foi|foram|fech[aá]mos|fechamos|definimos|organiz[aá]mos) [^.]{0,40}(organizad|fechad|definid|planead|tratad|conclu[ií]d|programa[cç][aã]o)|(temos|tem|t[eê]m|est[aá]|est[aã]o) j[aá] [^.]{0,20}(organizad|fechad|definid|planead|tratad)|planos fechados|programa[cç][aã]o [^.]{0,30}(fechad|conclu[ií]d|definid|complet))/i;
// sinais de interesse: se aparecem, não é recusa (fica como oportunidade, como antes)
const INTEREST = /(gostar[ií]amos|(?<!n[aã]o )(tenho|temos) (todo o |muito )?interesse|podemos (marcar|agendar|falar|reunir)|marcar (uma )?reuni|enviem?(-nos| nos)? (uma |a )?(proposta|or[cç]amento)|or[cç]amento para|quanto (custa|fica)|valores?\b|pre[cç]os?\b|disponibilidade|kick-?off)/i;
const NATAL_DONE = /(natal|festa|jantar|evento)[^.]{0,80}(j[aá] |est[aá] |est[aã]o |foi )[^.]{0,20}(organizad|fechad|definid|planead|confirmad|tratad)|planos fechados|j[aá] (temos|t[eê]m) (o |a )?(evento|festa|jantar)[^.]{0,30}(organizad|fechad|definid)|(temos|tem|t[eê]m) j[aá] (organizad|fechad|definid|planead)[^.]{0,30}(evento|festa|jantar|natal)/i;
const isRefusal = (sum: string) => { const t = fresh(sum); return REFUSAL.test(t) && !INTEREST.test(t); };
// mesma pessoa noutro endereço: mesmo nome antes do @ (com pelo menos um ponto, ex. nome.apelido)
// e domínio da mesma empresa (um começa pelo nome do outro: adecco.com / adeccogroup.com)
function sameperson(from: string, list: any[]) {
  const [lp, dom] = from.split("@"); if (!lp || !dom || !lp.includes(".")) return null;
  const d1 = dom.split(".")[0];
  const hits = list.filter((r: any) => {
    const [l2, dm2] = String(r.email).toLowerCase().trim().split("@"); if (l2 !== lp || !dm2) return false;
    const d2 = dm2.split(".")[0];
    return d1.length >= 4 && d2.length >= 4 && (d1.startsWith(d2) || d2.startsWith(d1));
  });
  return hits.length === 1 ? hits[0] : null;
}
const emailsIn = (s: string) => (String(s || "").toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []);
// pedido para sair com um assunto próprio ("Remover", "Unsubscribe"), mesmo sem ser o assunto do envio
const OPTOUT_SUBJ = /^\s*((re|res|aw)\s*:\s*)*(remover|remove|remova|unsubscribe|sair da lista|cancelar subscri[cç][aã]o)\b/i;
// domínios de email pessoais/gerais: não identificam uma entidade
const GENERIC_DOMAINS = new Set(["gmail.com", "googlemail.com", "hotmail.com", "hotmail.pt", "outlook.com", "outlook.pt", "live.com", "live.com.pt", "msn.com", "sapo.pt", "yahoo.com", "yahoo.com.br", "icloud.com", "me.com", "netcabo.pt", "clix.pt", "iol.pt", "mail.telepac.pt", "gmx.com", "gmx.net", "protonmail.com", "proton.me", "aol.com", "zoho.com", "zohomail.eu"]);
// endereços genéricos (não dizem quem é a pessoa)
const GENERIC_LOCAL = new Set(["info", "geral", "general", "mail", "email", "contact", "contacto", "contato", "contactos", "office", "secretaria", "admin", "comercial", "reservas", "cultura"]);
// "chave" da entidade a partir do domínio: cm-ourique.pt e cmourique.pt → "cmourique"; ozadihotels.com → "ozadihotels"
function orgOf(email: string) {
  const d = String(email || "").toLowerCase().trim().split("@")[1] || "";
  if (!d || GENERIC_DOMAINS.has(d)) return null;
  const parts = d.split(".");
  if (parts.length > 1) parts.pop();
  if (parts.length > 1 && ["com", "co", "org", "gov", "net", "edu", "pt"].includes(parts[parts.length - 1])) parts.pop();
  const k = parts.slice(-1)[0].replace(/[^a-z0-9]/g, "");
  return k.length >= 3 ? k : null;
}
const domainOf = (email: string) => String(email || "").toLowerCase().trim().split("@")[1] || "";
const norm = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// quem respondeu não é o destinatário: descobre a que destinatário(s) do envio a resposta pertence
// (só quando o assunto é o do envio). Devolve [destinatários, de onde veio]
function matchOther(from: string, subj: string, watch: any[], cById: Map<any, any>) {
  const [lp, dom] = from.split("@"); if (!lp || !dom) return [] as any[];
  const open = watch.filter((r: any) => !r.outcome && aboutCampaign(subj, cById.get(r.campaign_id)));
  if (!open.length) return [];
  // 1) a mesma pessoa noutro domínio (ex.: paulo.domingos@eurotel-portugal.com → paulo.domingos@ozadihotels.com)
  if (lp.includes(".") && lp.length >= 6) {
    const same = open.filter((r: any) => String(r.email).toLowerCase().split("@")[0] === lp);
    if (same.length === 1) return same;
  }
  // 2) um colega da mesma entidade (mesmo domínio, ou cm-ourique.pt ≈ cmourique.pt): conta para os destinatários dessa entidade
  const org = orgOf(from);
  if (org) return open.filter((r: any) => orgOf(r.email) === org);
  // 3) resposta de um Gmail/Hotmail da entidade (ex.: auditorio.ccop@gmail.com → info@auditorio-ccop.pt; bilheteira.fmlt@gmail.com → fmlt@…)
  const L = norm(lp);
  const hits = open.filter((r: any) => {
    const [l2] = String(r.email).toLowerCase().split("@"); const o2 = orgOf(r.email);
    return (o2 && o2.length >= 5 && (L === o2 || L.includes(o2))) || (!GENERIC_LOCAL.has(l2) && norm(l2).length >= 4 && L.includes(norm(l2)));
  });
  return hits.length === 1 ? hits : [];
}
async function readerFor(owner: string) {
  const [{ data: t }, { data: p }, { data: rows }] = await Promise.all([
    admin.from("zoho_mail_tokens").select("email").eq("user_id", owner).maybeSingle(),
    admin.from("profiles").select("email").eq("id", owner).maybeSingle(),
    admin.from("integration_tokens").select("*").like("provider", "zoho_mail%"),
  ]);
  const want = [t?.email, p?.email].filter(Boolean).map((x: string) => x.toLowerCase());
  for (const r of rows || []) {
    const accs = Array.isArray(r.account) ? r.account : r.account ? [r.account] : [];
    const a = accs.find((x: any) => want.includes(String(x.primaryEmailAddress || x.mailboxAddress || "").toLowerCase()));
    if (a) return { row: r, accountId: String(a.accountId) };
  }
  return null;
}
async function readerToken(r: any) {
  if (r.access_token && r.access_exp && new Date(r.access_exp).getTime() > Date.now() + 60000) return r.access_token as string;
  const u = `${ACC}/oauth/v2/token?refresh_token=${encodeURIComponent(r.refresh_token)}&client_id=${encodeURIComponent(r.client_id)}&client_secret=${encodeURIComponent(r.client_secret)}&grant_type=refresh_token`;
  const j = await (await fetch(u, { method: "POST" })).json().catch(() => ({}));
  if (!j.access_token) throw new Error("A leitura da caixa Zoho não está autorizada.");
  await admin.from("integration_tokens").update({ access_token: j.access_token, access_exp: new Date(Date.now() + 50 * 60000).toISOString() }).eq("provider", r.provider);
  return j.access_token as string;
}
async function zget(tok: string, path: string) { const r = await fetch("https://mail.zoho.eu/api" + path, { headers: { Authorization: "Zoho-oauthtoken " + tok } }); return await r.json().catch(() => ({})); }
const todayYmd = () => lisbon().ymd;
async function ensureDeal(rec: any, c: any, owner: string, snippet: string) {
  if (rec.deal_id) return rec.deal_id;
  const first = rec.first_name || (rec.name || "").split(" ")[0] || rec.email;
  const step = { next_step: `Responder a ${first}: respondeu ao envio "${c.name}"`, next_step_date: todayYmd() };
  const org = orgOf(rec.email);
  if (org) {
    const { data: sib } = await admin.from("outreach_recipients").select("email,deal_id").eq("campaign_id", rec.campaign_id).not("deal_id", "is", null);
    const hit = (sib || []).find((x: any) => orgOf(x.email) === org);
    if (hit) return hit.deal_id;
  }
  if (rec.client_id) {
    const { data: open } = await admin.from("deals").select("id,stage").eq("client_id", rec.client_id)
      .in("stage", ["por_contactar", "contactado", "follow_up", "em_conversa", "reuniao_agendada", "proposta", "negociacao"]).order("created_at", { ascending: false }).limit(1);
    if (open && open[0]) {
      const d = open[0];
      if (["por_contactar", "contactado", "follow_up"].includes(d.stage)) await admin.from("deals").update({ stage: "em_conversa", ...step }).eq("id", d.id);
      return d.id;
    }
  }
  const { data: d } = await admin.from("deals").insert({
    name: `${c.deal_name || c.name}${rec.company ? " · " + rec.company : ""}`.slice(0, 200), client_id: rec.client_id, client_name: rec.company || "",
    contact_id: rec.contact_id, client_contact: rec.name, client_email: rec.email, stage: "em_conversa", owner_id: owner, created_by: owner,
    source: "Prospeção ativa (email)", icp: rec.icp, ...step,
    notes: `Respondeu ao envio comercial "${c.name}" (${new Date().toLocaleDateString("pt-PT", { timeZone: TZ })}).${snippet ? "\n\n" + snippet : ""}`.slice(0, 4000),
  }).select("id").single();
  return d?.id || null;
}
// verifica a caixa de uma pessoa (no máximo de 10 em 10 minutos, salvo quando é obrigatório, antes de um follow-up)
async function checkReplies(owner: string, force = false) {
  const { data: sy } = await admin.from("outreach_sync").select("*").eq("owner_id", owner).maybeSingle();
  if (!force && sy?.last_checked_at && Date.now() - new Date(sy.last_checked_at).getTime() < 10 * 60000) return [];
  if (force && sy?.last_checked_at && Date.now() - new Date(sy.last_checked_at).getTime() < 90000) return [];
  const log: string[] = [];
  // os emails que esta pessoa enviou (em qualquer envio, mesmo repartido com outra pessoa)
  const since = new Date(Date.now() - 45 * DAY).toISOString();
  const { data: watch } = await admin.from("outreach_recipients").select("*").eq("sender_id", owner)
    .eq("status", "enviado").gt("sent_at", since).or("outcome.is.null,outcome.eq.respondeu");
  const campIds = [...new Set((watch || []).map((r: any) => r.campaign_id))];
  const { data: camps } = campIds.length ? await admin.from("outreach_campaigns").select("*").in("id", campIds) : { data: [] as any[] };
  const cById = new Map((camps || []).map((c: any) => [c.id, c]));
  const now = new Date().toISOString();
  if (!watch?.length) { await admin.from("outreach_sync").upsert({ owner_id: owner, last_checked_at: now, last_error: null }); return log; }
  const byEmail = new Map<string, any>(); watch.forEach((r: any) => byEmail.set(String(r.email).toLowerCase(), r));
  // uma mensagem recebida: devolução, resposta automática, pedido para sair ou resposta ao envio
  async function handleMessage(m: any, t: number) {
    const from = String(m.fromAddress || "").toLowerCase().trim(), subj = String(m.subject || ""), sum = String(m.summary || "");
    if (BOUNCE_FROM.test(from) || BOUNCE_SUBJ.test(subj)) {
      const full = /(cheia|mailbox (is )?full|quota)/i.test(sum) ? "Email devolvido: a caixa de correio do destinatário está cheia." : "Email devolvido: o endereço não existe ou recusou a mensagem.";
      const dead = !/(cheia|mailbox (is )?full|quota)/i.test(sum) && (BOUNCE_DEAD.test(sum) || /permanent/i.test(sum));
      for (const e of emailsIn(sum + " " + subj)) {
        const r = byEmail.get(e);
        // devolução definitiva de um endereço dos envios: fica na lista dos inativos (não se volta a enviar, em nenhum envio)
        if (dead && (r || (watch || []).some((x: any) => String(x.email).toLowerCase().trim() === e))) await markInactive(e, "devolvido", sum.slice(0, 200), "caixa");
        if (r && !r.outcome && t > new Date(r.sent_at).getTime()) {
          await admin.from("outreach_recipients").update({ status: "erro", error: full }).eq("id", r.id);
          byEmail.delete(e); r.status = "erro"; r.outcome = r.outcome || null; log.push(`devolvido: ${e}`);
        }
      }
      return;
    }
    if (RECEIPT.test(subj) || RECEIPT_BODY.test(sum.slice(0, 400))) return;
    if (from.endsWith("@areandbe.pt")) return; // emails da própria equipa (cópias, testes)
    // a própria pessoa (o mesmo endereço, ou nome.apelido noutro domínio da mesma empresa)
    const own = byEmail.get(from) || sameperson(from, watch || []);
    if (own && !own.outcome && own.status === "enviado" && t > new Date(own.sent_at).getTime()) {
      // "Remover" num email com assunto próprio também conta como pedido para sair
      if (OPTOUT_SUBJ.test(subj)) {
        const c: any = cById.get(own.campaign_id);
        for (const e of new Set([from, String(own.email).toLowerCase().trim()]))
          await admin.from("mail_optouts").upsert({ email: e, reason: `Respondeu a pedir para sair · envio "${c?.name || ""}"` }, { onConflict: "email", ignoreDuplicates: true });
        await admin.from("outreach_recipients").update({ outcome: "saiu", replied_at: new Date(t).toISOString(), reply_subject: subj.slice(0, 300), reply_snippet: sum.slice(0, 400) }).eq("id", own.id);
        own.outcome = "saiu"; log.push(`saiu: ${from}`); return;
      }
      // respostas automáticas (ausente, férias, "o seu email foi rececionado"): contam à parte e não param o follow-up
      // "já não trabalho aqui" / "este email deixou de estar ativo": endereço inativo, sem follow-up nem envios futuros
      if (INACTIVE_RE.test(sum.slice(0, 600)) || INACTIVE_RE.test(subj)) {
        await markInactive(String(own.email), "inativo", sum.slice(0, 200), "caixa");
        await admin.from("outreach_recipients").update({ auto_reply_at: own.auto_reply_at || new Date(t).toISOString(), auto_reply_subject: own.auto_reply_subject || subj.slice(0, 300),
          ...(own.followup_sent_at ? {} : { followup_skip: `Endereço inativo (resposta automática de ${ddmm(new Date(t).toISOString())}): ${sum.slice(0, 120)}`, followup_skip_at: new Date().toISOString() }) }).eq("id", own.id);
        own.followup_skip = own.followup_skip || "inativo"; log.push(`inativo: ${from}`);
        return;
      }
      if (AUTO_RE.test(subj) || AUTO_SUBJ.test(subj) || AUTO_BODY.test(sum.slice(0, 400))) {
        if (!own.auto_reply_at) { await admin.from("outreach_recipients").update({ auto_reply_at: new Date(t).toISOString(), auto_reply_subject: subj.slice(0, 300) }).eq("id", own.id); own.auto_reply_at = new Date(t).toISOString(); log.push(`automática: ${from}`); }
        return;
      }
      // outra conversa com a mesma pessoa (assunto diferente do envio): não é resposta ao envio
      if (aboutCampaign(subj, cById.get(own.campaign_id))) await replied(own, from, subj, sum, t, true);
      return;
    }
    // quem escreve é destinatário do envio e já foi tratado (já respondeu): a mesma mensagem não conta outra vez para os colegas
    if (own) return;
    // outra pessoa respondeu ao envio (um colega, outro endereço da entidade, um Gmail da entidade)
    if (AUTO_RE.test(subj) || AUTO_SUBJ.test(subj) || AUTO_BODY.test(sum.slice(0, 400))) return;
    const hits = matchOther(from, subj, watch || [], cById).filter((r: any) => r.status === "enviado" && t > new Date(r.sent_at).getTime());
    let dealId: string | null = null;
    for (const r of hits) dealId = await replied(r, from, subj, sum, t, false, dealId);
  }
  // regista uma resposta ao envio (e cria a oportunidade no CRM, nos envios comerciais)
  async function replied(r: any, from: string, subj: string, sum: string, t: number, own: boolean, dealHint: string | null = null) {
    const c: any = cById.get(r.campaign_id);
    const snippet = `${own ? "" : `[Respondeu de ${from}] `}${sum}`.slice(0, 400);
    const base = { replied_at: new Date(t).toISOString(), reply_subject: subj.slice(0, 300), reply_snippet: snippet };
    if (OPTOUT_RE.test(subj + " " + sum.slice(0, 300))) {
      if (own) for (const e of new Set([from, String(r.email).toLowerCase().trim()]))
        await admin.from("mail_optouts").upsert({ email: e, reason: `Respondeu a pedir para sair · envio "${c?.name || ""}"` }, { onConflict: "email", ignoreDuplicates: true });
      else await admin.from("mail_optouts").upsert({ email: String(r.email).toLowerCase().trim(), reason: `${from} pediu para sair · envio "${c?.name || ""}"` }, { onConflict: "email", ignoreDuplicates: true });
      await admin.from("outreach_recipients").update({ outcome: "saiu", ...base }).eq("id", r.id);
      r.outcome = "saiu"; log.push(`saiu: ${r.email}${own ? "" : " (por " + from + ")"}`); return dealHint;
    }
    if (c?.kind === "recrutamento") {
      // recrutamento: sem CRM; a resposta "a sério" é dada na página do link, mas um email também conta
      await admin.from("outreach_recipients").update({ outcome: "respondeu", ...base }).eq("id", r.id);
      r.outcome = "respondeu"; log.push(`recrutamento respondeu: ${from}`);
      await notify(owner, `${r.name || r.email} respondeu por email`, `Ao pedido "${c?.name || ""}". Vê a resposta e regista-a no pedido.`, `#/envio/${r.campaign_id}`);
      return dealHint;
    }
    if (c?.kind === "imprensa") {
      // imprensa: sem CRM; passa a "Respondeu" no pipeline (se ainda não estava mais à frente)
      const stage = ["interessado", "publicado"].includes(r.press_stage) ? r.press_stage : "respondeu";
      await admin.from("outreach_recipients").update({ outcome: "respondeu", press_stage: stage, ...base }).eq("id", r.id);
      r.outcome = "respondeu"; log.push(`imprensa respondeu: ${from}`);
      await notify(owner, `${r.name || r.email}${r.company ? " (" + r.company + ")" : ""} respondeu`, `Ao comunicado "${c?.name || ""}". Responde hoje e atualiza o pipeline.`, `#/envio/${r.campaign_id}`);
      return dealHint;
    }
    // recusa: regista a resposta, não abre oportunidade (e, se o Natal já está fechado, deixa tarefa para o próximo ano)
    if (dealHint === "recusa" || (!dealHint && isRefusal(sum))) {
      await admin.from("outreach_recipients").update({ outcome: "respondeu", reply_kind: "recusa", ...base }).eq("id", r.id);
      r.outcome = "respondeu"; log.push(`recusou: ${r.email}${own ? "" : " (por " + from + ")"}`);
      if (dealHint !== "recusa") {
        const who = `${own ? (r.name || r.email) : from}${r.company ? " (" + r.company + ")" : ""}`;
        let extra = "";
        if (/vistoria corporate|natal/i.test(`${c?.name || ""} ${c?.deal_name || ""}`) && NATAL_DONE.test(fresh(sum))) {
          const L = lisbon(), y = Number(L.ymd.slice(0, 4)), m = Number(L.ymd.slice(5, 7)), ny = m >= 3 ? y + 1 : y;
          const title = `Vistoria Corporate · nova proposta para o Natal ${ny} · ${r.company || from}`.slice(0, 200);
          const { data: ex } = await admin.from("tasks").select("id").eq("title", title).limit(1);
          if (!ex?.length) await admin.from("tasks").insert({ title, status: "por_fazer", priority: "normal", due_date: `${ny}-08-31`, assignee_id: owner, created_by: owner,
            description: `Responderam ao envio "${c?.name || ""}" que a festa de Natal deste ano já estava organizada (${from}). Enviar nova proposta em agosto/setembro.\n\n${fresh(sum).slice(0, 400)}` });
          extra = ` Deixei uma tarefa para enviar nova proposta em agosto de ${ny}.`;
        }
        await notify(owner, `${who} não tem interesse`, `Respondeu ao envio "${c?.name || ""}". Não abri oportunidade no CRM.${extra} Se não for recusa, abre a oportunidade no envio.`, `#/envio/${r.campaign_id}`);
      }
      return "recusa";
    }
    // vários destinatários da mesma entidade: uma só oportunidade
    const dealId = dealHint || await ensureDeal(r, c, owner, snippet).catch(() => null);
    await admin.from("outreach_recipients").update({ outcome: "respondeu", ...base, deal_id: dealId }).eq("id", r.id);
    r.outcome = "respondeu"; log.push(`respondeu: ${r.email}${own ? "" : " (por " + from + ")"}`);
    if (!dealHint) await notify(owner, `${own ? (r.name || r.email) : from}${r.company ? " (" + r.company + ")" : ""} respondeu`, `Ao envio "${c?.name || ""}". Já está no CRM em "Em conversa": responde hoje.`, dealId ? `#/oportunidade/${dealId}` : `#/envio/${r.campaign_id}`);
    return dealId;
  }
  try {
    // reuniões marcadas pelo link de marcação
    const { data: books } = await admin.from("booking_requests").select("email,deal_id,created_at").gt("created_at", since);
    for (const b of books || []) {
      const be = String(b.email || "").toLowerCase().trim();
      // a própria pessoa, ou um colega da mesma entidade (mesmo domínio), marcou reunião depois do email
      const own = byEmail.get(be), org = orgOf(be);
      const hits = own ? [own] : org ? (watch || []).filter((x: any) => orgOf(x.email) === org) : [];
      for (const r of hits) {
        if (r.outcome === "reuniao" || r.outcome === "saiu" || new Date(b.created_at) < new Date(r.sent_at)) continue;
        await admin.from("outreach_recipients").update({ outcome: "reuniao", replied_at: r.replied_at || b.created_at, deal_id: r.deal_id || b.deal_id || null }).eq("id", r.id);
        r.outcome = "reuniao"; log.push(`reunião: ${r.email}${own ? "" : " (marcada por " + be + ")"}`);
      }
    }
    // respostas e devoluções: em todas as pastas de entrada (há quem tenha filtros que movem as respostas
    // para pastas próprias, ex. "Campanhas/RTCP 2027"); fora ficam os Enviados, Rascunhos, Spam, Lixo, etc.
    const rd = await readerFor(owner);
    if (!rd) throw new Error("A leitura da caixa Zoho desta pessoa ainda não está ligada: as respostas não são detetadas.");
    const tok = await readerToken(rd.row);
    const fol = await zget(tok, `/accounts/${rd.accountId}/folders`);
    const SKIP_FOLDERS = /^(sent|drafts|templates|outbox|trash|spam)$/i;
    const folders = (fol?.data || []).filter((f: any) => f.folderId && !SKIP_FOLDERS.test(String(f.folderType || "")) && !SKIP_FOLDERS.test(String(f.folderName || ""))).slice(0, 40);
    if (!folders.length) throw new Error("Não encontrei a caixa de entrada no Zoho.");
    const minSent = Math.min(...watch.map((r: any) => new Date(r.sent_at).getTime()));
    const floor = Math.max(minSent, sy?.last_seen_at ? new Date(sy.last_seen_at).getTime() - 5 * 60000 : 0);
    let seen = sy?.last_seen_at ? new Date(sy.last_seen_at).getTime() : 0;
    const done = new Set<string>();
    for (const folder of folders) {
      let start = 1;
      for (let page = 0; page < 5; page++) {
        const res = await zget(tok, `/accounts/${rd.accountId}/messages/view?folderId=${folder.folderId}&start=${start}&limit=200&sortBy=date&sortorder=false&includeto=true`);
        const list = Array.isArray(res?.data) ? res.data : [];
        if (!list.length) break;
        for (const m of list) {
          const t = Number(m.receivedTime) || 0; if (t < floor) continue;
          const key = String(m.messageId || ""); if (key && done.has(key)) continue; if (key) done.add(key);
          seen = Math.max(seen, t);
          await handleMessage(m, t);
        }
        if (list.length < 200 || (Number(list[list.length - 1].receivedTime) || 0) < floor) break;
        start += list.length;
      }
    }
    await admin.from("outreach_sync").upsert({ owner_id: owner, last_checked_at: now, last_seen_at: seen ? new Date(seen).toISOString() : sy?.last_seen_at || null, last_error: null });
  } catch (e) {
    await admin.from("outreach_sync").upsert({ owner_id: owner, last_checked_at: now, last_seen_at: sy?.last_seen_at || null, last_error: String((e as Error).message || e).slice(0, 300) });
    log.push(`verificação: ${String((e as Error).message || e)}`);
  }
  return log;
}
// dias úteis (segunda a sexta, sem feriados) entre o envio e agora
function workdaysSince(iso: string) {
  let d = new Date(iso), n = 0; const end = new Date();
  d = new Date(d.getTime() + DAY);
  while (d <= end) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6 && !isHoliday(lisbon(d).ymd)) n++; d = new Date(d.getTime() + DAY); }
  return n;
}
// follow-up como resposta na mesma conversa; se o Zoho não aceitar, sai como email novo com "Re:"
async function zohoReply(uid: string, s: { t: any; c: any }, messageId: string, to: string, subject: string, html: string) {
  if (messageId) {
    try {
      const access = await accessToken(uid, s.t, s.c);
      const r = await fetch(`${s.t.api_domain || "https://mail.zoho.eu"}/api/accounts/${s.t.account_id}/messages/${messageId}`, {
        method: "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reply", fromAddress: s.t.email, toAddress: to, subject, content: html, mailFormat: "html" }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && !(j?.status?.code >= 300)) return String(j?.data?.messageId || messageId);
    } catch (_) { /* tenta como email novo */ }
  }
  return await zohoSend(uid, s, to, subject, html);
}
const validEmail = (e: string) => /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(e);

async function notify(uid: string, title: string, body: string, url: string) {
  await admin.from("notifications").insert({ user_id: uid, kind: "envio", title, body, url }).then(() => {}, () => {});
}
// regista o último envio de uma pessoa (ritmo de 1 email por intervalo, em todos os envios dela)
async function markSent(uid: string, at: string) {
  const { data } = await admin.from("outreach_sync").update({ last_sent_at: at }).eq("owner_id", uid).select("owner_id");
  if (!data?.length) await admin.from("outreach_sync").insert({ owner_id: uid, last_sent_at: at }).then(() => {}, () => {});
}
async function profileName(uid: string) { const { data } = await admin.from("profiles").select("full_name").eq("id", uid).maybeSingle(); return data?.full_name || ""; }

// enviados hoje neste envio por este remetente (o limite diário é de cada pessoa)
async function sentTodayCount(campaignId: string, L: ReturnType<typeof lisbon>, sender: string) {
  const since = L.midnight.toISOString();
  const [{ count: a }, { count: b }] = await Promise.all([
    admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).eq("sender_id", sender).eq("status", "enviado").gte("sent_at", since),
    admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).eq("sender_id", sender).gte("followup_sent_at", since),
  ]);
  return (a || 0) + (b || 0);
}

/* ---------- antes de cada follow-up: a entidade já está em contacto connosco? ---------- */
const STAGE_PT: Record<string, string> = { em_conversa: "Em conversa", reuniao_agendada: "Reunião agendada", proposta: "Proposta de preço", negociacao: "Negociação/Revisão" };
const OPEN_STAGES = Object.keys(STAGE_PT);
const ddmm = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: TZ, day: "2-digit", month: "2-digit" });
const NOT_PERSONAL = /(no-?reply|newsletter|news@|marketing@|mailer|notifica|notification|bounce|postmaster|mailer-daemon)/i;
// devolve o motivo para NÃO enviar o follow-up (ou null): outro contacto da mesma entidade já respondeu ou marcou reunião,
// há uma oportunidade em curso com a entidade, ou há uma conversa por email com a pessoa/entidade desde o primeiro email
async function followupBlock(r: any, c: any): Promise<string | null> {
  const email = String(r.email || "").toLowerCase().trim(), dom = domainOf(email), org = orgOf(email);
  const since = r.sent_at;
  // 1) outro contacto da mesma entidade (em qualquer envio) já respondeu, marcou reunião ou pediu para sair
  const ors = [r.client_id ? `client_id.eq.${r.client_id}` : null, org ? `email.ilike.*@${dom}` : null].filter(Boolean).join(",");
  if (ors) {
    const { data: mates } = await admin.from("outreach_recipients").select("email,outcome,replied_at").neq("id", r.id).in("outcome", ["respondeu", "reuniao", "saiu"]).or(ors).limit(5);
    const m = (mates || [])[0];
    if (m) return m.outcome === "reuniao" ? `Reunião marcada por outro contacto da mesma entidade (${m.email}${m.replied_at ? ", " + ddmm(m.replied_at) : ""}).`
      : m.outcome === "saiu" ? `Outro contacto da mesma entidade pediu para sair (${m.email}).`
      : `Outro contacto da mesma entidade já respondeu (${m.email}${m.replied_at ? ", " + ddmm(m.replied_at) : ""}).`;
  }
  if ((c?.kind || "comercial") !== "comercial") return null;
  // 2) reunião marcada pela página de marcação (a pessoa ou alguém do mesmo domínio)
  const bq = admin.from("booking_requests").select("email,name,created_at,status").gt("created_at", new Date(new Date(since).getTime() - 30 * DAY).toISOString()).neq("status", "recusado");
  const { data: books } = org ? await bq.ilike("email", `%@${dom}`).limit(3) : await bq.ilike("email", email).limit(3);
  if (books?.length) return `Reunião marcada por ${books[0].name || books[0].email} (${ddmm(books[0].created_at)}).`;
  // 3) oportunidade em curso com a entidade
  const dq = admin.from("deals").select("name,stage,client_email").in("stage", OPEN_STAGES);
  const dors = [r.client_id ? `client_id.eq.${r.client_id}` : null, org ? `client_email.ilike.*@${dom}` : `client_email.ilike.${email}`].filter(Boolean).join(",");
  const { data: deals } = await dq.or(dors).limit(3);
  if (deals?.length) return `Oportunidade em curso: «${deals[0].name}» (${STAGE_PT[deals[0].stage] || deals[0].stage}).`;
  // 4) conversa por email desde o primeiro email (nas caixas da equipa, incluindo outras pastas)
  const who = org ? `*@${dom}*` : `*${email}*`;
  const { data: mails } = await admin.from("mail_index").select("folder,from_addr,to_addr,subject,summary,received_at")
    .gt("received_at", since).or(`from_addr.ilike.${who},to_addr.ilike.${who},cc_addr.ilike.${who}`).order("received_at", { ascending: false }).limit(40);
  // assuntos de todos os envios (os emails dos próprios envios, enviados pela equipa, não são "conversa")
  const { data: allc } = await admin.from("outreach_campaigns").select("subject,followup_subject");
  const anyCampaign = (subj: string) => (allc || []).some((x: any) => aboutCampaign(subj, x));
  for (const m of mails || []) {
    const subj = String(m.subject || ""), sum = String(m.summary || ""), fromA = String(m.from_addr || "").toLowerCase();
    const sent = /^sent$/i.test(String(m.folder || "")) || fromA.includes("@areandbe.pt");
    if (RECEIPT.test(subj) || RECEIPT_BODY.test(sum.slice(0, 400)) || BOUNCE_FROM.test(fromA) || BOUNCE_SUBJ.test(subj)) continue;
    if (/newsletter|notifica|promo/i.test(String(m.folder || ""))) continue; // newsletters e notificações (pastas automáticas do Zoho)
    if (sent && anyCampaign(subj)) continue; // os emails dos envios não contam; uma resposta a eles sim
    if (!sent && (AUTO_RE.test(subj) || AUTO_SUBJ.test(subj) || AUTO_BODY.test(sum.slice(0, 400)) || NOT_PERSONAL.test(fromA) || /(unsubscribe|cancelar (a )?subscri|anular (a )?subscri)/i.test(sum))) continue;
    const quem = sent ? "enviado pela equipa" : (fromA.match(/[a-z0-9._%+-]+@[a-z0-9.-]+/)?.[0] || fromA);
    return aboutCampaign(subj, c) ? `Resposta recebida de ${quem} («${subj.slice(0, 70)}», ${ddmm(m.received_at)}).`
      : `Conversa em curso por email («${subj.slice(0, 70)}», ${quem}, ${ddmm(m.received_at)}).`;
  }
  return null;
}

/* ---------- um passo do agendamento ---------- */
async function tick() {
  const now = new Date(), L = lisbon(now), log: string[] = [];
  // envios que ficaram a meio (ex.: a função foi interrompida): não se reenviam sozinhos, para não duplicar
  await admin.from("outreach_recipients").update({ status: "erro", error: "Envio interrompido. Confirma nos Enviados do Zoho se saiu antes de voltar a pôr em pendente." })
    .eq("status", "a_enviar").lt("claimed_at", new Date(now.getTime() - 10 * 60000).toISOString());

  const { data: camps } = await admin.from("outreach_campaigns").select("*").in("status", ["a_enviar", "concluido"]).order("started_at", { ascending: true });
  // por remetente: os envios em que essa pessoa tem emails por enviar ou follow-ups por fazer
  const { data: act } = await admin.rpc("outreach_active_senders");
  const byOwner = new Map<string, any[]>();
  for (const c of camps || []) for (const a of (act || []).filter((x: any) => x.campaign_id === c.id)) {
    if (!byOwner.has(a.sender_id)) byOwner.set(a.sender_id, []);
    byOwner.get(a.sender_id)!.push(c);
  }
  const { data: syncs } = await admin.from("outreach_sync").select("owner_id,last_sent_at");
  const lastOf = new Map((syncs || []).map((x: any) => [x.owner_id, x.last_sent_at ? new Date(x.last_sent_at).getTime() : 0]));

  // quem tem emails enviados nos últimos 45 dias: verificar respostas (de 10 em 10 minutos)
  const since45 = new Date(now.getTime() - 45 * DAY).toISOString();
  const { data: watchers } = await admin.from("outreach_campaigns").select("owner_id").in("status", ["a_enviar", "concluido", "pausado", "cancelado"]).gt("last_sent_at", since45);
  const wset = new Set<string>([...(watchers || []).map((x: any) => x.owner_id), ...(syncs || []).filter((x: any) => x.last_sent_at && x.last_sent_at > since45).map((x: any) => x.owner_id)]);
  for (const o of wset) log.push(...(await checkReplies(o as string)));

  for (const [owner, list] of byOwner) {
    // ritmo por remetente (vários envios da mesma pessoa não aceleram o ritmo)
    // (o último envio da própria pessoa; antes de haver registo, o último dos envios de que é dona)
    const last = lastOf.get(owner) || Math.max(0, ...list.filter((c) => c.owner_id === owner).map((c) => (c.last_sent_at ? new Date(c.last_sent_at).getTime() : 0)));
    const gap = Math.min(...list.map((c) => c.interval_min)) * 60000 - 20000;
    if (now.getTime() - last < gap) { log.push(`${owner}: a aguardar intervalo`); continue; }

    let did = false;
    // 1.º follow-ups em atraso (a quem não respondeu), 2.º emails novos
    for (const c of list.filter((x) => x.followup_enabled)) {
      if (did || !inWindow(c, L)) continue;
      const { data: cand } = await admin.from("outreach_recipients").select("*").eq("campaign_id", c.id).eq("sender_id", owner).eq("status", "enviado").is("outcome", null)
        .is("followup_sent_at", null).is("followup_error", null).is("followup_skip", null).lt("sent_at", new Date(now.getTime() - c.followup_days * DAY).toISOString()).order("sent_at").limit(20);
      const dueList = (cand || []).filter((r: any) => workdaysSince(r.sent_at) >= c.followup_days);
      if (!dueList.length) continue;
      const sentToday = await sentTodayCount(c.id, L, owner);
      if (sentToday >= c.daily_cap) continue;
      let s: any; try { s = await sender(owner); } catch (_) { continue; }
      log.push(...(await checkReplies(owner, true)));
      // o primeiro que ainda deve receber o follow-up; os outros ficam marcados com o motivo
      let fresh: any = null;
      for (const due of dueList) {
        const { data: f } = await admin.from("outreach_recipients").select("*").eq("id", due.id).single();
        if (!f || f.outcome || f.status !== "enviado" || f.followup_sent_at || f.followup_skip) continue;
        const { data: opt } = await admin.from("mail_optouts").select("email").eq("email", String(f.email).toLowerCase()).maybeSingle();
        if (opt) { await admin.from("outreach_recipients").update({ outcome: "saiu" }).eq("id", f.id); continue; }
        const why = (await inactiveReason(f.email)) || await followupBlock(f, c);
        if (why) { await admin.from("outreach_recipients").update({ followup_skip: why, followup_skip_at: new Date().toISOString() }).eq("id", f.id); log.push(`${c.name}: sem follow-up para ${f.email} — ${why}`); continue; }
        fresh = f; break;
      }
      if (!fresh) continue;
      const fc = { ...c, subject: c.followup_subject || `Re: ${c.subject || ""}`, body: c.followup_body || DEFAULT_FU_BODY };
      const ownerName = await profileName(owner), ownerSig = await signatureFor(owner, s);
      const msg = render(fc, fresh, ownerName, ownerSig, fresh.track_token || null);
      msg.html += quoteOriginal(c, fresh, ownerName, s.t.email, ownerSig);
      try {
        const id = await zohoReply(owner, s, fresh.zoho_message_id, fresh.email.trim(), msg.subject, msg.html);
        const at = new Date().toISOString();
        await admin.from("outreach_recipients").update({ followup_sent_at: at, followup_message_id: id || null, followup_error: null }).eq("id", fresh.id);
        if (fresh.track_token) await admin.from("outreach_recipients").update({ tracked: true }).eq("id", fresh.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: at }).eq("id", c.id);
        await markSent(owner, at);
        log.push(`${c.name}: follow-up para ${fresh.email}`);
      } catch (e) {
        await admin.from("outreach_recipients").update({ followup_error: String((e as Error).message || e).slice(0, 300) }).eq("id", fresh.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: new Date().toISOString() }).eq("id", c.id);
        await markSent(owner, new Date().toISOString());
      }
      did = true;
    }
    if (did) continue;

    for (const c of list.filter((x) => x.status === "a_enviar")) {
      if (!inWindow(c, L)) { log.push(`${c.name}: fora do horário`); continue; }
      const today = await sentTodayCount(c.id, L, owner);
      if ((today || 0) >= c.daily_cap) { log.push(`${c.name}: limite diário`); continue; }

      let s: any;
      try { s = await sender(owner); }
      catch (e) {
        const m = String((e as Error).message);
        await admin.from("outreach_campaigns").update({ status: "pausado", last_error: m }).eq("id", c.id);
        await notify(owner, `Envio "${c.name}" em pausa`, m, `#/envio/${c.id}`);
        if (c.owner_id !== owner) await notify(c.owner_id, `Envio "${c.name}" em pausa`, `Caixa de ${await profileName(owner)}: ${m}`, `#/envio/${c.id}`);
        continue;
      }

      // próximo destinatário (salta quem pediu para sair)
      let r: any = null;
      for (let i = 0; i < 10 && !r; i++) {
        const { data: claimed, error } = await admin.rpc("outreach_claim", { p_campaign: c.id, p_sender: owner });
        if (error) { log.push(`${c.name}: ${error.message}`); break; }
        const row = Array.isArray(claimed) ? claimed[0] : claimed;
        if (!row) break;
        const email = String(row.email || "").trim().toLowerCase();
        const { data: opt } = await admin.from("mail_optouts").select("email").eq("email", email).maybeSingle();
        if (opt) { await admin.from("outreach_recipients").update({ status: "excluido", error: "Pediu para não receber emails." }).eq("id", row.id); continue; }
        const dead = await inactiveReason(email);
        if (dead) { await admin.from("outreach_recipients").update({ status: "excluido", error: `${dead} Não enviado.`.slice(0, 300), claimed_at: null }).eq("id", row.id); continue; }
        if (!validEmail(email)) { await admin.from("outreach_recipients").update({ status: "erro", error: "Email inválido." }).eq("id", row.id); continue; }
        r = row;
      }
      if (!r) {
        const { count: busy } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).in("status", ["pendente", "a_enviar"]);
        if (!busy) {
          await admin.from("outreach_campaigns").update({ status: "concluido", finished_at: now.toISOString() }).eq("id", c.id);
          const { count: sent } = await admin.from("outreach_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", c.id).eq("status", "enviado");
          await notify(c.owner_id, `Envio "${c.name}" concluído`, `${sent || 0} email${sent === 1 ? "" : "s"} enviado${sent === 1 ? "" : "s"}.`, `#/envio/${c.id}`);
        }
        continue;
      }

      const msg = render(c, r, await profileName(owner), await signatureFor(owner, s), r.track_token || null);
      try {
        const id = await zohoSend(owner, s, r.email.trim(), msg.subject, msg.html);
        const at = new Date().toISOString();
        await admin.from("outreach_recipients").update({ status: "enviado", sent_at: at, error: null, zoho_message_id: id || null, ...(c.kind === "imprensa" && !r.press_stage ? { press_stage: "enviado" } : {}) }).eq("id", r.id);
        if (r.track_token) await admin.from("outreach_recipients").update({ tracked: true }).eq("id", r.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: at, last_error: null }).eq("id", c.id);
        await markSent(owner, at);
        // CRM: oportunidades ainda "Por contactar" deste contacto (ou da entidade) passam a "Contactado" (não nos envios de imprensa)
        if ((c.kind || "comercial") === "comercial") {
          const deals = admin.from("deals").update({ stage: "contactado", next_step: `Follow-up do email comercial "${c.name}"`, next_step_date: addDays(L.ymd, 4) }).eq("stage", "por_contactar");
          if (r.contact_id) await deals.eq("contact_id", r.contact_id);
          else if (r.client_id) await deals.eq("client_id", r.client_id).is("contact_id", null);
        }
        log.push(`${c.name}: enviado para ${r.email}`);
      } catch (e) {
        const m = String((e as Error).message || e).slice(0, 400);
        // falha de ligação ao Zoho (o pedido nem chegou): volta a pendente e tenta no próximo intervalo
        const transient = /error sending request|connection (reset|refused|closed)|timed? ?out|os error/i.test(m);
        const retry = e instanceof AuthErr || transient;
        await admin.from("outreach_recipients").update({ status: retry ? "pendente" : "erro", error: retry ? null : m, claimed_at: null }).eq("id", r.id);
        await admin.from("outreach_campaigns").update({ last_sent_at: new Date().toISOString(), last_error: m }).eq("id", c.id);
        await markSent(owner, new Date().toISOString());
        // sessão do Zoho em baixo, ou 3 erros de envio seguidos (as devoluções não contam): pausa e avisa
        const { data: lastRows } = await admin.from("outreach_recipients").select("status,error").eq("campaign_id", c.id).eq("sender_id", owner).in("status", ["enviado", "erro"]).or("error.is.null,error.not.like.Email devolvido*").order("updated_at", { ascending: false }).limit(3);
        if (e instanceof AuthErr || (!transient && (lastRows || []).length === 3 && lastRows!.every((x: any) => x.status === "erro"))) {
          await admin.from("outreach_campaigns").update({ status: "pausado" }).eq("id", c.id);
          await notify(owner, `Envio "${c.name}" em pausa`, m, `#/envio/${c.id}`);
          if (c.owner_id !== owner) await notify(c.owner_id, `Envio "${c.name}" em pausa`, `Caixa de ${await profileName(owner)}: ${m}`, `#/envio/${c.id}`);
        }
        log.push(`${c.name}: erro ${m}`);
      }
      break; // um email por remetente em cada intervalo
    }
  }
  return log;
}

// remetentes de um envio (os destinatários podem estar repartidos entre várias pessoas)
async function sendersOf(campaignId: string, owner: string) {
  const out = new Set<string>();
  for (let from = 0; from < 20000; from += 1000) {
    const { data } = await admin.from("outreach_recipients").select("sender_id").eq("campaign_id", campaignId).range(from, from + 999);
    (data || []).forEach((r: any) => r.sender_id && out.add(r.sender_id));
    if (!data || data.length < 1000) break;
  }
  if (!out.size) out.add(owner);
  return [...out];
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
    // pré-visualização (não envia nem altera nada): o que aconteceria aos follow-ups ainda por enviar
    if (body.action === "followup_preview") {
      try {
        const { data: camps } = await admin.from("outreach_campaigns").select("*").eq("followup_enabled", true);
        const out: any[] = [];
        // casos concretos (ids): avalia a regra como se o follow-up ainda não tivesse saído, ignorando o próprio resultado
        if (Array.isArray(body.ids) && body.ids.length) {
          const { data: rs } = await admin.from("outreach_recipients").select("*").in("id", body.ids.slice(0, 50));
          for (const r of rs || []) {
            const c = (camps || []).find((x: any) => x.id === r.campaign_id);
            out.push({ email: r.email, company: r.company, block: await followupBlock({ ...r, outcome: null }, c) });
          }
          return json({ ok: true, cases: out });
        }
        for (const c of camps || []) {
          const { data: cand } = await admin.from("outreach_recipients").select("*").eq("campaign_id", c.id).eq("status", "enviado").is("outcome", null)
            .is("followup_sent_at", null).is("followup_error", null).is("followup_skip", null).order("sent_at").limit(500);
          for (const r of cand || []) out.push({ campaign: c.name, email: r.email, company: r.company, sent_at: r.sent_at, due: workdaysSince(r.sent_at) >= c.followup_days, block: await followupBlock(r, c) });
        }
        return json({ ok: true, total: out.length, blocked: out.filter((x) => x.block), send: out.filter((x) => !x.block).map((x) => `${x.email} (${x.company || ""})`) });
      } catch (e) { return json({ error: String(e) }, 500); }
    }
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
      const src = body.followup ? { ...c, subject: c.followup_subject || `Re: ${c.subject || ""}`, body: c.followup_body || DEFAULT_FU_BODY } : c;
      const smp = sample || { first_name: (prof?.full_name || "").split(" ")[0], company: "Entidade de exemplo" };
      const tName = await profileName(uid), tSig = await signatureFor(uid, s);
      const msg = render(src, smp, tName, tSig);
      if (body.followup) msg.html += quoteOriginal(c, smp, tName, s.t.email, tSig);
      if (!msg.subject) return json({ error: "Falta o assunto do email." }, 400);
      await zohoSend(uid, s, s.t.email, `[Teste] ${msg.subject}`, msg.html);
      return json({ ok: true, to: s.t.email, sample: sample ? (sample.first_name || sample.email) : null });
    }
    if (body.action === "check") {
      const ss = await sendersOf(c.id, c.owner_id);
      const log: string[] = [];
      for (const x of ss) log.push(...(await checkReplies(x, true)));
      const { data: sy } = await admin.from("outreach_sync").select("last_checked_at,last_error").eq("owner_id", ss.includes(uid) ? uid : c.owner_id).maybeSingle();
      return json({ ok: true, log, last_checked_at: sy?.last_checked_at || null, error: sy?.last_error || null });
    }
    if (body.action === "signature") {
      const s = await sender(uid);
      return json({ html: await zohoSignature(uid, s) });
    }
    if (body.action === "start") {
      const ss = await sendersOf(c.id, c.owner_id);
      if (c.owner_id !== uid && !ss.includes(uid)) return json({ error: "Só quem envia este envio o pode iniciar: os emails saem da caixa de cada remetente." }, 403);
      if (!String(c.subject || "").trim() || !String(c.body || "").trim()) return json({ error: "Escreve o assunto e a mensagem antes de iniciar." }, 400);
      if (!["rascunho", "pausado"].includes(c.status)) return json({ error: "Este envio não pode ser iniciado no estado atual." }, 400);
      // todos os remetentes têm de ter o Zoho Mail ligado
      for (const x of ss) { try { await sender(x); } catch (e) { return json({ error: `${await profileName(x)}: ${(e as Error).message}` }, 400); } }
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
