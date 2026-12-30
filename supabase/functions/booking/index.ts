// Are&Be · Página de marcação de reuniões (reuniao.html)
// Públicas (sem sessão): config · slots · request · view · client_accept · client_cancel
// Equipa (sessão de membro ativo): staff_slots · accept (internal: só para a equipa) · confirm · event_link · set_link · decline · propose · cancel · test_email
// · create (reunião marcada pela própria equipa, vai logo para o Zoho Calendar) · edit (muda dados, hora, formato ou local; atualiza o evento do Zoho)
// Aceitar em dois passos: "interno" = já no Zoho Calendar (para criar o link da videochamada ou definir o local), sem nada ao cliente;
// "confirm" envia depois a confirmação ao cliente, já com o link.
// Interna (x-zoho-secret): probe
// A disponibilidade = horário semanal + horários extra − bloqueios − eventos do Zoho Calendar (o da empresa e a agenda pessoal
// de cada pessoa que ligou o seu Zoho na plataforma) − outros pedidos em aberto.
import { createClient } from "npm:@supabase/supabase-js@2";

const ACCOUNTS = "https://accounts.zoho.eu";
const ZAPI = "https://calendar.zoho.eu/api/v1";
const BREVO = "https://api.brevo.com/v3";
const APP = "https://projetosab.areandbe.pt";
const PAGE = `${APP}/reuniao`;
const TZ = "Europe/Lisbon";
const NL = String.fromCharCode(10);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-zoho-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/* ---------------- fuso horário (Lisboa) ---------------- */
const offFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" });
function offsetMin(ms: number) {
  const n = offFmt.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")?.value || "GMT";
  const m = n.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0;
}
// "2026-10-27" + "10:30" (hora de Lisboa) → ms UTC
function localMs(date: string, hm: string) {
  const [y, mo, d] = date.split("-").map(Number), [h, mi] = hm.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const t = guess - offsetMin(guess) * 60000;
  return guess - offsetMin(t) * 60000;
}
const partsFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function localParts(ms: number) {
  const p = partsFmt.formatToParts(new Date(ms)).reduce((o: any, x) => (o[x.type] = x.value, o), {});
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const weekday = (d: string) => { const w = new Date(d + "T12:00:00Z").getUTCDay(); return w === 0 ? 7 : w; };
const DOW = ["", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado", "domingo"];
const MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
function longDate(ms: number) { const p = localParts(ms); const [y, m, d] = p.date.split("-").map(Number); return `${DOW[weekday(p.date)]}, ${d} de ${MES[m - 1]} de ${y}, às ${p.time.replace(":", "h")}`; }
const ymdUtc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z"; // 20261027T093000Z

/* ---------------- Zoho Calendar ---------------- */
type Cfg = Record<string, any>;
// o Zoho não aceita o "@" do uid codificado (%40): devolve 404 e o evento não é atualizado nem apagado
const zuid = (u: string) => encodeURIComponent(u).replace(/%40/g, "@");
async function zcfg(): Promise<Cfg> { const { data } = await admin.from("zoho_config").select("*").eq("id", 1).single(); return data || {}; }
async function zToken(c: Cfg) {
  if (c.access_token && c.access_expires && new Date(c.access_expires).getTime() > Date.now() + 60000) return c.access_token as string;
  if (!c.refresh_token) throw new Error("Zoho Calendar não está ligado.");
  const r = await fetch(`${ACCOUNTS}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error ? `Zoho: ${j.error}` : `Zoho respondeu ${r.status}`);
  const exp = new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString();
  await admin.from("zoho_config").update({ access_token: j.access_token, access_expires: exp }).eq("id", 1);
  c.access_token = j.access_token; c.access_expires = exp;
  return j.access_token as string;
}
async function zoho(c: Cfg, method: string, path: string, eventdata?: unknown, extra: Record<string, string> = {}) {
  const tok = await zToken(c);
  const url = `${ZAPI}${path}${eventdata ? `${path.includes("?") ? "&" : "?"}eventdata=${encodeURIComponent(JSON.stringify(eventdata))}` : ""}`;
  const r = await fetch(url, { method, headers: { Authorization: `Zoho-oauthtoken ${tok}`, ...extra } });
  const text = await r.text(); let j: any = {}; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text }; }
  return { ok: r.ok, status: r.status, body: j };
}
// "20261027" · "20261027T100000Z" · "20261027T100000+0100"
function zTime(s: string, allday: boolean, isEnd: boolean): number | null {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  // dia inteiro: o Zoho dá o fim já como o dia seguinte (exclusivo): 20261104 → 20261105 é só o dia 4
  if (allday) return localMs(date, "00:00");
  if (!m[4]) return localMs(isEnd ? addDays(date, 1) : date, "00:00");
  if (m[7] && m[7] !== "Z") { const sg = m[7][0] === "-" ? -1 : 1, hh = Number(m[7].slice(1, 3)), mm = Number(m[7].slice(-2)); return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - sg * (hh * 60 + mm) * 60000; }
  if (m[7] === "Z") return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return localMs(date, `${m[4]}:${m[5]}`);
}
// eventos que não ocupam a agenda para marcações (palavras no título, configuráveis em booking_config.busy_ignore; ex.: "Vistoria")
const ignored = (title: unknown, words: string[]) => { const t = String(title || "").toLowerCase(); return words.some((w) => w && t.includes(String(w).toLowerCase())); };
// eventos que só ocupam a manhã (até às 13h) de cada dia em que estão (booking_config.busy_morning; ex.: "SAFT")
function busyPush(out: { s: number; e: number; allday: boolean }[], ev: any, morning: string[]) {
  const allday = !!ev.isallday;
  const s = zTime(ev.dateandtime?.start, allday, false), e = zTime(ev.dateandtime?.end, allday, true);
  if (s == null || e == null) return;
  const end = Math.max(e, s + (allday ? 86400000 : 60000));
  if (ignored(ev.title, morning)) {
    for (let d = localParts(s).date; localMs(d, "00:00") < end; d = addDays(d, 1)) out.push({ s: localMs(d, "00:00"), e: localMs(d, "13:00"), allday: false });
    return;
  }
  out.push({ s, e: end, allday });
}
let busyCache: { at: number; key: string; data: { s: number; e: number; allday: boolean }[] } | null = null;
let calCache: { at: number; list: any[] } | null = null;
async function zCalendars(c: Cfg) {
  if (calCache && Date.now() - calCache.at < 600000) return calCache.list;
  const r = await zoho(c, "GET", "/calendars");
  const list = (r.body?.calendars || []).filter((x: any) => x.uid).map((x: any) => ({ uid: x.uid, name: x.name, isdefault: !!x.isdefault, freebusy: x.include_infreebusy !== false }));
  if (r.ok) calCache = { at: Date.now(), list };
  return list;
}
// calendário onde ficam as reuniões aceites: o escolhido, senão o principal da conta
async function meetingCal(c: Cfg, cfg: any) {
  if (cfg.meeting_calendar_uid) return cfg.meeting_calendar_uid as string;
  const l = await zCalendars(c);
  return (l.find((x: any) => x.isdefault) || l.find((x: any) => x.freebusy) || { uid: c.calendar_uid }).uid as string;
}
async function zohoBusy(fromDate: string, toDate: string, cfg: any) {
  const key = `${fromDate}|${toDate}|${(cfg.busy_calendars || []).join(",")}|${(cfg.busy_ignore || []).join(",")}|${(cfg.busy_morning || []).join(",")}`;
  const ign: string[] = cfg.busy_ignore || [], morn: string[] = cfg.busy_morning || [];
  if (busyCache && busyCache.key === key && Date.now() - busyCache.at < 90000) return busyCache.data;
  const c = await zcfg();
  if (!c.refresh_token) { const p = await personalBusy(fromDate, toDate, ign, morn).catch(() => []); busyCache = { at: Date.now(), key, data: p }; return p; }
  const all = await zCalendars(c);
  const list = cfg.busy_calendars?.length ? all.filter((x: any) => cfg.busy_calendars.includes(x.uid)) : all.filter((x: any) => x.freebusy);
  const out: { s: number; e: number; allday: boolean }[] = [];
  for (const cal of list) {
    for (let a = fromDate; a <= toDate; a = addDays(a, 30)) {
      const b = addDays(a, 29) < toDate ? addDays(a, 29) : toDate;
      const range = JSON.stringify({ start: a.replaceAll("-", ""), end: b.replaceAll("-", "") });
      const r = await zoho(c, "GET", `/calendars/${encodeURIComponent(cal.uid)}/events?range=${encodeURIComponent(range)}`);
      if (!r.ok) continue;
      for (const ev of r.body?.events || []) {
        if (ev.transparency === 1 || ev.transparency === "1" || ev.isfree === true || ignored(ev.title, ign)) continue;
        busyPush(out, ev, morn);
      }
    }
  }
  // agendas pessoais (cada pessoa que ligou o Zoho na plataforma, com leitura do calendário): também ficam ocupadas
  try { out.push(...(await personalBusy(fromDate, toDate, ign, morn))); } catch { /* sem agendas pessoais */ }
  busyCache = { at: Date.now(), key, data: out };
  return out;
}
async function personalBusy(fromDate: string, toDate: string, ign: string[] = [], morn: string[] = []) {
  const out: { s: number; e: number; allday: boolean }[] = [];
  const [{ data: conf }, { data: toks }] = await Promise.all([
    admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single(),
    admin.from("zoho_mail_tokens").select("user_id,refresh_token,access_token,access_expires,accounts_server").not("refresh_token", "is", null),
  ]);
  if (!conf?.mail_client_id) return out;
  const { data: ppl } = await admin.from("profiles").select("id").eq("status", "ativo");
  const active = new Set((ppl || []).map((p: any) => p.id));
  for (const t of toks || []) {
    if (!active.has(t.user_id)) continue;
    try {
      const acc = String(t.accounts_server || ACCOUNTS);
      let tok = t.access_token;
      if (!tok || !t.access_expires || new Date(t.access_expires).getTime() < Date.now() + 60000) {
        const r = await fetch(`${acc}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: conf.mail_client_id, client_secret: conf.mail_client_secret, refresh_token: t.refresh_token }) });
        const j = await r.json().catch(() => ({}));
        if (!j.access_token) continue;
        tok = j.access_token;
        await admin.from("zoho_mail_tokens").update({ access_token: tok, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() }).eq("user_id", t.user_id);
      }
      const api = `${acc.replace("accounts.", "calendar.")}/api/v1`, H = { Authorization: `Zoho-oauthtoken ${tok}` };
      const cr = await fetch(`${api}/calendars`, { headers: H });
      if (!cr.ok) continue; // ainda sem autorização para o calendário
      const cals = ((await cr.json().catch(() => ({}))).calendars || []).filter((x: any) => x.uid && x.include_infreebusy !== false);
      for (const cal of cals.slice(0, 12)) {
        for (let a = fromDate; a <= toDate; a = addDays(a, 30)) {
          const b = addDays(a, 29) < toDate ? addDays(a, 29) : toDate;
          const range = JSON.stringify({ start: a.replaceAll("-", ""), end: b.replaceAll("-", "") });
          const r = await fetch(`${api}/calendars/${encodeURIComponent(cal.uid)}/events?range=${encodeURIComponent(range)}`, { headers: H });
          if (!r.ok) continue;
          for (const ev of (await r.json().catch(() => ({}))).events || []) {
            if (ev.transparency === 1 || ev.transparency === "1" || ev.isfree === true || ignored(ev.title, ign)) continue;
            busyPush(out, ev, morn);
          }
        }
      }
    } catch { /* esta pessoa fica de fora; as outras continuam */ }
  }
  return out;
}

