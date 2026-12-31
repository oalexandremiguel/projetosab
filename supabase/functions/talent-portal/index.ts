// Are&Be · Plataforma interna — Portal do Talento (artistas e criadores), link privado talento.html?t=<catalog_items.upload_token>
// Os dados do painel e as respostas simples vêm de RPCs (talent_portal, talent_respond, talent_unavail_*, talent_set_ical, talent_doc_accept).
// Esta função trata do que precisa de ficheiros ou de rede:
//   GET  ?feed=<feed_token>            → calendário iCal com as datas Are&Be do talento (para subscrever no calendário dele)
//   GET  ?t=<token>&doc=<id>           → abre o ficheiro de um documento (link temporário)
//   POST multipart t, op=fatura        → pay_id + file: fatura de um pagamento (fica nos ficheiros do projeto)
//   POST multipart t, op=rascunho      → item_id + file[] e/ou link + note: rascunho de uma peça para aprovação
//   POST multipart t, op=estatisticas  → item_id + métricas + capturas: estatísticas de uma peça (ficam por aprovar, como as do media kit)
//   POST json { key, action:'sync', talent_id? } → lê os calendários iCal ligados e guarda só os blocos ocupados (sem títulos)
//   POST json { key, action:'mail', kind:'opcao'|'fatura'|'estatisticas'|'nova', to, name, ... } → email ao talento (Brevo)
// Chamadas internas (sync/mail) só com a chave de app_secrets 'mail_draft_key' (via zm_call).
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TZ = "Europe/Lisbon";
const SITE = "https://projetosab.areandbe.pt";
const SENDER = { email: "alexandre.miguel@areandbe.pt", name: "Alexandre Miguel · Are&Be" };
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const first = (n: string) => esc(String(n || "").trim().split(/\s+/)[0]);
const longDate = (d: string) => { try { return new Date(d + "T12:00:00Z").toLocaleDateString("pt-PT", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }); } catch { return d; } };
const eur = (n: unknown) => (Number(n) || 0).toLocaleString("pt-PT", { style: "currency", currency: "EUR" });

function safeName(name: string) {
  const base = name.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-");
  return base.slice(-120) || "ficheiro";
}
const extOf = (f: File) => { const m = (f.name || "").match(/[.]([a-zA-Z0-9]{2,5})$/); if (m) return m[1].toLowerCase(); return f.type.includes("png") ? "png" : f.type.includes("webp") ? "webp" : "jpg"; };
const int = (v: FormDataEntryValue | null) => { const s = String(v ?? "").replace(/[\s.]/g, "").replace(",", "."); if (!s) return null; const n = Math.round(Number(s)); return Number.isFinite(n) && n >= 0 && n < 2e9 ? n : null; };

/* ---------- datas e fusos ---------- */
// desvio (minutos) de Lisboa em relação a UTC num instante
function tzOffset(ms: number, tz = TZ) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms));
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return (Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - ms) / 60000;
}
// hora local (num fuso) → instante UTC
function localToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz = TZ) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let off = 0; try { off = tzOffset(guess, tz); } catch { off = tzOffset(guess); }
  let t = guess - off * 60000;
  try { const off2 = tzOffset(t, tz); if (off2 !== off) t = guess - off2 * 60000; } catch { /* fuso desconhecido */ }
  return t;
}
const lisbonParts = (ms: number) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)?.value || "00";
  return { d: `${g("year")}-${g("month")}-${g("day")}`, t: `${g("hour")}:${g("minute")}` };
};
const icsStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/[.][0-9]{3}/, "");

