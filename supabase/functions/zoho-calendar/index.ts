// Are&Be · Plataforma interna — sincronização das oportunidades do CRM com o Zoho Calendar (centro de dados EU)
// Ações de configuração (administradores, com sessão): status · connect · calendars · settings · disconnect · resync
// Ações internas (chamadas pela base de dados com segredo x-zoho-secret): sync · remove · sync_project (packs: um evento por data)
// As credenciais OAuth ficam na tabela privada zoho_config (sem acesso pelo browser).
import { createClient } from "npm:@supabase/supabase-js@2";

const ACCOUNTS = "https://accounts.zoho.eu";
const API = "https://calendar.zoho.eu/api/v1";
const APP = "https://projetosab.areandbe.pt";
const NL = String.fromCharCode(10);
const OPEN = ["por_contactar", "contactado", "follow_up", "em_conversa", "reuniao_agendada", "proposta", "negociacao"];
const STAGE: Record<string, string> = { por_contactar: "Por contactar", contactado: "Contactado", follow_up: "Follow up", em_conversa: "Em conversa", reuniao_agendada: "Reunião agendada", proposta: "Proposta de preço", negociacao: "Negociação / Revisão", adjudicado: "Adjudicado", recusado: "Recusado" };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-zoho-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

type Cfg = Record<string, any>;
// o Zoho não aceita o "@" do uid codificado (%40): devolve 404 e o evento não é atualizado nem apagado
const zuid = (u: string) => encodeURIComponent(u).replace(/%40/g, "@");
async function cfg(): Promise<Cfg> { const { data } = await admin.from("zoho_config").select("*").eq("id", 1).single(); return data || {}; }
async function setCfg(patch: Cfg) { await admin.from("zoho_config").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", 1); }

async function tokenRequest(params: Record<string, string>) {
  const r = await fetch(`${ACCOUNTS}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !j.access_token) throw new Error(j.error ? `Zoho: ${j.error}` : `Zoho respondeu ${r.status}`);
  return j;
}
async function accessToken(c: Cfg) {
  if (c.access_token && c.access_expires && new Date(c.access_expires).getTime() > Date.now() + 60000) return c.access_token as string;
  if (!c.refresh_token) throw new Error("Zoho Calendar não está ligado.");
  const j = await tokenRequest({ grant_type: "refresh_token", client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token });
  const exp = new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString();
  await setCfg({ access_token: j.access_token, access_expires: exp });
  c.access_token = j.access_token; c.access_expires = exp;
  return j.access_token as string;
}
async function zoho(c: Cfg, method: string, path: string, eventdata?: unknown, extraHeaders: Record<string, string> = {}) {
  const tok = await accessToken(c);
  const url = `${API}${path}${eventdata ? `?eventdata=${encodeURIComponent(JSON.stringify(eventdata))}` : ""}`;
  const r = await fetch(url, { method, headers: { Authorization: `Zoho-oauthtoken ${tok}`, ...extraHeaders } });
  const text = await r.text(); let j: any = {}; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text }; }
  return { ok: r.ok, status: r.status, body: j };
}
const ymd = (d: string) => d.replaceAll("-", "");
const ev0 = (b: any) => (Array.isArray(b?.events) ? b.events[0] : null);

function desired(d: any, c: Cfg) {
  const link = `${APP}/#/oportunidade/${d.id}`;
  const info = [d.client_name && `Cliente: ${d.client_name}`, d.client_contact && `Contacto: ${d.client_contact}`, d.client_phone && `Telefone: ${d.client_phone}`, d.client_email && `Email: ${d.client_email}`, `Fase: ${STAGE[d.stage] || d.stage}`, d.value_estimate != null && `Valor estimado: ${Number(d.value_estimate).toLocaleString("pt-PT")} € s/ IVA`, "", `Abrir na plataforma: ${link}`].filter((x) => x !== false && x !== null && x !== undefined).join(NL);
  const out: Record<string, any> = { next: null, event: null };
  // os follow-ups automáticos dos envios comerciais ficam só na plataforma (não enchem o Zoho Calendar)
  if (c.sync_next && OPEN.includes(d.stage) && d.next_step_date && !/^Follow-up do email comercial/i.test(d.next_step || "")) {
    out.next = { title: `${d.next_step || "Próximo passo"} · ${d.name}`, isallday: true, dateandtime: { start: ymd(d.next_step_date), end: ymd(d.next_step_date), timezone: "Europe/Lisbon" }, description: info };
  }
  // com o projeto criado, a data do evento passa a vir do projeto (evita eventos repetidos)
  if (c.sync_event && d.event_date && d.stage !== "recusado" && !(d.project_id && c.sync_projects !== false)) {
    out.event = { title: `Evento: ${d.name}${d.client_name ? ` · ${d.client_name}` : ""}`, isallday: true, dateandtime: { start: ymd(d.event_date), end: ymd(d.event_date), timezone: "Europe/Lisbon" }, description: info, ...(d.location ? { location: d.location } : {}) };
  }
  return out;
}
async function upsertEvent(c: Cfg, uid: string | null, etag: string | null, data: any) {
  const cal = encodeURIComponent(c.calendar_uid);
  if (uid) {
    let r = await zoho(c, "PUT", `/calendars/${cal}/events/${zuid(uid)}`, { ...data, etag: etag ? Number(etag) || etag : undefined });
    if (!r.ok) {
      const g = await zoho(c, "GET", `/calendars/${cal}/events/${zuid(uid)}`);
      const cur = ev0(g.body);
      if (g.ok && cur?.etag) r = await zoho(c, "PUT", `/calendars/${cal}/events/${zuid(uid)}`, { ...data, etag: cur.etag });
    }
    const e = ev0(r.body);
    if (r.ok && e) return { uid: e.uid || uid, etag: String(e.etag ?? "") };
  }
  const r = await zoho(c, "POST", `/calendars/${cal}/events`, data);
  const e = ev0(r.body);
  if (!r.ok || !e?.uid) throw new Error(`Zoho não criou o evento (${r.status}): ${JSON.stringify(r.body).slice(0, 300)}`);
  return { uid: e.uid, etag: String(e.etag ?? "") };
}
async function removeEvent(c: Cfg, uid: string | null, etag: string | null) {
  if (!uid) return;
  const cal = encodeURIComponent(c.calendar_uid);
  let r = await zoho(c, "DELETE", `/calendars/${cal}/events/${zuid(uid)}`, undefined, etag ? { etag: String(etag) } : {});
  if (!r.ok && r.status !== 404) {
    const g = await zoho(c, "GET", `/calendars/${cal}/events/${zuid(uid)}`);
    const cur = ev0(g.body);
    if (g.ok && cur?.etag) r = await zoho(c, "DELETE", `/calendars/${cal}/events/${zuid(uid)}`, undefined, { etag: String(cur.etag) });
  }
}
async function syncDeal(c: Cfg, id: string) {
  const { data: d } = await admin.from("deals").select("*").eq("id", id).maybeSingle();
  if (!d) return { skipped: true };
  const want = desired(d, c), patch: Record<string, any> = { zoho_synced_at: new Date().toISOString(), zoho_error: null };
  try {
    for (const k of ["next", "event"]) {
      const uidK = `zoho_${k}_uid`, etK = `zoho_${k}_etag`;
      if (want[k]) { const r = await upsertEvent(c, d[uidK], d[etK], want[k]); patch[uidK] = r.uid; patch[etK] = r.etag; }
      else if (d[uidK]) { await removeEvent(c, d[uidK], d[etK]); patch[uidK] = null; patch[etK] = null; }
    }
  } catch (e) { patch.zoho_error = String((e as Error).message || e).slice(0, 500); await setCfg({ last_error: patch.zoho_error }); }
  await admin.from("deals").update(patch).eq("id", id);
  return { ok: !patch.zoho_error, error: patch.zoho_error };
}

// Projetos: um evento de dia inteiro do primeiro ao último dia da planificação (ou só a data do evento)
const addDay = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// hora local de Lisboa -> instante UTC no formato do Zoho (20261027T093000Z)
function lisbonUtc(date: string, time: string, plusDays = 0) {
  const base = Date.parse(`${addDay(date, plusDays)}T${String(time).slice(0, 5)}:00Z`);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(base));
  const g = (t: string) => parts.find((x) => x.type === t)?.value || "00";
  const off = Date.parse(`${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}:00Z`) - base;
  return new Date(base - off).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
}
// Packs com várias datas (projects.multi_date): um evento por data; as datas canceladas saem do calendário
async function syncPack(c: Cfg, p: any, dayId?: string) {
  const { data: days } = await admin.from("project_days").select("*").eq("project_id", p.id).not("day_date", "is", null).order("day_date");
  const ds = days || [], live = ds.filter((d: any) => d.status !== "cancelada");
  const want = c.sync_projects !== false && !p.deleted_at && !["cancelado", "em_analise"].includes(p.status) && !(p.status === "por_aprovar" && !p.zoho_uid);
  try {
    if (p.zoho_uid) { await removeEvent(c, p.zoho_uid, p.zoho_etag); await admin.from("projects").update({ zoho_uid: null, zoho_etag: null }).eq("id", p.id); }
    const link = `${APP}/#/projeto/${p.id}`;
    for (const d of ds) {
      if (dayId && d.id !== dayId) continue;
      const on = want && d.status !== "cancelada";
      if (on) {
        // sem numeração no título: ao acrescentar datas mais tarde, os eventos já criados não ficam com "2/4" errado
        const day = String(d.day_date).slice(0, 10), name = d.label || "Data do pack";
        const info = [p.client_name && `Cliente: ${p.client_name}`, `${name} · pack com várias datas`, d.status === "realizada" && "Estado: realizada", d.status === "adiada" && "Estado: adiada", (d.venue || p.location) && `Local: ${d.venue || p.location}`, "", `Abrir na plataforma: ${link}`].filter((x) => x !== false && x !== null && x !== undefined && x !== 0).join(NL);
        const st = d.start_time ? String(d.start_time).slice(0, 5) : "";
        let when: any = { start: ymd(day), end: ymd(day), timezone: "Europe/Lisbon" }, allday = true;
        if (st) {
          allday = false;
          const et = d.end_time ? String(d.end_time).slice(0, 5) : "";
          const [sh, sm] = st.split(":").map(Number);
          let end: string;
          if (et) end = lisbonUtc(day, et, et <= st ? 1 : 0);
          else { const m = sh * 60 + sm + 120; end = lisbonUtc(day, `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, m >= 1440 ? 1 : 0); }
          when = { start: lisbonUtc(day, st), end, timezone: "Europe/Lisbon" };
        }
        const data = { title: `${p.name} · ${name}${p.client_name ? ` · ${p.client_name}` : ""}`, isallday: allday, dateandtime: when, description: info, ...((d.venue || p.location) ? { location: d.venue || p.location } : {}) };
        const r = await upsertEvent(c, d.zoho_uid, d.zoho_etag, data);
        if (r.uid !== d.zoho_uid || r.etag !== d.zoho_etag) await admin.from("project_days").update({ zoho_uid: r.uid, zoho_etag: r.etag }).eq("id", d.id);
      } else if (d.zoho_uid) {
        await removeEvent(c, d.zoho_uid, d.zoho_etag);
        await admin.from("project_days").update({ zoho_uid: null, zoho_etag: null }).eq("id", d.id);
      }
    }
  } catch (e) { const m = String((e as Error).message || e).slice(0, 500); await setCfg({ last_error: m }); return { ok: false, error: m }; }
  return { ok: true };
}
// quando um projeto deixa de ser pack, os eventos de cada data saem do calendário
async function clearPackDays(c: Cfg, id: string) {
  const { data: days } = await admin.from("project_days").select("id,zoho_uid,zoho_etag").eq("project_id", id).not("zoho_uid", "is", null);
  for (const d of days || []) { try { await removeEvent(c, d.zoho_uid, d.zoho_etag); } catch { /* ignora */ } await admin.from("project_days").update({ zoho_uid: null, zoho_etag: null }).eq("id", d.id); }
}
async function syncProject(c: Cfg, id: string, dayId?: string) {
  const { data: p } = await admin.from("projects").select("*").eq("id", id).maybeSingle();
  if (!p) return { skipped: true };
  if (p.multi_date) return await syncPack(c, p, dayId);
  await clearPackDays(c, id);
  const { data: days } = await admin.from("project_days").select("day_date").eq("project_id", id).not("day_date", "is", null).order("day_date");
  const ds = (days || []).map((x: any) => String(x.day_date).slice(0, 10)).filter(Boolean);
  const start = ds[0] || p.event_date, end = ds[ds.length - 1] || p.event_date;
  const want = c.sync_projects !== false && start && !p.deleted_at && !["cancelado"].includes(p.status);
  const patch: Record<string, any> = {};
  try {
    if (want) {
      const link = `${APP}/#/projeto/${p.id}`;
      const span = ds.length > 1 ? `Montagem/início: ${ds[0]} · Fim: ${ds[ds.length - 1]}` : "";
      const info = [...[p.client_name && `Cliente: ${p.client_name}`, p.event_date && `Data do evento: ${p.event_date}`, span, p.location && `Local: ${p.location}`].filter(Boolean), "", `Abrir na plataforma: ${link}`].join(NL);
      const data = { title: `Projeto: ${p.name}${p.client_name ? ` · ${p.client_name}` : ""}`, isallday: true, dateandtime: { start: ymd(start), end: ymd(end), timezone: "Europe/Lisbon" }, description: info, ...(p.location ? { location: p.location } : {}) };
      const r = await upsertEvent(c, p.zoho_uid, p.zoho_etag, data); patch.zoho_uid = r.uid; patch.zoho_etag = r.etag;
    } else if (p.zoho_uid) { await removeEvent(c, p.zoho_uid, p.zoho_etag); patch.zoho_uid = null; patch.zoho_etag = null; }
  } catch (e) { const m = String((e as Error).message || e).slice(0, 500); await setCfg({ last_error: m }); return { ok: false, error: m }; }
  if (Object.keys(patch).length) await admin.from("projects").update(patch).eq("id", id);
  return { ok: true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }
  const action = body.action;
  const c = await cfg();

  if (action === "sync" || action === "remove" || action === "sync_project") {
    if (req.headers.get("x-zoho-secret") !== c.hook_secret) return json({ error: "Sem acesso." }, 401);
    if (!c.refresh_token || !c.calendar_uid) return json({ skipped: "não ligado" });
    if (action === "sync") return json(await syncDeal(c, body.deal_id));
    if (action === "sync_project") return json(await syncProject(c, body.project_id, body.day_id || undefined));
    for (const u of body.uids || []) { try { await removeEvent(c, u.uid, u.etag); } catch { /* ignora */ } }
    return json({ ok: true });
  }

  // ações de configuração: só administradores ativos
  const auth = req.headers.get("authorization") || "";
  const { data: u } = await admin.auth.getUser(auth.replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sessão inválida." }, 401);
  const { data: prof } = await admin.from("profiles").select("role,status").eq("id", u.user.id).maybeSingle();
  if (prof?.role !== "admin" || prof?.status !== "ativo") return json({ error: "Só administradores podem configurar a ligação." }, 403);

  try {
    if (action === "status") {
      return json({ connected: !!c.refresh_token, calendar_uid: c.calendar_uid, calendar_name: c.calendar_name, sync_next: c.sync_next, sync_event: c.sync_event, sync_projects: c.sync_projects !== false, connected_at: c.connected_at, last_error: c.last_error, has_client: !!c.client_id });
    }
    if (action === "connect") {
      const client_id = String(body.client_id || c.client_id || "").trim(), client_secret = String(body.client_secret || c.client_secret || "").trim(), code = String(body.code || "").trim();
      if (!client_id || !client_secret || !code) return json({ error: "Preenche o Client ID, o Client Secret e o código." }, 400);
      const j = await tokenRequest({ grant_type: "authorization_code", client_id, client_secret, code });
      if (!j.refresh_token) return json({ error: "O Zoho não devolveu autorização permanente. Gera um código novo (o anterior pode já ter sido usado)." }, 400);
      await setCfg({ client_id, client_secret, refresh_token: j.refresh_token, access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString(), connected_by: u.user.id, connected_at: new Date().toISOString(), last_error: null });
    }
    if (action === "connect" || action === "calendars") {
      const c2 = await cfg();
      const r = await zoho(c2, "GET", "/calendars");
      if (!r.ok) return json({ error: `Não foi possível ler os calendários (${r.status}).` }, 400);
      const cals = (r.body.calendars || []).map((x: any) => ({ uid: x.uid, name: x.name, privilege: x.privilege, isdefault: !!x.isdefault }));
      if (!c2.calendar_uid) { const def = cals.find((x: any) => x.isdefault) || cals[0]; if (def) await setCfg({ calendar_uid: def.uid, calendar_name: def.name }); }
      return json({ ok: true, calendars: cals, ...(await cfg().then((x) => ({ calendar_uid: x.calendar_uid, calendar_name: x.calendar_name }))) });
    }
    if (action === "settings") {
      const patch: Cfg = {};
      if (body.calendar_uid) { patch.calendar_uid = body.calendar_uid; patch.calendar_name = body.calendar_name || null; }
      if (typeof body.sync_next === "boolean") patch.sync_next = body.sync_next;
      if (typeof body.sync_event === "boolean") patch.sync_event = body.sync_event;
      if (typeof body.sync_projects === "boolean") patch.sync_projects = body.sync_projects;
      await setCfg(patch);
      return json({ ok: true });
    }
    if (action === "disconnect") {
      await setCfg({ refresh_token: null, access_token: null, access_expires: null, connected_at: null, last_error: null });
      return json({ ok: true });
    }
    if (action === "resync") {
      if (!c.refresh_token || !c.calendar_uid) return json({ error: "Liga primeiro o Zoho Calendar." }, 400);
      const today = new Date().toISOString().slice(0, 10);
      const { data: ds } = await admin.from("deals").select("id,stage,next_step_date,event_date,zoho_next_uid,zoho_event_uid")
        .or(`next_step_date.gte.${today},event_date.gte.${today},zoho_next_uid.not.is.null,zoho_event_uid.not.is.null`).limit(150);
      let ok = 0, fail = 0, lastErr = "";
      // oportunidades que ainda têm eventos de "próximo passo" (para os retirar quando a opção está desligada), sem limite
      const { data: dn } = await admin.from("deals").select("id").not("zoho_next_uid", "is", null);
      const ids = [...new Set([...(ds || []).map((d: any) => d.id), ...(dn || []).map((d: any) => d.id)])];
      for (const id of ids) { const r = await syncDeal(c, id); if (r.ok) ok++; else if (!r.skipped) { fail++; lastErr = r.error || lastErr; } }
      const { data: ps } = await admin.from("projects").select("id,status,event_date,zoho_uid").or(`event_date.gte.${addDay(today, -60)},zoho_uid.not.is.null`).limit(300);
      let pOk = 0;
      for (const p of ps || []) { const r = await syncProject(c, p.id); if (r.ok) pOk++; else if (!r.skipped) { fail++; lastErr = r.error || lastErr; } }
      return json({ ok: true, synced: ok, projects: pOk, failed: fail, error: lastErr || null });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) {
    const m = String((e as Error).message || e);
    await setCfg({ last_error: m.slice(0, 500) });
    return json({ error: m }, 400);
  }
});