/* ---------------- disponibilidade ---------------- */
async function bcfg() { const { data } = await admin.from("booking_config").select("*").eq("id", 1).single(); return data as any; }
async function computeSlots(cfg: any, duration: number, opts: { ignoreId?: string; staff?: boolean; from?: string } = {}) {
  const now = Date.now();
  const today = localParts(now).date;
  const earliest = opts.staff ? now : now + (Number(cfg.min_notice_hours) || 0) * 3600000;
  const from = opts.from && opts.from > today ? opts.from : today;
  const to = addDays(today, Math.max(1, Number(cfg.horizon_days) || 30));
  const buf = (Number(cfg.buffer_min) || 0) * 60000, step = Math.max(5, Number(cfg.step_min) || 30) * 60000, dur = duration * 60000;
  const fromMs = localMs(from, "00:00"), toMs = localMs(addDays(to, 1), "00:00");
  const [{ data: blocks }, { data: reqs }] = await Promise.all([
    admin.from("booking_blocks").select("*").lt("starts_at", new Date(toMs).toISOString()).gt("ends_at", new Date(fromMs).toISOString()),
    admin.from("booking_requests").select("id,status,starts_at,ends_at,proposed_starts_at,proposed_ends_at").in("status", ["pendente", "interno", "aceite", "proposto"]).gte("ends_at", new Date(fromMs - 86400000).toISOString()),
  ]);
  let zErr = "";
  let zb: { s: number; e: number; allday: boolean }[] = [];
  try { zb = await zohoBusy(from, to, cfg); } catch (e) { zErr = String((e as Error).message || e); }
  const busy: [number, number][] = [];
  for (const z of zb) { if (z.allday && !cfg.block_allday) continue; busy.push(z.allday ? [z.s, z.e] : [z.s - buf, z.e + buf]); }
  for (const b of blocks || []) if (b.kind === "bloqueio") busy.push([Date.parse(b.starts_at), Date.parse(b.ends_at)]);
  for (const r of reqs || []) {
    if (r.id === opts.ignoreId) continue;
    const s = r.status === "proposto" && r.proposed_starts_at ? r.proposed_starts_at : r.starts_at, e = r.status === "proposto" && r.proposed_ends_at ? r.proposed_ends_at : r.ends_at;
    busy.push([Date.parse(s) - buf, Date.parse(e) + buf]);
  }
  const extras = (blocks || []).filter((b: any) => b.kind === "extra").map((b: any) => [Date.parse(b.starts_at), Date.parse(b.ends_at)] as [number, number]);
  const days: { date: string; slots: string[] }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const wins: [number, number][] = [];
    for (const [a, b] of (cfg.weekly?.[String(weekday(d))] || []) as [string, string][]) { if (a && b) wins.push([localMs(d, a), localMs(d, b)]); }
    const d0 = localMs(d, "00:00"), d1 = localMs(addDays(d, 1), "00:00");
    for (const [a, b] of extras) if (a < d1 && b > d0) wins.push([Math.max(a, d0), Math.min(b, d1)]);
    const set = new Set<number>();
    for (const [a, b] of wins) {
      for (let t = a; t + dur <= b; t += step) {
        if (t < earliest) continue;
        if (busy.some(([s, e]) => t < e && t + dur > s)) continue;
        set.add(t);
      }
    }
    const slots = [...set].sort((x, y) => x - y).map((t) => localParts(t).time);
    if (slots.length) days.push({ date: d, slots });
  }
  return { days, zoho_error: zErr || null };
}
async function slotFree(cfg: any, startMs: number, duration: number, opts: { ignoreId?: string; staff?: boolean } = {}) {
  const p = localParts(startMs);
  const r = await computeSlots(cfg, duration, { ...opts, from: p.date });
  return !!r.days.find((d) => d.date === p.date)?.slots.includes(p.time);
}

