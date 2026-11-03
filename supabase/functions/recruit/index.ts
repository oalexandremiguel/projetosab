// Are&Be · Recrutamento — páginas públicas (sem sessão): vagas, candidatura, resposta a pedidos de proposta e RGPD.
// POST JSON { action: "jobs" | "request" | "respond" | "consent" | "renew" | "forget", ... }
// POST multipart (FormData) com action = "apply" para a candidatura (com CV opcional).
// Os dados ficam em recruit_*; a equipa é avisada em notifications (kind 'recrutamento').
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

export const CONSENT_TEXT = "Autorizo a Are&Be, LDA a guardar e tratar os meus dados (incluindo o CV) para recrutamento e para me contactar com propostas de trabalho, durante 2 anos. Posso pedir a qualquer momento o acesso, a correção ou a eliminação dos dados através de hello@areandbe.pt.";
const YEARS2 = 2 * 365 * 864e5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]{2,}$/;
const MAX_CV = 10 * 1024 * 1024;
const CV_TYPES = /\.(pdf|docx?|odt|rtf|jpe?g|png)$/i;
const str = (v: unknown, n = 500) => String(v ?? "").trim().slice(0, n);
const UNIT = { dia: "dia", evento: "evento", hora: "hora" } as Record<string, string>;
const eur = (v: number | null) => v == null ? "" : `${Number(v).toLocaleString("pt-PT", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} €`;

async function notifyAdmins(title: string, body: string, url: string, extra: string[] = []) {
  const { data } = await sb.from("profiles").select("id").eq("role", "admin").eq("status", "ativo");
  const ids = [...new Set([...(data || []).map((p: any) => p.id), ...extra.filter(Boolean)])];
  if (ids.length) await sb.from("notifications").insert(ids.map((user_id) => ({ user_id, kind: "recrutamento", title, body, url })));
}
async function notifyUser(uid: string | null, title: string, body: string, url: string) {
  if (!uid) return notifyAdmins(title, body, url);
  await sb.from("notifications").insert({ user_id: uid, kind: "recrutamento", title, body, url });
}

async function apply(req: Request) {
  const f = await req.formData();
  if (str(f.get("website"))) return json({ ok: true }); // armadilha para robôs
  const name = str(f.get("name"), 160), email = str(f.get("email"), 200).toLowerCase();
  if (!name || !EMAIL.test(email)) return json({ error: "Falta o nome ou o email não é válido." }, 400);
  if (str(f.get("consent")) !== "1") return json({ error: "Para guardarmos a candidatura precisamos do teu consentimento (RGPD)." }, 400);
  let functions: string[] = [];
  try { functions = JSON.parse(String(f.get("functions") || "[]")).map((x: unknown) => str(x, 60)).filter(Boolean).slice(0, 12); } catch { /* vazio */ }
  const jobId = UUID.test(str(f.get("job_id"))) ? str(f.get("job_id")) : null;
  const rate = Number(String(f.get("daily_rate") || "").replace(",", "."));
  const now = new Date();
  const fields: Record<string, unknown> = {
    name, email, phone: str(f.get("phone"), 40) || null, distrito: str(f.get("distrito"), 60) || null, city: str(f.get("city"), 80) || null,
    experience: str(f.get("experience"), 3000) || null, portfolio_url: str(f.get("portfolio_url"), 300) || null, social: str(f.get("social"), 300) || null,
    daily_rate: Number.isFinite(rate) && rate > 0 ? rate : null, availability: str(f.get("availability"), 300) || null,
    consent_at: now.toISOString(), consent_until: new Date(now.getTime() + YEARS2).toISOString(), consent_text: CONSENT_TEXT, erase_requested_at: null,
  };
  if (functions.length) fields.functions = functions;
  if (jobId) fields.job_id = jobId;

  const { data: old } = await sb.from("recruit_candidates").select("id,functions,status").ilike("email", email.replace(/[%_\\]/g, (c) => "\\" + c)).maybeSingle();
  if (old) {
    const { count } = await sb.from("recruit_applications").select("id", { count: "exact", head: true }).eq("candidate_id", old.id).gt("created_at", new Date(now.getTime() - 3600e3).toISOString());
    if ((count || 0) >= 3) return json({ error: "Já recebemos as tuas candidaturas. Obrigado!" }, 429);
    if (functions.length) fields.functions = [...new Set([...(old.functions || []), ...functions])];
  }
  const { data: cand, error } = old
    ? await sb.from("recruit_candidates").update(fields).eq("id", old.id).select("id").single()
    : await sb.from("recruit_candidates").insert({ ...fields, source: "candidatura" }).select("id").single();
  if (error || !cand) return json({ error: "Não foi possível guardar a candidatura. Tenta novamente." }, 500);

  const cv = f.get("cv");
  if (cv && cv instanceof File && cv.size) {
    if (cv.size > MAX_CV) return json({ error: "O CV tem mais de 10 MB. Envia uma versão mais leve (PDF)." }, 400);
    if (!CV_TYPES.test(cv.name)) return json({ error: "O CV tem de ser PDF, Word ou imagem." }, 400);
    const safe = cv.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").slice(-80);
    const path = `${cand.id}/${crypto.randomUUID().slice(0, 8)}-${safe}`;
    const up = await sb.storage.from("recruit").upload(path, cv, { contentType: cv.type || "application/octet-stream", upsert: false });
    if (!up.error) await sb.from("recruit_candidates").update({ cv_path: path, cv_name: cv.name.slice(0, 200) }).eq("id", cand.id);
  }
  await sb.from("recruit_applications").insert({ candidate_id: cand.id, job_id: jobId, message: str(f.get("message"), 2000) || null });
  let jobTitle = "Candidatura espontânea";
  if (jobId) { const { data: j } = await sb.from("recruit_jobs").select("title").eq("id", jobId).maybeSingle(); if (j) jobTitle = j.title; }
  await notifyAdmins(`Nova candidatura: ${name}`, `${jobTitle}${functions.length ? " · " + functions.join(", ") : ""}`, `#/recrutamento/candidato/${cand.id}`);
  return json({ ok: true });
}

