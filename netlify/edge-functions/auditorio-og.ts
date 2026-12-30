// Auditório Bombeiros Pinhal Novo — pré-visualização dos links do espaço (WhatsApp, email…) com o logótipo do Auditório.
// O painel, a aprovação, a página de cada data e a opinião são páginas partilhadas com os outros clientes, com a imagem da Are&Be no <head>.
// Quando são abertas pelo domínio do Auditório, esta função troca a imagem, o título e a descrição. Nunca mostra dados do espetáculo.
// O painel e a aprovação só são usados pelo Auditório, por isso também mudam no endereço antigo (/parceiro.html e /aprovar.html).
// Se algo falhar, a página segue tal como está.
import type { Config, Context } from "https://edge.netlify.com";

const HOST = "auditoriobombeiros.online";
const NAME = "Auditório Bombeiros Pinhal Novo";
const IMAGE = `https://${HOST}/img/auditorio/og-logo-auditorio.jpg`;
const PANEL = ["Painel", "Pedidos, calendário e contas do Auditório e do Salão Nobre."];
const APPROVE = ["Pedido de aprovação", "Vejam os detalhes e aprovem ou recusem a data."];
const PAGES: Record<string, string[]> = {
  "/painel": PANEL, "/parceiro.html": PANEL,
  "/aprovar": APPROVE, "/aprovar.html": APPROVE,
  "/data": ["Vendas e avaliação", "O resumo desta data, sempre atualizado."],
  "/opiniao": ["A vossa opinião", "Contem-nos como correu. São 2 minutos."],
  "/publico": ["Gostou do espetáculo?", "Dê a sua opinião. É anónima e demora 1 minuto."],
};

export default async (req: Request, context: Context) => {
  const res = await context.next();
  try {
    const url = new URL(req.url), page = PAGES[url.pathname];
    const own = url.hostname === HOST || url.pathname.endsWith(".html");
    if (!page || !own || res.status !== 200 || !(res.headers.get("content-type") || "").includes("text/html")) return res;
    const title = `${page[0]} · ${NAME}`, desc = page[1];
    let html = await res.clone().text();
    const set = (attr: string, prop: string, val: string) => {
      const tag = `<meta ${attr}="${prop}" content="${val}">`, re = new RegExp(`<meta ${attr}="${prop}" content="[^"]*">`);
      html = re.test(html) ? html.replace(re, tag) : html.replace("</head>", `${tag}\n</head>`);
    };
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
      .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="/img/auditorio/logo-auditorio.jpg">`)
      .replace(/<link rel="apple-touch-icon"[^>]*>/, `<link rel="apple-touch-icon" href="/img/auditorio/logo-auditorio.jpg">`);
    set("property", "og:site_name", NAME);
    set("property", "og:title", title);
    set("property", "og:description", desc);
    set("property", "og:image", IMAGE);
    set("property", "og:image:width", "1200");
    set("property", "og:image:height", "630");
    set("property", "og:image:alt", `Logótipo do ${NAME}`);
    set("name", "twitter:image", IMAGE);
    set("name", "description", desc);
    const headers = new Headers(res.headers);
    headers.delete("content-length"); headers.delete("etag");
    headers.set("cache-control", "public, max-age=0, must-revalidate");
    return new Response(html, { status: res.status, headers });
  } catch (_e) {
    return res;
  }
};

export const config: Config = { path: ["/painel", "/parceiro.html", "/aprovar", "/aprovar.html", "/data", "/opiniao", "/publico"] };