/* ---------- leitura de calendários iCal (só ocupado/livre) ---------- */
type Busy = { d: string; t: string };
function parseIcs(text: string, fromMs: number, toMs: number): Busy[] {
  const lines = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const out = new Map<string, Busy>();
  let ev: Record<string, { v: string; p: string }[]> | null = null;
  const add = (k: string, v: string, p: string) => { if (!ev) return; (ev[k] ||= []).push({ v, p }); };
  const parseDT = (v: string, p: string): { ms: number; allDay: boolean } | null => {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/); if (!m) return null;
    const [, y, mo, d, h, mi, s, z] = m;
    if (!h || /VALUE=DATE(?!-)/.test(p)) return { ms: Date.UTC(+y, +mo - 1, +d), allDay: true };
    if (z) return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), allDay: false };
    const tz = (p.match(/TZID=([^;:]+)/) || [])[1]?.replace(/^"|"$/g, "") || TZ;
    return { ms: localToUtc(+y, +mo, +d, +h, +mi, +s, tz), allDay: false };
  };
  const push = (start: number, end: number, allDay: boolean) => {
    if (end <= fromMs || start >= toMs) return;
    if (allDay) {
      for (let t = start; t < end && out.size < 1500; t += 86400000) {
        const d = new Date(t).toISOString().slice(0, 10); const k = d + "|";
        if (t + 86400000 > fromMs && t < toMs) out.set(k, { d, t: "" });
      }
      return;
    }
    const a = lisbonParts(start), b = lisbonParts(Math.max(start, end - 60000));
    if (a.d === b.d) { const k = `${a.d}|${a.t}`; out.set(k, { d: a.d, t: `${a.t}–${lisbonParts(end).t}` }); }
    else {
      // vários dias: o primeiro dia a partir da hora de início, os do meio inteiros, o último até à hora de fim
      out.set(`${a.d}|${a.t}`, { d: a.d, t: `desde as ${a.t}` });
      let t = Date.UTC(+a.d.slice(0, 4), +a.d.slice(5, 7) - 1, +a.d.slice(8, 10)) + 86400000;
      while (out.size < 1500) {
        const d = new Date(t).toISOString().slice(0, 10); if (d >= b.d) break;
        out.set(d + "|", { d, t: "" }); t += 86400000;
      }
      out.set(`${b.d}|-${lisbonParts(end).t}`, { d: b.d, t: `até às ${lisbonParts(end).t}` });
    }
  };
  const WD: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  for (const raw of lines) {
    if (raw === "BEGIN:VEVENT") { ev = {}; continue; }
    if (raw === "END:VEVENT") {
      const e = ev; ev = null; if (!e) continue;
      if ((e.STATUS?.[0]?.v || "").toUpperCase() === "CANCELLED") continue;
      if ((e.TRANSP?.[0]?.v || "").toUpperCase() === "TRANSPARENT") continue;
      if (e["RECURRENCE-ID"]) { // exceção de um evento repetido: trata como evento normal
      }
      const ds = e.DTSTART?.[0] && parseDT(e.DTSTART[0].v, e.DTSTART[0].p); if (!ds) continue;
      let de = e.DTEND?.[0] && parseDT(e.DTEND[0].v, e.DTEND[0].p);
      if (!de) {
        const dur = (e.DURATION?.[0]?.v || "").match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
        const ms = dur ? ((+(dur[1] || 0) * 7 + +(dur[2] || 0)) * 86400 + +(dur[3] || 0) * 3600 + +(dur[4] || 0) * 60) * 1000 : (ds.allDay ? 86400000 : 3600000);
        de = { ms: ds.ms + ms, allDay: ds.allDay };
      }
      const len = Math.max(0, de.ms - ds.ms) || (ds.allDay ? 86400000 : 3600000);
      const ex = new Set((e.EXDATE || []).flatMap((x) => x.v.split(",").map((v) => parseDT(v, x.p)?.ms)).filter(Boolean) as number[]);
      const rr = e.RRULE?.[0]?.v;
      if (!rr) { push(ds.ms, ds.ms + len, ds.allDay); continue; }
      const R: Record<string, string> = Object.fromEntries(rr.split(";").map((kv) => kv.split("=") as [string, string]));
      const freq = R.FREQ, interval = Math.max(1, +(R.INTERVAL || 1)), count = R.COUNT ? +R.COUNT : Infinity;
      const until = R.UNTIL ? (parseDT(R.UNTIL, "")?.ms ?? Infinity) : Infinity;
      const byday = (R.BYDAY || "").split(",").map((x) => WD[x.slice(-2)]).filter((x) => x != null);
      let n = 0; const step = 86400000;
      if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) { push(ds.ms, ds.ms + len, ds.allDay); continue; }
      // percorre dia a dia (até 2 anos) e aceita as ocorrências da regra
      const d0 = new Date(ds.ms), startDay = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate());
      const tod = ds.ms - startDay;
      for (let day = startDay, i = 0; i < 800 && n < count; day += step, i++) {
        const t = day + tod; if (t > until || t >= toMs) break;
        const dd = new Date(day), dDays = Math.round((day - startDay) / step);
        let ok = false;
        if (freq === "DAILY") ok = dDays % interval === 0;
        else if (freq === "WEEKLY") ok = Math.floor(dDays / 7) % interval === 0 && (byday.length ? byday.includes(dd.getUTCDay()) : dd.getUTCDay() === d0.getUTCDay());
        else if (freq === "MONTHLY") ok = dd.getUTCDate() === d0.getUTCDate() && ((dd.getUTCFullYear() - d0.getUTCFullYear()) * 12 + dd.getUTCMonth() - d0.getUTCMonth()) % interval === 0;
        else if (freq === "YEARLY") ok = dd.getUTCDate() === d0.getUTCDate() && dd.getUTCMonth() === d0.getUTCMonth() && (dd.getUTCFullYear() - d0.getUTCFullYear()) % interval === 0;
        if (!ok) continue;
        n++;
        if ([...ex].some((x) => Math.abs(x - t) < 3600000 || (ds.allDay && x === day))) continue;
        push(t, t + len, ds.allDay);
      }
      continue;
    }
    if (!ev) continue;
    const i = raw.indexOf(":"); if (i < 0) continue;
    const head = raw.slice(0, i), val = raw.slice(i + 1);
    const [name, ...params] = head.split(";");
    if (["DTSTART", "DTEND", "DURATION", "RRULE", "EXDATE", "STATUS", "TRANSP", "RECURRENCE-ID"].includes(name.toUpperCase())) add(name.toUpperCase(), val.trim(), params.join(";"));
  }
  return [...out.values()].sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t)).slice(0, 1000);
}