async function byToken(token: string) {
  if (!UUID.test(token)) return null;
  const { data: r } = await sb.from("recruit_responses").select("*").eq("token", token).maybeSingle();
  if (!r) return null;
  const [{ data: q }, { data: c }] = await Promise.all([
    sb.from("recruit_requests").select("*").eq("id", r.request_id).maybeSingle(),
    sb.from("recruit_candidates").select("id,name,status").eq("id", r.candidate_id).maybeSingle(),
  ]);
  if (!q || !c) return null;
  return { r, q, c };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método não suportado." }, 405);
  try {
    if ((req.headers.get("content-type") || "").includes("multipart/form-data")) return await apply(req);
    let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }

    if (b.action === "jobs") {
      const { data } = await sb.from("recruit_jobs").select("id,title,kind,functions,location,description,requirements").eq("status", "aberta").order("sort").order("created_at", { ascending: false });
      return json({ jobs: data || [], consent_text: CONSENT_TEXT });
    }

    if (b.action === "request") {
      const x = await byToken(str(b.token));
      if (!x) return json({ error: "not_found" }, 404);
      if (!x.r.viewed_at) await sb.from("recruit_responses").update({ viewed_at: new Date().toISOString() }).eq("id", x.r.id);
      const q = x.q;
      return json({
        first_name: String(x.c.name || "").split(/\s+/)[0], title: q.title, description: q.description, event_date: q.event_date, end_date: q.end_date, schedule: q.schedule,
        location: q.location, functions: q.functions, offered_value: q.offered_value, value_unit: q.value_unit, deadline: q.deadline, open: q.status === "aberto",
        answer: x.r.answer, proposed_value: x.r.proposed_value, message: x.r.message, answered_at: x.r.answered_at,
      });
    }

    if (b.action === "respond") {
      const x = await byToken(str(b.token));
      if (!x) return json({ error: "Link inválido." }, 404);
      if (x.q.status !== "aberto") return json({ error: "Este pedido já foi fechado. Obrigado pela disponibilidade!" }, 400);
      const answer = str(b.answer);
      if (!["aceito", "recuso", "contraproposta"].includes(answer)) return json({ error: "Escolhe uma resposta." }, 400);
      const val = Number(String(b.value ?? "").replace(",", "."));
      if (answer === "contraproposta" && !(Number.isFinite(val) && val > 0)) return json({ error: "Indica o valor que propões." }, 400);
      const message = str(b.message, 2000) || null, at = new Date().toISOString();
      const changed = !!x.r.answer;
      await sb.from("recruit_responses").update({ answer, proposed_value: answer === "contraproposta" ? val : null, message, answered_at: at }).eq("id", x.r.id);
      if (x.q.campaign_id) await sb.from("outreach_recipients").update({ outcome: "respondeu", replied_at: at, reply_subject: `Resposta na página: ${answer}`, reply_snippet: message })
        .eq("campaign_id", x.q.campaign_id).eq("recruit_candidate_id", x.c.id);
      const who = x.c.name || "Alguém", unit = UNIT[x.q.value_unit] || "dia";
      const what = answer === "aceito" ? `aceitou${x.q.offered_value != null ? ` (${eur(x.q.offered_value)}/${unit})` : ""}` : answer === "recuso" ? "recusou" : `propõe ${eur(val)}/${unit}`;
      await notifyUser(x.q.owner_id, `${who} ${what}${changed ? " (alterou a resposta)" : ""}`, `${x.q.title}${message ? " · " + message.slice(0, 140) : ""}`, `#/recrutamento/pedido/${x.q.id}`);
      return json({ ok: true });
    }

    // RGPD: renovar o consentimento ou pedir para apagar os dados (link do email de renovação)
    if (["consent", "renew", "forget"].includes(b.action)) {
      const t = str(b.token);
      if (!UUID.test(t)) return json({ error: "not_found" }, 404);
      const { data: c } = await sb.from("recruit_candidates").select("id,name,consent_until,erase_requested_at,status").eq("renew_token", t).maybeSingle();
      if (!c) return json({ error: "not_found" }, 404);
      if (b.action === "consent") return json({ first_name: String(c.name || "").split(/\s+/)[0], consent_until: c.consent_until, erase_requested: !!c.erase_requested_at, consent_text: CONSENT_TEXT });
      const now = new Date();
      if (b.action === "renew") {
        await sb.from("recruit_candidates").update({ consent_at: now.toISOString(), consent_until: new Date(now.getTime() + YEARS2).toISOString(), consent_text: CONSENT_TEXT, erase_requested_at: null }).eq("id", c.id);
        return json({ ok: true, consent_until: new Date(now.getTime() + YEARS2).toISOString() });
      }
      await sb.from("recruit_candidates").update({ erase_requested_at: now.toISOString() }).eq("id", c.id);
      await notifyAdmins(`Pedido para apagar dados: ${c.name}`, "Pediu a eliminação dos dados de recrutamento (RGPD). Trata em 30 dias.", `#/recrutamento/candidato/${c.id}`);
      return json({ ok: true });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
