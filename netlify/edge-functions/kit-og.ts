// Are&Be · Plataforma interna — pré-visualização dos links do Catálogo (WhatsApp, LinkedIn, email…)
// A página kit.html é montada no browser, por isso quem gera a miniatura só via a imagem genérica.
// Esta função lê o item pelo token (?t=) e põe no <head> o nome, a descrição e a foto de capa do item.
// Se algo falhar, a página segue tal como está.
import type { Config, Context } from "https://edge.netlify.com";

const SUPABASE_URL = "https://frnpnrfmcifsicvggkoz.supabase.co";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZybnBucmZtY2lmc2ljdmdna296Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE1NDk3NzMsImV4cCI6MjEwNzEyNTc3M30.oO5hhLtW35HohJhX1mZLLoAnKrAYoqDGhzacDnMAcFI";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND: Record<string, string> = { criador: "Media kit", artista: "Artista", espetaculo: "Artista", campanha: "", projeto: "", servico: "" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s);
const storage = (p: string) => `${SUPABASE_URL}/storage/v1/object/public/catalog/${p.split("/").map(encodeURIComponent).join("/")}`;
// posição do recorte a partir do enquadramento escolhido para a capa (ex.: "50% 35%")
const cropPos = (hp?: string) => { const y = Number((hp || "").split(/\s+/)[1]?.replace("%", "")); return Number.isFinite(y) ? (y <= 20 ? "top" : y >= 80 ? "bottom" : "center") : "center"; };

export default async (req: Request, context: Context) => {
  const res = await context.next();
  try {
    const url = new URL(req.url);
    const token = url.searchParams.get("t") || "";
    if (!UUID.test(token) || !(res.headers.get("content-type") || "").includes("text/html")) return res;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_media_kit`, {
      method: "POST", signal: ctl.signal,
      headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_token: token }),
    }).finally(() => clearTimeout(timer));
    if (!r.ok) return res;
    const d = await r.json();
    if (!d || !d.name) return res;

    const photo = d.cover_path || (d.media || []).find((m: any) => m.kind === "foto")?.path;
    const image = photo
      ? `${url.origin}/.netlify/images?url=${encodeURIComponent(storage(photo))}&w=1200&h=630&fit=cover&position=${cropPos(d.hero_pos)}&fm=jpg&q=82`
      : `${url.origin}/og-image.png`;
    const label = KIND[d.kind] ?? "";
    const title = `${d.name}${label ? " · " + label : ""} · Are&Be`;
    const desc = clip(String(d.tagline || d.bio || "").replace(/\s+/g, " ").trim(), 200) || "Are&Be";

    let html = await res.text();
    const set = (prop: string, val: string) => {
      const re = new RegExp(`<meta property="${prop}" content="[^"]*">`);
      const tag = `<meta property="${prop}" content="${esc(val)}">`;
      html = re.test(html) ? html.replace(re, tag) : html.replace("</head>", `${tag}\n</head>`);
    };
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
    set("og:title", title);
    set("og:description", desc);
    set("og:image", image);
    set("og:image:width", "1200");
    set("og:image:height", "630");
    set("og:url", url.toString());
    html = html.replace("</head>", `<meta name="twitter:card" content="summary_large_image">\n<meta name="description" content="${esc(desc)}">\n</head>`);

    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.set("cache-control", "public, max-age=0, must-revalidate");
    return new Response(html, { status: res.status, headers });
  } catch (_e) {
    return res;
  }
};

export const config: Config = { path: "/kit.html" };
