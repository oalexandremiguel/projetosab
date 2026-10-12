// Are&Be · Plataforma interna — envio de documentos por pessoas de fora
// Funciona só com o link secreto de cada projeto (e só enquanto o link estiver ativo).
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

    const { data: p } = await admin.from("projects").select("id,name,client_name,upload_enabled,status").eq("upload_token", token).maybeSingle();
    if (!p || !p.upload_enabled || p.status === "cancelado") return json({ error: "Este link já não está ativo. Pede um novo à Are&Be." }, 404);

    if (req.method === "GET") return json({ project: p.name, client: p.client_name });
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
