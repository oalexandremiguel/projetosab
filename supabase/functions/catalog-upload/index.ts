// Are&Be · Plataforma interna — carregamento de fotografias e estatísticas pelos criadores/artistas (link privado)
// GET  ?t=<token> → dados do perfil e envios anteriores
// POST multipart (t, kind, network, format, métricas, post_date, brand, caption, post_url, file[]) → fica pendente de aprovação
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORMATS: Record<string, string[]> = { instagram: ["publicacao", "reel", "story"], tiktok: ["publicacao", "reel", "story"], youtube: ["mencao"] };
const METRICS = ["reach", "views", "impressions", "likes", "comments", "shares", "saves", "clicks"];
const MAX_BYTES = 20 * 1024 * 1024;
const OK_TYPES = /^image[/](jpeg|png|webp|heic|heif|gif)$/i;
const extOf = (f: File) => { const m = (f.name || "").match(/[.]([a-zA-Z0-9]{2,5})$/); if (m) return m[1].toLowerCase(); return f.type.includes("png") ? "png" : f.type.includes("webp") ? "webp" : "jpg"; };
const int = (v: FormDataEntryValue | null) => { const s = String(v ?? "").replace(/[\s.]/g, "").replace(",", "."); if (!s) return null; const n = Math.round(Number(s)); return Number.isFinite(n) && n >= 0 && n < 2e9 ? n : null; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const url = new URL(req.url);
    let token = url.searchParams.get("t") || "";
    let form: FormData | null = null;
    if (req.method === "POST") { form = await req.formData(); token = String(form.get("t") || token); }
    if (!UUID.test(token)) return json({ error: "Link inválido." }, 404);
    const { data: it } = await admin.from("catalog_items").select("id,name,kind,upload_enabled").eq("upload_token", token).maybeSingle();
    if (!it || !it.upload_enabled) return json({ error: "Este link não está ativo. Pede um novo à Are&Be." }, 404);
    const statsAllowed = it.kind === "criador";

    if (req.method === "GET") {
      const { data: subs } = await admin.from("catalog_media").select("id,kind,network,format,file_name,status,reject_reason,brand,post_date,views,reach,created_at")
        .eq("item_id", it.id).eq("source", "criador").order("created_at", { ascending: false }).limit(200);
      return json({ name: it.name, kind: it.kind, stats: statsAllowed, formats: FORMATS, submissions: subs || [] });
    }
    if (req.method !== "POST" || !form) return json({ error: "Método não permitido." }, 405);

    const kind = String(form.get("kind") || "");
    if (kind !== "foto" && !(kind === "estatistica" && statsAllowed)) return json({ error: "Escolhe o que vais enviar." }, 400);
    const files = form.getAll("file").filter((f) => f instanceof File && f.size) as File[];
    if (!files.length) return json({ error: kind === "foto" ? "Escolhe pelo menos uma fotografia." : "Junta a captura de ecrã das estatísticas." }, 400);
    if (files.length > (kind === "foto" ? 15 : 4)) return json({ error: "Demasiados ficheiros de uma vez." }, 400);
    for (const f of files) {
      if (f.size > MAX_BYTES) return json({ error: `${f.name}: tem mais de 20 MB.` }, 400);
      if (f.type && !OK_TYPES.test(f.type)) return json({ error: `${f.name}: envia imagens (JPG, PNG, HEIC ou WEBP).` }, 400);
    }
    let network: string | null = null, format: string | null = null;
    const row: Record<string, unknown> = {};
    if (kind === "estatistica") {
      network = String(form.get("network") || "");
      format = String(form.get("format") || "");
      if (!FORMATS[network]) return json({ error: "Escolhe a rede social." }, 400);
      if (!FORMATS[network].includes(format)) return json({ error: "Escolhe o tipo de conteúdo." }, 400);
      for (const k of METRICS) row[k] = int(form.get(k));
      if (row.views == null && row.reach == null && row.impressions == null) return json({ error: "Indica pelo menos as visualizações ou o alcance." }, 400);
    }
    const pd = String(form.get("post_date") || "");
    row.post_date = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(pd) ? pd : null;
    row.brand = String(form.get("brand") || "").trim().slice(0, 120) || null;
    row.caption = String(form.get("caption") || "").trim().slice(0, 500) || null;
    const pu = String(form.get("post_url") || "").trim();
    row.post_url = /^https?:[/][/]/.test(pu) ? pu.slice(0, 500) : null;

    const since = new Date(Date.now() - 86400000).toISOString();
    const { count } = await admin.from("catalog_media").select("id", { count: "exact", head: true }).eq("item_id", it.id).eq("source", "criador").gte("created_at", since);
    if ((count || 0) + files.length > 150) return json({ error: "Muitos envios hoje. Tenta amanhã ou fala com a Are&Be." }, 429);

    const saved: string[] = [];
    for (const f of files) {
      const path = `${it.id}/${kind}/${crypto.randomUUID()}.${extOf(f)}`;
      const up = await admin.storage.from("catalog").upload(path, f, { contentType: f.type || "image/jpeg", upsert: false });
      if (up.error) { if (saved.length) await admin.storage.from("catalog").remove(saved); return json({ error: "Não foi possível guardar o ficheiro. Tenta novamente." }, 500); }
      saved.push(path);
    }
    // fotografias: uma linha por foto · estatística: uma linha, com as capturas extra em extra_paths
    const rows = kind === "foto"
      ? saved.map((path, i) => ({ item_id: it.id, kind, file_path: path, file_name: files[i].name?.slice(0, 160) || null, mime: files[i].type || null, size: files[i].size, source: "criador", status: "pendente", ...row }))
      : [{ item_id: it.id, kind, network, format, file_path: saved[0], extra_paths: saved.slice(1), file_name: files[0].name?.slice(0, 160) || null, mime: files[0].type || null, size: files[0].size, source: "criador", status: "pendente", ...row }];
    const ins = await admin.from("catalog_media").insert(rows).select("id");
    if (ins.error) { await admin.storage.from("catalog").remove(saved); return json({ error: "Não foi possível registar o envio." }, 500); }

    const { data: admins } = await admin.from("profiles").select("id").eq("status", "ativo").eq("role", "admin");
    const what = kind === "foto" ? `${files.length} fotografia${files.length > 1 ? "s" : ""}` : `estatísticas de ${network === "youtube" ? "YouTube" : network === "tiktok" ? "TikTok" : "Instagram"}`;
    if (admins?.length) await admin.from("notifications").insert(admins.map((a: any) => ({ user_id: a.id, kind: "upload", title: `Catálogo · ${it.name}`, body: `Enviou ${what} para aprovar.`, url: `#/catalogo/${it.id}` })));
    return json({ ok: true, count: files.length });
  } catch (_e) {
    return json({ error: "Erro inesperado. Tenta novamente." }, 500);
  }
});
