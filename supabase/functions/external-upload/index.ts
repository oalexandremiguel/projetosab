// Are&Be · Plataforma interna — envio de documentos por pessoas de fora
// Funciona só com o link secreto de cada projeto (e só enquanto o link estiver ativo).
// Sem login: a autenticação é o token secreto do projeto, validado abaixo.
// Nos projetos de bilheteira, o GET devolve também o resumo de vendas e a parte do cliente (só leitura).
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_FILES_PER_PROJECT = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => Number(v) || 0;

// Mesmas contas do cartão "Vendas de bilhetes" da plataforma (tkSum / tkClientPart em site/index.html)
async function ticketSummary(admin: ReturnType<typeof createClient>, p: Record<string, any>) {
  const { data: sales } = await admin.from("project_ticket_sales").select("sale_date,channel,ticket_type,qty,amount,fees").eq("project_id", p.id).order("sale_date");
  const { data: costs } = await admin.from("budget_items").select("description,category,cost_total").eq("project_id", p.id).eq("charged_to", "cliente").or("excluded.is.null,excluded.eq.false").order("position");
  const L = sales || [];
  const vat = p.ticket_vat_rate == null ? 6 : num(p.ticket_vat_rate);
  const gross = r2(L.reduce((t, x) => t + num(x.amount), 0)), fees = r2(L.reduce((t, x) => t + num(x.fees), 0));
  const net = r2(gross / (1 + vat / 100));
  const share = p.ticket_share_pct == null || p.ticket_share_pct === "" ? 100 : Math.min(100, Math.max(0, num(p.ticket_share_pct)));
  const feesBy = ["arebe", "cliente"].includes(p.ticket_fees_by) ? p.ticket_fees_by : "partilhado";
  // v52: base "bruto" = a Are&Be fica com a % do total das vendas com IVA; o IVA sai da parte do cliente
  const base = p.ticket_share_base === "bruto" ? "bruto" : "liquido";
  const arebeGross = base === "bruto" && share < 100 ? r2(gross * share / 100) : 0;
  let clientPart = 0;
  if (share < 100) {
    clientPart = base === "bruto" ? r2(net - arebeGross - (feesBy === "arebe" ? 0 : fees))
      : r2(feesBy === "arebe" ? net * (100 - share) / 100 : feesBy === "cliente" ? net * (100 - share) / 100 - fees : (net - fees) * (100 - share) / 100);
  }
  // v52: datas de um espaço parceiro: o cliente guarda uma % do que lhe fica como fundo de reserva
  let reservePct = 0;
  if (p.venue_series_id) {
    const { data: vs } = await admin.from("venue_series").select("reserve_pct").eq("id", p.venue_series_id).maybeSingle();
    reservePct = vs ? num(vs.reserve_pct) : 0;
  }
  const cl = (costs || []).map((c) => ({ d: String(c.description || c.category || "Custo"), v: r2(num(c.cost_total)) })).filter((c) => c.v);
  const clientCosts = r2(cl.reduce((t, c) => t + c.v, 0));
  return {
    event_date: p.event_date, location: p.location, capacity: p.ticket_capacity ? num(p.ticket_capacity) : null, vat,
    types: (p.ticket_types || []).map((x: any) => ({ name: x.name, price: num(x.price) })),
    sales: L.map((x) => ({ d: x.sale_date, c: x.channel || "—", t: x.ticket_type || "—", q: num(x.qty), a: r2(num(x.amount)) })),
    gross, net,
    settlement: share < 100 ? {
      party: String(p.ticket_share_party || "").trim() || p.client_name || "Cliente",
      pct: r2(100 - share), fees_by: feesBy, fees, part: clientPart, costs: cl, costs_total: clientCosts, total: r2(clientPart - clientCosts),
      base, arebe_pct: r2(share), arebe_gross: arebeGross,
      reserve_pct: reservePct, reserve: clientPart - clientCosts > 0 ? r2((clientPart - clientCosts) * reservePct / 100) : 0,
    } : null,
  };
}

function safeName(name: string) {
  const base = name.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-");
  return base.slice(-120) || "ficheiro";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const url = new URL(req.url);
    let token = url.searchParams.get("t") || "";
    let form: FormData | null = null;
    if (req.method === "POST") { form = await req.formData(); token = String(form.get("t") || token); }
    if (!UUID.test(token)) return json({ error: "Link inválido." }, 404);

    const { data: p } = await admin.from("projects").select("id,name,client_name,upload_enabled,status,project_type,event_date,location,ticket_capacity,ticket_types,ticket_vat_rate,ticket_share_pct,ticket_share_party,ticket_fees_by,ticket_share_base,venue_series_id").eq("upload_token", token).maybeSingle();
    if (!p || !p.upload_enabled || p.status === "cancelado") return json({ error: "Este link já não está ativo. Pede um novo à Are&Be." }, 404);

    if (req.method === "GET") {
      const tickets = p.project_type === "bilheteira" ? await ticketSummary(admin, p) : null;
      return json({ project: p.name, client: p.client_name, tickets });
    }
    if (req.method !== "POST" || !form) return json({ error: "Método não permitido." }, 405);

    const files = form.getAll("file").filter((f) => f instanceof File) as File[];
    const who = String(form.get("name") || "").trim().slice(0, 120);
    const note = String(form.get("note") || "").trim().slice(0, 500);
    if (!files.length) return json({ error: "Escolhe pelo menos um ficheiro." }, 400);
    if (!who) return json({ error: "Indica o teu nome." }, 400);

    const { count } = await admin.from("project_files").select("id", { count: "exact", head: true }).eq("project_id", p.id);
    if ((count || 0) + files.length > MAX_FILES_PER_PROJECT) return json({ error: "Este projeto já atingiu o limite de ficheiros." }, 400);

    const saved: string[] = [];
    for (const f of files) {
      if (f.size > MAX_BYTES) return json({ error: `O ficheiro "${f.name}" tem mais de 50 MB.` }, 400);
      const path = `${p.id}/externo/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName(f.name)}`;
      const up = await admin.storage.from("project-files").upload(path, f, { contentType: f.type || "application/octet-stream", upsert: false });
      if (up.error) return json({ error: "Não foi possível guardar o ficheiro. Tenta novamente." }, 500);
      const ins = await admin.from("project_files").insert({
        project_id: p.id, name: f.name.slice(0, 200), path, size: f.size, mime: f.type || null,
        source: "externo", uploaded_by: null, uploader_name: who, note: note || null,
      });
      if (ins.error) { await admin.storage.from("project-files").remove([path]); return json({ error: "Não foi possível registar o ficheiro." }, 500); }
      saved.push(f.name);
    }
    return json({ ok: true, saved });
  } catch (_e) {
    return json({ error: "Erro inesperado. Tenta novamente." }, 500);
  }
});