async function syncOne(admin: any, c: { id: string; ical_url: string }) {
  try {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(c.ical_url.replace(/^webcals?:/i, "https:"), { signal: ctl.signal, headers: { "User-Agent": "AreBe-Portal/1.0" } });
    clearTimeout(tm);
    if (!r.ok) throw new Error(r.status === 404 ? "O calendário não foi encontrado (o endereço mudou?)." : `O calendário respondeu com erro ${r.status}.`);
    const text = await r.text();
    if (!/BEGIN:VCALENDAR/.test(text)) throw new Error("Este endereço não é um calendário iCal.");
    const now = Date.now();
    const busy = parseIcs(text, now - 86400000, now + 365 * 86400000);
    await admin.from("catalog_items").update({ ical_busy: busy, ical_synced_at: new Date().toISOString(), ical_error: null }).eq("id", c.id);
    return { id: c.id, n: busy.length };
  } catch (e) {
    const msg = (e as Error).name === "AbortError" ? "O calendário demorou demasiado a responder." : String((e as Error).message || e).slice(0, 200);
    await admin.from("catalog_items").update({ ical_error: msg, ical_synced_at: new Date().toISOString() }).eq("id", c.id);
    return { id: c.id, error: msg };
  }
}

/* ---------- feed iCal com as datas Are&Be ---------- */
async function feed(admin: any, token: string) {
  const { data: c } = await admin.from("catalog_items").select("id,name,upload_enabled,deleted_at").eq("feed_token", token).maybeSingle();
  if (!c || !c.upload_enabled || c.deleted_at) return new Response("Calendário indisponível.", { status: 404, headers: CORS });
  const { data: pts } = await admin.from("project_talents").select("id,role,status,project_id,projects(name,location,deleted_at,status)").eq("talent_id", c.id).is("deleted_at", null).in("status", ["proposta", "opcao", "confirmada"]);
  const esc2 = (s: unknown) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const fold = (l: string) => { const out: string[] = []; let s = l; while (s.length > 74) { out.push(s.slice(0, 74)); s = " " + s.slice(74); } out.push(s); return out.join("\r\n"); };
  const L: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Are&Be//Portal do Talento//PT", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${esc2("Are&Be · " + c.name)}`, "X-WR-TIMEZONE:Europe/Lisbon", "REFRESH-INTERVAL;VALUE=DURATION:PT2H", "X-PUBLISHED-TTL:PT2H"];
  const stamp = icsStamp(Date.now());
  for (const pt of pts || []) {
    const p = pt.projects; if (!p || p.deleted_at || p.status === "cancelado") continue;
    const pre = pt.status === "confirmada" ? "" : pt.status === "opcao" ? "Opção · " : "Proposta · ";
    { // datas do projeto (atuação e conteúdos)
      const { data: days } = await admin.rpc("talent_dates", { p_project: pt.project_id });
      for (const d of days || []) {
        if (["cancelada", "adiada"].includes(d.status)) continue;
        const uid = `${pt.id}-${d.d}@areandbe.pt`;
        const where = [d.venue, d.address].filter(Boolean).join(", ") || p.location || "";
        L.push("BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${stamp}`);
        if (d.start_time) {
          const [y, mo, dd] = d.d.split("-").map(Number); const [h, mi] = String(d.start_time).split(":").map(Number);
          const s = localToUtc(y, mo, dd, h, mi, 0);
          let e = s + 2 * 3600000;
          if (d.end_time) { const [h2, m2] = String(d.end_time).split(":").map(Number); e = localToUtc(y, mo, dd, h2, m2, 0); if (e <= s) e += 86400000; }
          L.push(`DTSTART:${icsStamp(s)}`, `DTEND:${icsStamp(e)}`);
        } else {
          const n = new Date(d.d + "T00:00:00Z"); const nx = new Date(n.getTime() + 86400000).toISOString().slice(0, 10);
          L.push(`DTSTART;VALUE=DATE:${d.d.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${nx.replace(/-/g, "")}`);
        }
        L.push(fold(`SUMMARY:${esc2(pre + p.name + (d.label ? " · " + d.label : ""))}`));
        if (where) L.push(fold(`LOCATION:${esc2(where)}`));
        L.push(fold(`DESCRIPTION:${esc2("Datas Are&Be. Detalhes no teu portal.")}`), `STATUS:${pt.status === "confirmada" ? "CONFIRMED" : "TENTATIVE"}`, "END:VEVENT");
      }
    }
    if (pt.role === "conteudo") {
      const { data: items } = await admin.from("campaign_items").select("id,title,item_date,platform,format,status").eq("project_id", pt.project_id).eq("creator_id", c.id).eq("kind", "conteudo").neq("status", "cancelado").not("item_date", "is", null);
      for (const it of items || []) {
        const nx = new Date(new Date(it.item_date + "T00:00:00Z").getTime() + 86400000).toISOString().slice(0, 10);
        L.push("BEGIN:VEVENT", `UID:${it.id}@areandbe.pt`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${it.item_date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${nx.replace(/-/g, "")}`,
          fold(`SUMMARY:${esc2("Publicar · " + it.title + (it.platform ? " (" + [it.platform, it.format].filter(Boolean).join(" ") + ")" : ""))}`),
          fold(`DESCRIPTION:${esc2(p.name + ". Detalhes no teu portal.")}`), "TRANSP:TRANSPARENT", "END:VEVENT");
      }
    }
  }
  L.push("END:VCALENDAR");
  return new Response(L.join("\r\n") + "\r\n", { headers: { ...CORS, "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-cache" } });
}

/* ---------- emails ao talento ---------- */
async function mail(admin: any, b: any) {
  const to = String(b.to || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({ error: "email inválido" }, 400);
  const key = Deno.env.get("BREVO_API_KEY"); if (!key) return json({ error: "Falta a chave do Brevo." }, 500);
  const { data: me } = await admin.from("profiles").select("mail_signature").ilike("email", SENDER.email).maybeSingle();
  const P = (t: string) => `<p style="margin:0 0 12px">${t}</p>`;
  const btn = (l: string, t: string) => P(`<a href="${esc(l)}" style="color:#00285A;font-weight:bold">${t}</a>`);
  let subject = "", body = P(`Olá ${first(b.name)},`);
  if (b.kind === "opcao") {
    subject = `A tua opção expira em 2 dias · ${String(b.title || "").slice(0, 80)}`;
    body += P(`Temos uma opção contigo para <b>${esc(b.title)}</b> que expira a <b>${esc(longDate(String(b.date)))}</b>. Consegues confirmar ou recusar até lá?`) + btn(b.link, "Responder no teu portal");
  } else if (b.kind === "fatura") {
    subject = `Fatura em falta · ${String(b.title || "").slice(0, 80)}`;
    body += P(`Ainda não recebemos a tua fatura de <b>${esc(b.title)}</b>${b.amount ? ` (${esc(eur(b.amount))})` : ""}. No teu portal tens o valor, os nossos dados de faturação e o sítio para a anexar.`) + btn(b.link, "Anexar a fatura");
  } else if (b.kind === "estatisticas") {
    subject = `Estatísticas · ${String(b.title || "").slice(0, 80)}`;
    body += P(`Já passou uma semana desde a publicação de <b>${esc(b.title)}</b>${b.project ? ` (${esc(b.project)})` : ""}. Podes enviar-nos as estatísticas (alcance, visualizações, guardados, cliques) e as capturas de ecrã?`) + btn(b.link, "Enviar as estatísticas");
  } else if (b.kind === "nova") {
    subject = `Novidades no teu portal · ${String(b.title || "Are&Be").slice(0, 80)}`;
    body += P(`Temos novidades para ti em <b>${esc(b.title || "um projeto")}</b>${b.what ? `: ${esc(b.what)}` : ""}.`) + btn(b.link, "Ver no teu portal");
  } else return json({ error: "kind" }, 400);
  body += P("Obrigado,");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1.5;color:#000000">${body}</div>${me?.mail_signature || "<p style=\"font-family:Arial,sans-serif;font-size:10pt;color:#000\">Alexandre Miguel<br>Are&amp;Be</p>"}`;
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST", headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ sender: SENDER, replyTo: { email: SENDER.email, name: "Alexandre Miguel" }, to: [{ email: to, name: String(b.name || "").slice(0, 120) || undefined }], subject, htmlContent: html, tags: ["portal-talento"] }),
  });
  const t = await r.text();
  if (!r.ok) return json({ error: `Brevo ${r.status}: ${t.slice(0, 300)}` }, 400);
  return json({ ok: true });
}

async function notifyAdmins(admin: any, title: string, body: string, url: string) {
  const { data: admins } = await admin.from("profiles").select("id").eq("status", "ativo").eq("role", "admin");
  if (admins?.length) await admin.from("notifications").insert(admins.map((a: any) => ({ user_id: a.id, kind: "talento", title, body, url })));
}

const NET: Record<string, string> = { instagram: "instagram", tiktok: "tiktok", youtube: "youtube" };
const FMT = (f: string, net: string | null) => {
  const s = (f || "").toLowerCase();
  if (net === "youtube") return "mencao";
  if (s.includes("story")) return "story";
  if (s.includes("reel") || s.includes("vídeo") || s.includes("video") || s.includes("short")) return "reel";
  return "publicacao";
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const url = new URL(req.url);
    if (req.method === "GET") {
      const f = url.searchParams.get("feed") || "";
      if (f) return UUID.test(f) ? await feed(admin, f) : new Response("Calendário indisponível.", { status: 404, headers: CORS });
      const token = url.searchParams.get("t") || "", doc = url.searchParams.get("doc") || "";
      if (!UUID.test(token) || !UUID.test(doc)) return json({ error: "Link inválido." }, 404);
      const { data: c } = await admin.from("catalog_items").select("id").eq("upload_token", token).eq("upload_enabled", true).is("deleted_at", null).maybeSingle();
      if (!c) return json({ error: "Este link não está ativo." }, 404);
      const { data: d } = await admin.from("talent_documents").select("file_path,file_name").eq("id", doc).eq("talent_id", c.id).is("deleted_at", null).maybeSingle();
      if (!d?.file_path) return json({ error: "Documento sem ficheiro." }, 404);
      const s = await admin.storage.from("project-files").createSignedUrl(d.file_path, 300, { download: d.file_name || true });
      if (s.error) return json({ error: "Não foi possível abrir o ficheiro." }, 500);
      return new Response(null, { status: 302, headers: { ...CORS, Location: s.data.signedUrl } });
    }
    if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);

    const ct = req.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const b = await req.json().catch(() => ({}));
      const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
      if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
      if (b.action === "mail") return await mail(admin, b);
      if (b.action === "sync") {
        let q = admin.from("catalog_items").select("id,ical_url").not("ical_url", "is", null).eq("upload_enabled", true).is("deleted_at", null);
        if (b.talent_id && UUID.test(b.talent_id)) q = q.eq("id", b.talent_id);
        const { data: list } = await q.limit(200);
        const res = [];
        for (const c of list || []) res.push(await syncOne(admin, c));
        return json({ ok: true, res });
      }
      return json({ error: "ação desconhecida" }, 400);
    }

    const form = await req.formData();
    const token = String(form.get("t") || "");
    if (!UUID.test(token)) return json({ error: "Link inválido." }, 404);
    const { data: c } = await admin.from("catalog_items").select("id,name,kind,upload_enabled,deleted_at").eq("upload_token", token).maybeSingle();
    if (!c || !c.upload_enabled || c.deleted_at || !["artista", "criador"].includes(c.kind)) return json({ error: "Este link não está ativo. Pede um novo à Are&Be." }, 404);
    const op = String(form.get("op") || "");
    const files = form.getAll("file").filter((f) => f instanceof File && f.size) as File[];
    const since = new Date(Date.now() - 86400000).toISOString();
    const { count } = await admin.from("project_files").select("id", { count: "exact", head: true }).eq("source", "talento").eq("uploader_name", c.name).gte("created_at", since);
    if ((count || 0) + files.length > 80) return json({ error: "Muitos envios hoje. Tenta amanhã ou fala com a Are&Be." }, 429);

    const putProjectFile = async (pid: string, f: File, note: string) => {
      const path = `${pid}/talento/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName(f.name)}`;
      const up = await admin.storage.from("project-files").upload(path, f, { contentType: f.type || "application/octet-stream", upsert: false });
      if (up.error) throw new Error("Não foi possível guardar o ficheiro. Tenta novamente.");
      const { data, error } = await admin.from("project_files").insert({ project_id: pid, name: f.name.slice(0, 200), path, size: f.size, mime: f.type || null, source: "talento", uploaded_by: null, uploader_name: c.name, note: note.slice(0, 500) || null }).select("id").single();
      if (error) { await admin.storage.from("project-files").remove([path]); throw new Error("Não foi possível registar o ficheiro."); }
      return data.id as string;
    };

    if (op === "fatura") {
      const payId = String(form.get("pay_id") || "");
      if (!UUID.test(payId)) return json({ error: "Pagamento inválido." }, 400);
      const { data: sp } = await admin.from("supplier_payments").select("id,project_id,description,status,project_talent_id,project_talents!supplier_payments_project_talent_id_fkey(talent_id,project_id,projects(name))").eq("id", payId).maybeSingle();
      const pt: any = sp?.project_talents;
      if (!sp || !pt || pt.talent_id !== c.id) return json({ error: "Pagamento não encontrado." }, 404);
      if (sp.status === "pago") return json({ error: "Este pagamento já está pago." }, 400);
      if (files.length !== 1) return json({ error: "Anexa um ficheiro com a fatura." }, 400);
      const f = files[0];
      if (f.size > 20 * 1024 * 1024) return json({ error: "A fatura tem mais de 20 MB." }, 400);
      if (f.type && !/^(application[/]pdf|image[/](jpeg|png|webp|heic|heif))$/i.test(f.type)) return json({ error: "Envia a fatura em PDF ou imagem." }, 400);
      const pid = sp.project_id || pt.project_id;
      const fid = await putProjectFile(pid, f, `Fatura · ${sp.description || "pagamento"}`);
      await admin.from("supplier_payments").update({ invoice_file_id: fid, invoice_uploaded_at: new Date().toISOString(), status: sp.status === "pedir_fatura" ? "aguardar_fatura" : sp.status, updated_at: new Date().toISOString() }).eq("id", sp.id);
      await notifyAdmins(admin, `Fatura recebida · ${c.name}`, `${pt.projects?.name || "Projeto"}${sp.description ? " · " + sp.description : ""}. Validem e passem a "A pagamento".`, `#/projeto/${pid}`);
      return json({ ok: true });
    }

    if (op === "rascunho" || op === "estatisticas") {
      const itemId = String(form.get("item_id") || "");
      if (!UUID.test(itemId)) return json({ error: "Peça inválida." }, 400);
      const { data: it } = await admin.from("campaign_items").select("id,project_id,title,creator_id,status,platform,format,item_date,publish_url,projects(name,client_name,deleted_at)").eq("id", itemId).maybeSingle();
      if (!it || it.creator_id !== c.id || (it.projects as any)?.deleted_at) return json({ error: "Peça não encontrada." }, 404);
      const pname = (it.projects as any)?.name || "Projeto";

      if (op === "rascunho") {
        const link = String(form.get("link") || "").trim(), note = String(form.get("note") || "").trim().slice(0, 1000);
        if (!files.length && !/^https?:[/][/]/.test(link)) return json({ error: "Anexa o ficheiro ou cola o link do rascunho (WeTransfer, Drive…)." }, 400);
        if (files.length > 5) return json({ error: "No máximo 5 ficheiros de cada vez." }, 400);
        for (const f of files) if (f.size > 50 * 1024 * 1024) return json({ error: `${f.name}: tem mais de 50 MB. Usa um link (WeTransfer, Drive…).` }, 400);
        const ids: string[] = [];
        for (const f of files) ids.push(await putProjectFile(it.project_id, f, `Rascunho · ${it.title}`));
        const ins = await admin.from("campaign_item_drafts").insert({ item_id: it.id, talent_id: c.id, file_ids: ids, link: /^https?:[/][/]/.test(link) ? link.slice(0, 800) : null, note: note || null });
        if (ins.error) return json({ error: "Não foi possível registar o rascunho." }, 500);
        if (["por_produzir", "em_producao"].includes(it.status)) await admin.from("campaign_items").update({ status: "aprovacao", updated_at: new Date().toISOString() }).eq("id", it.id);
        await notifyAdmins(admin, `Rascunho para aprovar · ${c.name}`, `${pname} · ${it.title}`, `#/projeto/${it.project_id}`);
        return json({ ok: true });
      }

      // estatísticas
      if (!files.length) return json({ error: "Junta pelo menos uma captura de ecrã das estatísticas." }, 400);
      if (files.length > 10) return json({ error: "No máximo 10 capturas." }, 400);
      for (const f of files) {
        if (f.size > 20 * 1024 * 1024) return json({ error: `${f.name}: tem mais de 20 MB.` }, 400);
        if (f.type && !/^image[/](jpeg|png|webp|heic|heif|gif)$/i.test(f.type)) return json({ error: `${f.name}: envia imagens (JPG, PNG, HEIC ou WEBP).` }, 400);
      }
      const row: Record<string, unknown> = {};
      for (const k of ["reach", "views", "impressions", "likes", "comments", "shares", "saves", "clicks", "interactions", "profile_activity"]) row[k] = int(form.get(k));
      if (row.views == null && row.reach == null && row.impressions == null) return json({ error: "Indica pelo menos as visualizações ou o alcance." }, 400);
      const pu = String(form.get("post_url") || "").trim();
      const postUrl = /^https?:[/][/]/.test(pu) ? pu.slice(0, 500) : (it.publish_url || null);
      const net = NET[String(it.platform || "").toLowerCase()] || null;
      const saved: string[] = [];
      for (const f of files) {
        const path = `${c.id}/estatistica/${crypto.randomUUID()}.${extOf(f)}`;
        const up = await admin.storage.from("catalog").upload(path, f, { contentType: f.type || "image/jpeg", upsert: false });
        if (up.error) { if (saved.length) await admin.storage.from("catalog").remove(saved); return json({ error: "Não foi possível guardar a captura. Tenta novamente." }, 500); }
        saved.push(path);
      }
      const ins = await admin.from("catalog_media").insert({
        item_id: c.id, kind: "estatistica", network: net, format: FMT(String(it.format || ""), net), file_path: saved[0], extra_paths: saved.slice(1),
        file_name: files[0].name?.slice(0, 160) || null, mime: files[0].type || null, size: files[0].size, source: "criador", status: "pendente",
        post_date: it.item_date, brand: (it.projects as any)?.client_name || null, post_url: postUrl, campaign_item_id: it.id, ...row,
      });
      if (ins.error) { await admin.storage.from("catalog").remove(saved); return json({ error: "Não foi possível registar as estatísticas." }, 500); }
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (postUrl && !it.publish_url) patch.publish_url = postUrl;
      if (!["publicado", "cancelado"].includes(it.status)) patch.status = "publicado";
      await admin.from("campaign_items").update(patch).eq("id", it.id);
      await notifyAdmins(admin, `Estatísticas para aprovar · ${c.name}`, `${pname} · ${it.title}`, `#/catalogo/${c.id}`);
      return json({ ok: true });
    }
    return json({ error: "Pedido inválido." }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || "Erro inesperado. Tenta novamente.").slice(0, 200) }, 500);
  }
});
