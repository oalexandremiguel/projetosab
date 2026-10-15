// Are&Be · Plataforma interna — envio de faturas de despesas pelo artista da tour (link privado)
// GET ?t=<token>  → dados da tour, datas e envios anteriores
// POST multipart (t, show_id, amount, category, vat_rate, invoice_date, supplier, description, file) → regista para aprovação
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATS = ["Alimentação", "Alojamento", "Deslocações", "Material", "Aluguer de Salas", "Cachets", "Publicidade", "Despesas Bancárias", "Outros"];
const MAX_BYTES = 15 * 1024 * 1024;
const OK_TYPES = /^(image[/](jpeg|png|webp|heic|heif)|application[/]pdf)$/i;

const slug = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "local";
const extOf = (f: File) => { const m = (f.name || "").match(/[.]([a-zA-Z0-9]{2,5})$/); if (m) return m[1].toLowerCase(); return f.type === "application/pdf" ? "pdf" : f.type.includes("png") ? "png" : "jpg"; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const url = new URL(req.url);
    let token = url.searchParams.get("t") || "";
    let form: FormData | null = null;
    if (req.method === "POST") { form = await req.formData(); token = String(form.get("t") || token); }
    if (!UUID.test(token)) return json({ error: "Link inválido." }, 404);
    const { data: t } = await admin.from("tours").select("id,name,artist_name,upload_enabled").eq("upload_token", token).maybeSingle();
    if (!t || !t.upload_enabled) return json({ error: "Este link não está ativo. Pede um novo à Are&Be." }, 404);

    const { data: shows } = await admin.from("tour_shows").select("id,show_date,name,city,venue").eq("tour_id", t.id).order("show_date");
    if (req.method === "GET") {
      const { data: subs } = await admin.from("tour_expense_submissions").select("id,show_id,amount,category,file_name,status,reject_reason,supplier,created_at")
        .eq("tour_id", t.id).eq("source", "artista").order("created_at", { ascending: false }).limit(150);
      return json({ tour: t.name, artist: t.artist_name, shows: shows || [], categories: CATS, submissions: subs || [] });
    }
    if (req.method !== "POST" || !form) return json({ error: "Método não permitido." }, 405);

    const show = (shows || []).find((s) => s.id === String(form!.get("show_id") || ""));
    if (!show) return json({ error: "Escolhe a data da tour a que pertence a fatura." }, 400);
    const amount = Number(String(form.get("amount") || "").replace(/[.](?=[0-9]{3}([.,]|$))/g, "").replace(",", "."));
    if (!(amount > 0) || amount > 100000) return json({ error: "Indica o valor total da fatura." }, 400);
    const category = String(form.get("category") || "");
    if (!CATS.includes(category)) return json({ error: "Escolhe a categoria da despesa." }, 400);
    const vatRaw = String(form.get("vat_rate") || "");
    const vat_rate = vatRaw === "" ? null : [23, 13, 6, 0].includes(Number(vatRaw)) ? Number(vatRaw) : null;
    const invRaw = String(form.get("invoice_date") || "");
    const invoice_date = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(invRaw) ? invRaw : null;
    const supplier = String(form.get("supplier") || "").trim().slice(0, 150) || null;
    const description = String(form.get("description") || "").trim().slice(0, 500) || null;
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) return json({ error: "Junta a fotografia ou o PDF da fatura." }, 400);
    if (file.size > MAX_BYTES) return json({ error: "O ficheiro tem mais de 15 MB." }, 400);
    if (file.type && !OK_TYPES.test(file.type)) return json({ error: "Envia uma fotografia (JPG, PNG, HEIC) ou um PDF." }, 400);

    const since = new Date(Date.now() - 86400000).toISOString();
    const { count: today } = await admin.from("tour_expense_submissions").select("id", { count: "exact", head: true }).eq("tour_id", t.id).gte("created_at", since);
    if ((today || 0) >= 80) return json({ error: "Muitos envios hoje. Tenta amanhã ou fala com a Are&Be." }, 429);

    const { count: same } = await admin.from("tour_expense_submissions").select("id", { count: "exact", head: true }).eq("show_id", show.id);
    const base = `${show.show_date}-${slug(show.city || show.name || show.venue || "local")}`;
    const ext = extOf(file);
    const file_name = `${base}${(same || 0) > 0 ? `-${(same || 0) + 1}` : ""}.${ext}`;
    const path = `tour/${t.id}/${show.show_date}/${crypto.randomUUID().slice(0, 8)}-${file_name}`;
    const up = await admin.storage.from("project-files").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (up.error) return json({ error: "Não foi possível guardar o ficheiro. Tenta novamente." }, 500);
    const ins = await admin.from("tour_expense_submissions").insert({
      tour_id: t.id, show_id: show.id, file_path: path, file_name, mime: file.type || null, size: file.size,
      amount: Math.round(amount * 100) / 100, category, vat_rate, invoice_date, supplier, description, source: "artista",
    }).select("id").single();
    if (ins.error) { await admin.storage.from("project-files").remove([path]); return json({ error: "Não foi possível registar a fatura." }, 500); }
    return json({ ok: true, file_name });
  } catch (_e) {
    return json({ error: "Erro inesperado. Tenta novamente." }, 500);
  }
});