/* ---------------- emails (Brevo) ---------------- */
// Emails como os da equipa: Arial 10, texto preto, sem fundo forçado (no tema escuro o programa de email inverte as cores)
function mailHtml(_title: string, paras: string[], btn?: { href: string; label: string }, btn2?: { href: string; label: string }) {
  const P = "margin:0 0 10px;color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1.45";
  const A = "color:#1a5fb4;text-decoration:underline;font-weight:bold";
  return `<!doctype html><html lang="pt-PT"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<style>:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme:dark){.m,.m p,.m b,.m i{color:#f2f2f2!important}.m a{color:#8ab4f8!important}}[data-ogsc] .m p,[data-ogsc] .m b{color:#f2f2f2!important}[data-ogsc] .m a{color:#8ab4f8!important}</style></head>
<body style="margin:0;padding:12px"><div class="m" style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#000000;max-width:600px">
${paras.map((p) => `<p style="${P}">${p}</p>`).join("")}
${btn ? `<p style="${P}"><a href="${btn.href}" style="${A}">${btn.label}</a>${btn2 ? ` &nbsp;·&nbsp; <a href="${btn2.href}" style="${A}">${btn2.label}</a>` : ""}</p>` : ""}
<p style="${P}">Com os melhores cumprimentos,<br>Equipa Are&amp;Be<br><a href="https://areandbe.pt" style="color:#1a5fb4">areandbe.pt</a></p>
</div></body></html>`;
}
// link da videochamada: o desta reunião, senão o link geral da página de marcação
const linkOf = (r: any, cfg: any) => String(r?.video_link || cfg?.video_link || "").trim();
// local da reunião presencial: o desta reunião, senão a morada geral da página de marcação
const placeOf = (r: any, cfg: any) => String(r?.location || cfg?.address || "").trim();
const okLink = (v: unknown) => { const s = String(v ?? "").trim(); if (!s) return null; if (!/^https:\/\/[^\s<>"]+$/i.test(s) || s.length > 500) throw new HttpError(400, "O link tem de começar por https:// e não pode ter espaços."); return s; };
function b64(s: string) { const b = new TextEncoder().encode(s); let x = ""; for (const c of b) x += String.fromCharCode(c); return btoa(x); }
function ics(r: any, cfg: any, method: "REQUEST" | "CANCEL" = "REQUEST") {
  const loc = r.format === "Presencial" ? placeOf(r, cfg) : r.format === "Videochamada" ? (linkOf(r, cfg) || "Videochamada") : r.format || "";
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Are&Be//Reunioes//PT", `METHOD:${method === "CANCEL" ? "CANCEL" : "PUBLISH"}`, "BEGIN:VEVENT",
    `UID:${r.id}@areandbe.pt`, `DTSTAMP:${ymdUtc(Date.now())}`, `DTSTART:${ymdUtc(Date.parse(r.starts_at))}`, `DTEND:${ymdUtc(Date.parse(r.ends_at))}`,
    `SUMMARY:Reunião com a Are&Be`, `LOCATION:${String(loc).replace(/[,;]/g, " ")}`, `DESCRIPTION:${String([r.topic || "Reunião", r.format === "Videochamada" && linkOf(r, cfg) ? `Videochamada: ${linkOf(r, cfg)}` : ""].filter(Boolean).join(" · ")).replace(/[,;\n]/g, " ")}`,
    method === "CANCEL" ? "STATUS:CANCELLED" : "STATUS:CONFIRMED", "END:VEVENT", "END:VCALENDAR"];
  return L.join("\r\n");
}
async function sendMail(cfg: any, to: { email: string; name?: string }[], subject: string, html: string, attach?: { name: string; content: string }) {
  const key = Deno.env.get("BREVO_API_KEY");
  if (!key) throw new Error("Falta a chave do Brevo.");
  const sender = { email: cfg.sender_email || "mariana.morado@areandbe.pt", name: cfg.sender_name || "Are&Be" };
  const r = await fetch(`${BREVO}/smtp/email`, {
    method: "POST", headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ sender, replyTo: sender, to, subject, htmlContent: html, ...(attach ? { attachment: [attach] } : {}) }),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
const fmtLabel = (r: any, cfg: any) => r.format === "Videochamada" ? `Videochamada${linkOf(r, cfg) ? ` — <a href="${esc(linkOf(r, cfg))}">${esc(linkOf(r, cfg))}</a>` : " (enviamos o link antes da reunião)"}`
  : r.format === "Presencial" ? `Presencial${placeOf(r, cfg) ? ` — ${esc(placeOf(r, cfg))}` : ""}` : esc(r.format || "");
const first = (n: string) => esc(String(n || "").trim().split(/\s+/)[0]);
const manage = (r: any) => `${PAGE}?t=${r.token}`;

async function mailClient(kind: "recebido" | "aceite" | "recusado" | "proposto" | "cancelado" | "link", r: any, cfg: any) {
  if (!r.email) return; // reunião interna, sem email de cliente
  const when = longDate(Date.parse(kind === "proposto" ? r.proposed_starts_at : r.starts_at));
  const dur = Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 60000);
  const note = r.response_note ? `<i>“${esc(r.response_note)}”</i>` : "";
  let subject = "", html = "", att: any;
  if (kind === "recebido") {
    subject = "Recebemos o vosso pedido de reunião";
    html = mailHtml("Pedido de reunião recebido", [`Olá ${first(r.name)},`, `Recebemos o vosso pedido para <b>${when}</b> (${dur} min). Vamos confirmar a disponibilidade e respondemos-vos por email muito em breve.`, "O horário fica reservado para vocês enquanto confirmamos."], { href: manage(r), label: "Ver ou alterar o pedido" });
  } else if (kind === "aceite") {
    subject = "Reunião confirmada · Are&Be";
    html = mailHtml("A reunião está confirmada", [`Olá ${first(r.name)},`, `Está combinado: <b>${when}</b> (${dur} min).`, `Formato: ${fmtLabel(r, cfg)}`, note, "Juntámos o convite em anexo para o adicionarem ao vosso calendário. Até breve!"].filter(Boolean), { href: manage(r), label: "Ver detalhes ou cancelar" });
    att = { name: "reuniao-areandbe.ics", content: b64(ics(r, cfg)) };
  } else if (kind === "link") {
    const L = linkOf(r, cfg);
    subject = "Link da videochamada · Are&Be";
    html = mailHtml("Link da videochamada", [`Olá ${first(r.name)},`, `Deixamos-vos o link para a nossa reunião de <b>${when}</b> (${dur} min):`, `<a href="${esc(L)}" style="color:#1a5fb4;font-weight:bold">${esc(L)}</a>`, "O convite em anexo já tem o link, para o atualizarem no vosso calendário. Até breve!"].filter(Boolean), { href: manage(r), label: "Ver detalhes ou cancelar" });
    att = { name: "reuniao-areandbe.ics", content: b64(ics(r, cfg)) };
  } else if (kind === "recusado") {
    subject = "O vosso pedido de reunião · Are&Be";
    html = mailHtml("Não conseguimos neste horário", [`Olá ${first(r.name)},`, `Infelizmente não nos é possível reunir em <b>${when}</b>.`, note, "Podem escolher outro horário que vos dê jeito:"].filter(Boolean), { href: `${PAGE}?t=${r.token}&outro=1`, label: "Escolher outro horário" });
  } else if (kind === "proposto") {
    subject = "Propomos outro horário para a reunião · Are&Be";
    html = mailHtml("Pode ser noutro horário?", [`Olá ${first(r.name)},`, `O horário que escolheram já não está disponível. Propomos <b>${when}</b> (${dur} min).`, note, "Confirmem com um clique, ou escolham outro horário que vos dê mais jeito."].filter(Boolean), { href: `${PAGE}?t=${r.token}&confirmar=1`, label: "Confirmar este horário" }, { href: `${PAGE}?t=${r.token}&outro=1`, label: "Escolher outro" });
  } else {
    subject = "Reunião cancelada · Are&Be";
    html = mailHtml("A reunião foi cancelada", [`Olá ${first(r.name)},`, `A reunião de <b>${when}</b> foi cancelada.`, note, "Se quiserem, podem marcar outro horário:"].filter(Boolean), { href: PAGE + `?nome=${encodeURIComponent(r.name)}&email=${encodeURIComponent(r.email)}`, label: "Marcar outro horário" });
    att = { name: "reuniao-areandbe.ics", content: b64(ics(r, cfg, "CANCEL")) };
  }
  await sendMail(cfg, [{ email: r.email, name: r.name }], subject, html, att);
}
async function safeMail(fn: () => Promise<void>, id: string) {
  try { await fn(); await admin.from("booking_requests").update({ email_error: null }).eq("id", id); return null; }
  catch (e) { const m = String((e as Error).message || e).slice(0, 400); await admin.from("booking_requests").update({ email_error: m }).eq("id", id); return m; }
}

/* ---------------- notificações à equipa ---------------- */
async function notifyTeam(title: string, body: string, cfg: any) {
  const { data: ps } = await admin.from("profiles").select("id,role,status").eq("status", "ativo").eq("role", "admin");
  const rows = (ps || []).map((p: any) => ({ user_id: p.id, kind: "reuniao", title, body, url: "#/hoje" }));
  if (rows.length) await admin.from("notifications").insert(rows);
  if (cfg.notify_email) { try { await sendMail(cfg, [{ email: cfg.notify_email }], title, mailHtml(esc(title), [esc(body)], { href: `${APP}/#/hoje`, label: "Abrir na plataforma" })); } catch { /* opcional */ } }
}
async function logPush(id: string, entry: Record<string, unknown>) {
  const { data } = await admin.from("booking_requests").select("log").eq("id", id).single();
  const log = [...((data?.log as any[]) || []), { at: new Date().toISOString(), ...entry }].slice(-40);
  await admin.from("booking_requests").update({ log, updated_at: new Date().toISOString() }).eq("id", id);
}

/* ---------------- aceitar: Zoho + CRM + email ---------------- */
/* ---------------- evento do Zoho Calendar (título, hora, descrição, local, convidados) ---------------- */
async function evData(r: any, cfg: any, dealId: string | null, c: Cfg) {
    const info = [r.company && `Entidade: ${r.company}`, `Contacto: ${r.name}`, r.email && `Email: ${r.email}`, r.phone && `Telefone: ${r.phone}`, r.format && `Formato: ${r.format}`, r.format === "Videochamada" && linkOf(r, cfg) && `Videochamada: ${linkOf(r, cfg)}`, r.format === "Presencial" && placeOf(r, cfg) && `Local: ${placeOf(r, cfg)}`, r.topic && `Assunto: ${r.topic}`, r.message && `Mensagem: ${r.message}`, "", dealId ? `Oportunidade: ${APP}/#/oportunidade/${dealId}` : `${APP}/#/hoje`].filter((x) => x !== null && x !== undefined && x !== false).join(NL);
  const data: any = { title: `Reunião: ${r.name}${r.company ? ` · ${r.company}` : ""}`, dateandtime: { start: ymdUtc(Date.parse(r.starts_at)), end: ymdUtc(Date.parse(r.ends_at)), timezone: TZ }, description: info };
  const loc = r.format === "Presencial" ? placeOf(r, cfg) || null : r.format === "Videochamada" ? linkOf(r, cfg) || null : null;
  if (loc) data.location = loc;
  // os outros administradores entram como convidados: a reunião aparece (e ocupa) também no calendário deles
  try {
    const { data: adm } = await admin.from("profiles").select("email").eq("role", "admin").eq("status", "ativo");
    const { data: org } = c.connected_by ? await admin.from("profiles").select("email").eq("id", c.connected_by).maybeSingle() : { data: null as any };
    const orgMail = String(org?.email || "").toLowerCase();
    const att = (adm || []).map((p: any) => String(p.email || "").toLowerCase()).filter((e: string) => e && e !== orgMail);
    if (att.length) data.attendees = att.map((email: string) => ({ email, permission: 1, attendance: 1 }));
  } catch { /* segue sem convidados */ }
  if (r.source === "equipa" && r.topic) data.title = `${r.topic}${r.name ? ` · ${r.name}` : ""}${r.company ? ` (${r.company})` : ""}`;
  return data;
}
async function doAccept(r: any, cfg: any, by: string | null, mail: "aceite" | "link" | null = "aceite", status: "aceite" | "interno" = "aceite") {
  const c = await zcfg();
  let zoho_uid: string | null = r.zoho_uid, zoho_etag: string | null = r.zoho_etag, zoho_error: string | null = null, zoho_cal: string | null = null;
  let dealId: string | null = null;
  if (r.source === "equipa" && !r.deal_id) dealId = null; // reuniões da equipa só entram no CRM se forem ligadas a uma oportunidade
  else { try { const { data } = await admin.rpc("booking_attach_deal", { p_id: r.id }); dealId = data as any; } catch { /* segue */ } }
  if (c.refresh_token) {
    const data: any = await evData(r, cfg, dealId, c);
    try {
      if (zoho_uid) { await removeZoho(r); zoho_uid = null; zoho_etag = null; }
      zoho_cal = await meetingCal(c, cfg);
      const cal = encodeURIComponent(zoho_cal);
      const z = await zoho(c, "POST", `/calendars/${cal}/events`, data);
      const ev = Array.isArray(z.body?.events) ? z.body.events[0] : null;
      if (!z.ok || !ev?.uid) throw new Error(`Zoho (${z.status}): ${JSON.stringify(z.body).slice(0, 200)}`);
      zoho_uid = ev.uid; zoho_etag = String(ev.etag ?? "");
      busyCache = null;
    } catch (e) { zoho_error = String((e as Error).message || e).slice(0, 400); }
  } else zoho_error = "Zoho Calendar não está ligado.";
  await admin.from("booking_requests").update({ status, handled_by: by, handled_at: new Date().toISOString(), zoho_uid, zoho_etag, zoho_error, zoho_calendar_uid: zoho_cal, proposed_starts_at: null, proposed_ends_at: null }).eq("id", r.id);
  const { data: fresh } = await admin.from("booking_requests").select("*").eq("id", r.id).single();
  const mailErr = mail ? await safeMail(() => mailClient(mail, fresh, cfg), r.id) : null;
  return { zoho_error, email_error: mailErr, deal_id: dealId };
}
async function removeZoho(r: any) {
  if (!r.zoho_uid) return;
  try {
    const c = await zcfg(); if (!c.refresh_token) return;
    const cal = encodeURIComponent(r.zoho_calendar_uid || c.calendar_uid);
    let z = await zoho(c, "DELETE", `/calendars/${cal}/events/${zuid(r.zoho_uid)}`, undefined, r.zoho_etag ? { etag: String(r.zoho_etag) } : {});
    if (!z.ok && z.status !== 404) {
      const g = await zoho(c, "GET", `/calendars/${cal}/events/${zuid(r.zoho_uid)}`);
      const cur = Array.isArray(g.body?.events) ? g.body.events[0] : null;
      if (cur?.etag) z = await zoho(c, "DELETE", `/calendars/${cal}/events/${zuid(r.zoho_uid)}`, undefined, { etag: String(cur.etag) });
    }
    busyCache = null;
  } catch { /* ignora */ }
  await admin.from("booking_requests").update({ zoho_uid: null, zoho_etag: null }).eq("id", r.id);
}

// link de videochamada que já esteja no evento do Zoho (ex.: Zoho Meeting criado no próprio evento)
const MEET_RE = /https:\/\/(?:[a-z0-9-]+\.)*(?:meeting\.zoho\.(?:eu|com|in)|zoho\.(?:eu|com)\/meeting|meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|whereby\.com|meet\.jit\.si)[^\s"'<>\\)\]]*/i;
async function zohoEvent(r: any) {
  if (!r.zoho_uid) return null;
  const c = await zcfg(); if (!c.refresh_token) return null;
  const cal = encodeURIComponent(r.zoho_calendar_uid || c.calendar_uid);
  const g = await zoho(c, "GET", `/calendars/${cal}/events/${zuid(r.zoho_uid)}`);
  return { c, cal, ev: Array.isArray(g.body?.events) ? g.body.events[0] : null };
}
async function zohoEventLink(r: any) {
  try { const x = await zohoEvent(r); const m = x?.ev ? JSON.stringify(x.ev).replace(/\\\//g, "/").match(MEET_RE) : null; return m ? m[0] : null; } catch { return null; }
}
// põe o link (ou o local) no evento que já existe (sem o apagar: mantém o que a equipa lá acrescentou, como o Zoho Meeting)
async function zohoPutLink(r: any, link: string, label = "Videochamada") {
  try {
    const x = await zohoEvent(r);
    if (!x?.ev) return "Não encontrei o evento no Zoho Calendar.";
    if (JSON.stringify(x.ev).replace(/\\\//g, "/").includes(link)) return null;
    const ev = x.ev, desc = String(ev.description || "");
    const data: any = { title: ev.title, dateandtime: { start: ymdUtc(Date.parse(r.starts_at)), end: ymdUtc(Date.parse(r.ends_at)), timezone: TZ }, etag: ev.etag,
      location: link, description: desc.includes(link) ? desc : `${desc}${desc ? NL : ""}${label}: ${link}` };
    if (Array.isArray(ev.attendees) && ev.attendees.length) data.attendees = ev.attendees.map((a: any) => ({ email: a.email, permission: a.permission ?? 1, attendance: a.attendance ?? 1 }));
    const z = await zoho(x.c, "PUT", `/calendars/${x.cal}/events/${zuid(r.zoho_uid)}`, data);
    const nv = Array.isArray(z.body?.events) ? z.body.events[0] : null;
    if (!z.ok) return `Zoho (${z.status}): ${JSON.stringify(z.body).slice(0, 200)}`;
    if (nv?.etag) await admin.from("booking_requests").update({ zoho_etag: String(nv.etag) }).eq("id", r.id);
    busyCache = null;
    return null;
  } catch (e) { return String((e as Error).message || e).slice(0, 300); }
}

// atualiza o evento que já existe com os dados novos (hora, título, local, descrição), mantendo os convidados e o Zoho Meeting
async function zohoUpdate(r: any, cfg: any) {
  try {
    const x = await zohoEvent(r);
    if (!x?.ev) return "Não encontrei o evento no Zoho Calendar.";
    if (r.format === "Videochamada" && !r.video_link) { const m = JSON.stringify(x.ev).replace(/\\\//g, "/").match(MEET_RE); if (m) { r.video_link = m[0]; await admin.from("booking_requests").update({ video_link: m[0] }).eq("id", r.id); } }
    const data: any = { ...(await evData(r, cfg, r.deal_id, x.c)), etag: x.ev.etag };
    if (Array.isArray(x.ev.attendees) && x.ev.attendees.length) data.attendees = x.ev.attendees.map((a: any) => ({ email: a.email, permission: a.permission ?? 1, attendance: a.attendance ?? 1 }));
    const z = await zoho(x.c, "PUT", `/calendars/${x.cal}/events/${zuid(r.zoho_uid)}`, data);
    if (!z.ok) return `Zoho (${z.status}): ${JSON.stringify(z.body).slice(0, 200)}`;
    const nv = Array.isArray(z.body?.events) ? z.body.events[0] : null;
    await admin.from("booking_requests").update({ zoho_etag: nv?.etag ? String(nv.etag) : r.zoho_etag, zoho_error: null }).eq("id", r.id);
    busyCache = null;
    return null;
  } catch (e) { return String((e as Error).message || e).slice(0, 300); }
}

/* ---------------- pedidos ---------------- */
const clean = (v: unknown, n: number) => { const s = String(v ?? "").trim().slice(0, n); return s || null; };
const publicView = (r: any) => ({ status: r.status === "interno" ? "pendente" : r.status, name: r.name, email: r.email, company: r.company, topic: r.topic, format: r.format, video_link: r.status === "aceite" && r.format === "Videochamada" ? r.video_link || null : null, location: r.status === "aceite" && r.format === "Presencial" ? r.location || null : null, starts_at: r.starts_at, ends_at: r.ends_at, proposed_starts_at: r.proposed_starts_at, proposed_ends_at: r.proposed_ends_at, response_note: r.response_note, duration: Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 60000) });
async function byToken(t: string) {
  if (!/^[0-9a-f-]{36}$/i.test(String(t || ""))) throw new HttpError(404, "Pedido não encontrado.");
  const { data } = await admin.from("booking_requests").select("*").eq("token", t).maybeSingle();
  if (!data) throw new HttpError(404, "Pedido não encontrado.");
  return data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }
  const action = String(body.action || "");
  try {
    const cfg = await bcfg();
    const durations: number[] = (cfg.durations || [30]).map(Number).filter((n: number) => n >= 10 && n <= 240);
    const durOk = (n: unknown) => durations.includes(Number(n)) ? Number(n) : durations[0] || 30;

    /* ----- públicas ----- */
    if (action === "config") {
      return json({ enabled: cfg.enabled, title: cfg.title, intro: cfg.intro, durations, formats: cfg.formats || [], address: cfg.address || null, horizon_days: cfg.horizon_days });
    }
    if (action === "slots") {
      if (!cfg.enabled) return json({ days: [] });
      const { days } = await computeSlots(cfg, durOk(body.duration), { ignoreId: body.token ? (await byToken(body.token)).id : undefined });
      return json({ days, tz: TZ });
    }
    if (action === "request") {
      if (!cfg.enabled) throw new HttpError(400, "As marcações estão fechadas de momento. Escreva-nos para hello@areandbe.pt.");
      if (body.website) return json({ ok: true }); // armadilha anti-spam
      const name = clean(body.name, 150), email = (clean(body.email, 200) || "").toLowerCase();
      if (!name || name.length < 2) throw new HttpError(400, "Indique o seu nome.");
      if (!/^[^@\s]+@[^@\s]+[.][^@\s]+$/.test(email)) throw new HttpError(400, "O email não parece válido.");
      if (!body.consent) throw new HttpError(400, "Falta autorizar o contacto.");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date)) || !/^\d{2}:\d{2}$/.test(String(body.time))) throw new HttpError(400, "Escolha o dia e a hora.");
      const dur = durOk(body.duration), s = localMs(body.date, body.time);
      const since = new Date(Date.now() - 86400000).toISOString();
      const [{ count: nAll }, { count: nMe }] = await Promise.all([
        admin.from("booking_requests").select("id", { count: "exact", head: true }).gte("created_at", since),
        admin.from("booking_requests").select("id", { count: "exact", head: true }).gte("created_at", since).eq("email", email),
      ]);
      if ((nAll || 0) >= 60) throw new HttpError(429, "Muitos pedidos hoje. Escreva-nos para hello@areandbe.pt.");
      if ((nMe || 0) >= 4) throw new HttpError(429, "Já recebemos os seus pedidos. Respondemos-lhe em breve.");
      let old: any = null;
      if (body.replaces) { old = await byToken(body.replaces); }
      if (!(await slotFree(cfg, s, dur, { ignoreId: old?.id }))) throw new HttpError(409, "Esse horário acabou de ficar ocupado. Escolha outro, por favor.");
      const format = (cfg.formats || []).includes(body.format) ? body.format : null;
      const row = {
        name, email, phone: clean(body.phone, 40), company: clean(body.company, 200), topic: clean(body.topic, 200), format, message: clean(body.message, 3000),
        starts_at: new Date(s).toISOString(), ends_at: new Date(s + dur * 60000).toISOString(),
        source: clean(body.source, 60), campaign: clean(body.campaign, 150), utm: body.utm && typeof body.utm === "object" ? body.utm : null,
        deal_id: old?.deal_id || null, log: [{ at: new Date().toISOString(), what: "pedido", by: "cliente" }],
      };
      const { data: r, error } = await admin.from("booking_requests").insert(row).select().single();
      if (error) throw error;
      if (old && ["pendente", "interno", "proposto", "aceite", "recusado"].includes(old.status)) {
        await removeZoho(old);
        await admin.from("booking_requests").update({ status: "cancelado", response_note: "Substituído por um novo pedido do cliente." }).eq("id", old.id);
      }
      if (!r.deal_id) {
        const { data: d } = await admin.from("deals").select("id").ilike("client_email", email).not("stage", "in", "(adjudicado,recusado)").order("updated_at", { ascending: false }).limit(1).maybeSingle();
        if (d) await admin.from("booking_requests").update({ deal_id: d.id }).eq("id", r.id);
      }
      await notifyTeam(old ? "Pedido de reunião alterado" : "Novo pedido de reunião", `${name}${row.company ? ` (${row.company})` : ""} · ${longDate(s)} · ${dur} min — aceitar, recusar ou sugerir outro horário`, cfg);
      await safeMail(() => mailClient("recebido", r, cfg), r.id);
      return json({ ok: true, token: r.token });
    }
    if (action === "view") { const r = await byToken(body.token); return json(publicView(r)); }
    if (action === "client_accept") {
      const r = await byToken(body.token);
      if (r.status === "aceite" || r.status === "interno") return json({ ok: true, ...publicView(r) });
      if (r.status !== "proposto" || !r.proposed_starts_at) throw new HttpError(400, "Este pedido já não tem um horário por confirmar.");
      if (Date.parse(r.proposed_starts_at) < Date.now()) throw new HttpError(400, "Este horário já passou. Escolha outro, por favor.");
      await admin.from("booking_requests").update({ starts_at: r.proposed_starts_at, ends_at: r.proposed_ends_at }).eq("id", r.id);
      const fresh = { ...r, starts_at: r.proposed_starts_at, ends_at: r.proposed_ends_at };
      // videochamada ainda sem link: fica só para a equipa até alguém pôr o link e confirmar
      const needLink = fresh.format === "Videochamada" && !linkOf(fresh, cfg);
      await doAccept(fresh, cfg, null, needLink ? null : "aceite", needLink ? "interno" : "aceite");
      await logPush(r.id, { what: "cliente confirmou o horário proposto", by: "cliente" });
      await notifyTeam(needLink ? "Cliente aceitou o horário: falta o link" : "Reunião confirmada pelo cliente", `${r.name}${r.company ? ` (${r.company})` : ""} aceitou ${longDate(Date.parse(fresh.starts_at))}. ${needLink ? "Já está no Zoho Calendar: cria o link da videochamada e confirma ao cliente." : "Já está no Zoho Calendar."}`, cfg);
      const { data: f2 } = await admin.from("booking_requests").select("*").eq("id", r.id).single();
      return json({ ok: true, ...publicView(f2) });
    }
    if (action === "client_cancel") {
      const r = await byToken(body.token);
      if (["cancelado", "recusado"].includes(r.status)) return json({ ok: true, ...publicView(r) });
      await removeZoho(r);
      await admin.from("booking_requests").update({ status: "cancelado", response_note: null }).eq("id", r.id);
      await logPush(r.id, { what: "cancelado pelo cliente", by: "cliente" });
      await notifyTeam("Reunião cancelada pelo cliente", `${r.name}${r.company ? ` (${r.company})` : ""} cancelou ${longDate(Date.parse(r.starts_at))}.`, cfg);
      const { data: f2 } = await admin.from("booking_requests").select("*").eq("id", r.id).single();
      return json({ ok: true, ...publicView(f2) });
    }

    /* ----- interna ----- */
    if (action === "probe") {
      const c = await zcfg();
      if (req.headers.get("x-zoho-secret") !== c.hook_secret) throw new HttpError(401, "Sem acesso.");
      const today = localParts(Date.now()).date;
      const cals = await zCalendars(c);
      const busy = await zohoBusy(today, addDays(today, Number(body.days) || 14), cfg);
      const s = await computeSlots(cfg, durOk(body.duration));
      return json({ calendars: cals, meeting: await meetingCal(c, cfg), busy: busy.slice(0, 30).map((b) => ({ s: new Date(b.s).toISOString(), e: new Date(b.e).toISOString(), allday: b.allday })), slots: s.days.slice(0, 5), zoho_error: s.zoho_error });
    }

    if (action === "selftest") {
      const c = await zcfg();
      if (req.headers.get("x-zoho-secret") !== c.hook_secret) throw new HttpError(401, "Sem acesso.");
      const out: Record<string, unknown> = {};
      const cal = await meetingCal(c, cfg); out.calendar = cal;
      const s = localMs(addDays(localParts(Date.now()).date, 200), "07:00");
      const z = await zoho(c, "POST", `/calendars/${encodeURIComponent(cal)}/events`, { title: "Teste da página de marcação (apagar)", dateandtime: { start: ymdUtc(s), end: ymdUtc(s + 1800000), timezone: TZ } });
      const ev = Array.isArray(z.body?.events) ? z.body.events[0] : null;
      out.create = { status: z.status, uid: ev?.uid, start: ev?.dateandtime?.start, body: ev ? undefined : JSON.stringify(z.body).slice(0, 300) };
      if (ev?.uid) { const d = await zoho(c, "DELETE", `/calendars/${encodeURIComponent(cal)}/events/${zuid(ev.uid)}`, undefined, { etag: String(ev.etag) }); out.delete = d.status; }
      if (body.email) { try { await sendMail(cfg, [{ email: String(body.email) }], "Teste · página de marcação Are&Be", mailHtml("Os emails da página de marcação estão a funcionar", ["É assim que os clientes recebem a confirmação dos pedidos de reunião."])); out.mail = "ok"; } catch (e) { out.mail = String((e as Error).message); } }
      return json(out);
    }

    /* ----- equipa ----- */
    const auth = req.headers.get("authorization") || "";
    const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
    if (!u?.user) throw new HttpError(401, "Sessão inválida.");
    const { data: prof } = await admin.from("profiles").select("role,status,full_name").eq("id", u.user.id).maybeSingle();
    if (prof?.status !== "ativo") throw new HttpError(403, "Sem acesso.");
    const who = prof?.full_name || "equipa";

    if (action === "staff_slots") {
      const r = body.id ? (await admin.from("booking_requests").select("*").eq("id", body.id).single()).data : null;
      const dur = Number(body.duration) || (r ? Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 60000) : durations[0]);
      const out = await computeSlots(cfg, dur, { ignoreId: r?.id, staff: true });
      return json(out);
    }
    if (action === "calendars") {
      const c = await zcfg();
      if (!c.refresh_token) return json({ connected: false, calendars: [] });
      const list = await zCalendars(c);
      return json({ connected: true, calendars: list, meeting: await meetingCal(c, cfg) });
    }
    if (action === "test_email") {
      if (prof?.role !== "admin") throw new HttpError(403, "Só administradores.");
      await sendMail(cfg, [{ email: u.user.email! }], "Teste · página de marcação", mailHtml("Os emails da página de marcação estão a funcionar", ["É assim que os clientes recebem a confirmação dos pedidos de reunião."]));
      return json({ ok: true });
    }
    // dados de uma reunião escritos pela equipa (criar ou editar)
    const staffFields = async (b: any, cur: any = {}) => {
      const out: any = {};
      if (b.name !== undefined) { const n = clean(b.name, 150); if (!n) throw new HttpError(400, "Falta o nome (com quem é a reunião)."); out.name = n; }
      if (b.email !== undefined) { const e = (clean(b.email, 200) || "").toLowerCase(); if (e && !/^[^@\s]+@[^@\s]+[.][^@\s]+$/.test(e)) throw new HttpError(400, "O email não parece válido."); out.email = e || null; }
      for (const [k, n] of [["phone", 40], ["company", 200], ["topic", 200], ["message", 3000]] as [string, number][]) if (b[k] !== undefined) out[k] = clean(b[k], n);
      if (b.format !== undefined) out.format = b.format && ([...(cfg.formats || []), "Videochamada", "Chamada telefónica", "Presencial"]).includes(b.format) ? b.format : null;
      if (b.location !== undefined) out.location = clean(b.location, 300);
      if (b.video_link !== undefined) out.video_link = okLink(b.video_link);
      if (b.deal_id !== undefined) {
        if (!b.deal_id) out.deal_id = null;
        else { const { data: d } = await admin.from("deals").select("id").eq("id", b.deal_id).maybeSingle(); if (!d) throw new HttpError(400, "Oportunidade não encontrada."); out.deal_id = d.id; }
      }
      if (b.date !== undefined || b.time !== undefined || b.duration !== undefined) {
        const cp = cur.starts_at ? localParts(Date.parse(cur.starts_at)) : null;
        const date = String(b.date ?? cp?.date ?? ""), time = String(b.time ?? cp?.time ?? "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new HttpError(400, "Indica o dia e a hora.");
        const dur = Math.min(480, Math.max(10, Number(b.duration) || (cur.starts_at ? Math.round((Date.parse(cur.ends_at) - Date.parse(cur.starts_at)) / 60000) : 30)));
        const st = localMs(date, time);
        out.starts_at = new Date(st).toISOString(); out.ends_at = new Date(st + dur * 60000).toISOString();
      }
      return out;
    };
    if (action === "create") {
      const f = await staffFields({ name: body.name ?? "", email: body.email ?? "", phone: body.phone, company: body.company, topic: body.topic, message: body.message, format: body.format ?? null, location: body.location, video_link: body.video_link, deal_id: body.deal_id ?? null, date: body.date, time: body.time, duration: body.duration });
      const notify = !!body.notify && !!f.email;
      if (notify && f.format === "Videochamada" && !linkOf(f, cfg)) throw new HttpError(400, "Para avisar o cliente, falta o link da videochamada (ou tira o aviso e envia depois).");
      if (notify && f.format === "Presencial" && !placeOf(f, cfg)) throw new HttpError(400, "Para avisar o cliente, falta o local.");
      const { data: r0, error } = await admin.from("booking_requests").insert({ ...f, status: "pendente", source: "equipa", log: [{ at: new Date().toISOString(), what: "marcada pela equipa", by: who }] }).select().single();
      if (error) throw error;
      const res = await doAccept(r0, cfg, u.user.id, notify ? "aceite" : null, "aceite");
      return json({ ok: true, id: r0.id, ...res });
    }
    const { data: r } = await admin.from("booking_requests").select("*").eq("id", body.id).maybeSingle();
    if (!r) throw new HttpError(404, "Pedido não encontrado.");
    if (action === "edit") {
      if (["cancelado", "recusado"].includes(r.status)) throw new HttpError(400, "Esta reunião já foi cancelada ou recusada.");
      const f = await staffFields(body.fields || {}, r);
      const fresh = { ...r, ...f };
      const changed = Object.keys(f).filter((k) => JSON.stringify(f[k] ?? null) !== JSON.stringify(r[k] ?? null));
      if (!changed.length) return json({ ok: true, changed: [] });
      await admin.from("booking_requests").update({ ...f, updated_at: new Date().toISOString() }).eq("id", r.id);
      let zoho_error: string | null = null, email_error: string | null = null;
      if (["aceite", "interno"].includes(r.status)) {
        // já está no Zoho Calendar: atualiza o evento (ou volta a criá-lo, se não existir)
        zoho_error = r.zoho_uid ? await zohoUpdate(fresh, cfg) : null;
        if (!r.zoho_uid || zoho_error === "Não encontrei o evento no Zoho Calendar.") {
          const x = await doAccept({ ...fresh, zoho_uid: null }, cfg, r.handled_by || u.user.id, null, r.status);
          zoho_error = x.zoho_error;
        }
        if (zoho_error) await admin.from("booking_requests").update({ zoho_error }).eq("id", r.id);
        const big = changed.some((k) => ["starts_at", "ends_at", "format", "location", "video_link"].includes(k));
        if (body.notify && r.status === "aceite" && big && fresh.email && Date.parse(fresh.ends_at) > Date.now()) {
          const { data: f2 } = await admin.from("booking_requests").select("*").eq("id", r.id).single();
          email_error = await safeMail(() => mailClient("aceite", f2, cfg), r.id);
        }
      }
      const LBL: Record<string, string> = { name: "nome", email: "email", phone: "telefone", company: "entidade", topic: "assunto", message: "notas", format: "formato", location: "local", video_link: "link", deal_id: "oportunidade", starts_at: "hora", ends_at: "duração" };
      await logPush(r.id, { what: "editada: " + [...new Set(changed.map((k) => LBL[k] || k))].join(", "), by: who });
      return json({ ok: true, changed, zoho_error, email_error });
    }
    const note = clean(body.note, 1000);

    if (action === "accept") {
      if (r.status === "aceite" || r.status === "interno") return json({ ok: true });
      const video_link = body.video_link === undefined ? r.video_link : okLink(body.video_link);
      const format = body.format && (cfg.formats || []).includes(body.format) ? body.format : r.format;
      const location = body.location === undefined ? r.location : clean(body.location, 300);
      // internal: fica aceite só para a equipa (vai para o Zoho Calendar, o cliente ainda não recebe nada)
      const internal = !!body.internal;
      if (!internal && format === "Presencial" && !placeOf({ location }, cfg)) throw new HttpError(400, "Falta o local da reunião.");
      await admin.from("booking_requests").update({ ...(note ? { response_note: note } : {}), video_link, format, location }).eq("id", r.id);
      const res = await doAccept({ ...r, response_note: note, video_link, format, location }, cfg, u.user.id, internal ? null : "aceite", internal ? "interno" : "aceite");
      await logPush(r.id, { what: internal ? "aceite pela equipa (falta confirmar ao cliente)" : "aceite", by: who });
      return json({ ok: true, internal, ...res });
    }
    if (action === "event_link") {
      return json({ video_link: r.video_link || (await zohoEventLink(r)) || null });
    }
    if (action === "confirm") {
      if (r.status !== "interno") throw new HttpError(400, "Esta reunião já não está à espera de confirmação.");
      if (Date.parse(r.ends_at) < Date.now()) throw new HttpError(400, "Esta reunião já passou.");
      const format = body.format && (cfg.formats || []).includes(body.format) ? body.format : r.format;
      const location = body.location === undefined ? r.location : clean(body.location, 300);
      let video_link = body.video_link === undefined ? r.video_link : okLink(body.video_link);
      if (format === "Videochamada" && !video_link && !cfg.video_link) video_link = await zohoEventLink(r);
      if (format === "Videochamada" && !linkOf({ video_link }, cfg)) throw new HttpError(400, "Falta o link da videochamada.");
      if (format === "Presencial" && !placeOf({ location }, cfg)) throw new HttpError(400, "Falta o local da reunião.");
      const response_note = note || r.response_note || null;
      await admin.from("booking_requests").update({ video_link, response_note, format, location }).eq("id", r.id);
      const fresh = { ...r, video_link, response_note, format, location };
      let res: any;
      if (r.zoho_uid) {
        // o evento já existe (e pode ter o Zoho Meeting que a equipa criou): atualiza-o em vez de o recriar
        const zoho_error = format === "Videochamada" ? await zohoPutLink(fresh, linkOf(fresh, cfg)) : format === "Presencial" ? await zohoPutLink(fresh, placeOf(fresh, cfg), "Local") : null;
        await admin.from("booking_requests").update({ status: "aceite", handled_at: new Date().toISOString(), ...(zoho_error ? { zoho_error } : {}) }).eq("id", r.id);
        const { data: f2 } = await admin.from("booking_requests").select("*").eq("id", r.id).single();
        res = { zoho_error, email_error: await safeMail(() => mailClient("aceite", f2, cfg), r.id) };
      } else res = await doAccept(fresh, cfg, r.handled_by || u.user.id, "aceite", "aceite");
      await logPush(r.id, { what: "confirmado ao cliente", by: who });
      return json({ ok: true, ...res });
    }
    if (action === "set_link") {
      const video_link = okLink(body.video_link);
      await admin.from("booking_requests").update({ video_link }).eq("id", r.id);
      await logPush(r.id, { what: video_link ? "link da videochamada atualizado" : "link da videochamada retirado", by: who });
      // reunião já aceite: atualiza o evento no Zoho Calendar e (se pedido) envia o link ao cliente
      if (r.status === "interno" && video_link) {
        const zoho_error = await zohoPutLink({ ...r, video_link }, video_link);
        return json({ ok: true, zoho_error });
      }
      if (r.status === "aceite" && Date.parse(r.ends_at) > Date.now()) {
        const res = await doAccept({ ...r, video_link }, cfg, r.handled_by || u.user.id, body.notify === false || !video_link ? null : "link");
        return json({ ok: true, ...res });
      }
      return json({ ok: true });
    }
    if (action === "decline") {
      await removeZoho(r);
      await admin.from("booking_requests").update({ status: "recusado", response_note: note, handled_by: u.user.id, handled_at: new Date().toISOString() }).eq("id", r.id);
      await logPush(r.id, { what: "recusado", by: who });
      const mailErr = body.notify === false ? null : await safeMail(() => mailClient("recusado", { ...r, response_note: note }, cfg), r.id);
      return json({ ok: true, email_error: mailErr });
    }
    if (action === "propose") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date)) || !/^\d{2}:\d{2}$/.test(String(body.time))) throw new HttpError(400, "Escolhe o dia e a hora.");
      const dur = Number(body.duration) || Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 60000);
      const s = localMs(body.date, body.time);
      if (s < Date.now()) throw new HttpError(400, "Esse horário já passou.");
      await removeZoho(r);
      const patch = { status: "proposto", proposed_starts_at: new Date(s).toISOString(), proposed_ends_at: new Date(s + dur * 60000).toISOString(), response_note: note, handled_by: u.user.id, handled_at: new Date().toISOString() };
      await admin.from("booking_requests").update(patch).eq("id", r.id);
      await logPush(r.id, { what: `proposto ${body.date} ${body.time}`, by: who });
      const mailErr = await safeMail(() => mailClient("proposto", { ...r, ...patch }, cfg), r.id);
      return json({ ok: true, email_error: mailErr });
    }
    if (action === "cancel") {
      await removeZoho(r);
      await admin.from("booking_requests").update({ status: "cancelado", response_note: note, handled_by: u.user.id, handled_at: new Date().toISOString() }).eq("id", r.id);
      await logPush(r.id, { what: "cancelado", by: who });
      const mailErr = body.notify === false ? null : await safeMail(() => mailClient("cancelado", { ...r, response_note: note }, cfg), r.id);
      return json({ ok: true, email_error: mailErr });
    }
    throw new HttpError(400, "Ação desconhecida.");
  } catch (e) {
    const st = e instanceof HttpError ? e.status : 500;
    const m = e instanceof HttpError ? e.message : "Erro inesperado. Tente novamente ou escreva para hello@areandbe.pt.";
    if (!(e instanceof HttpError)) console.log("erro", String((e as Error)?.message || e));
    return json({ error: m }, st);
  }
});
