/* Are&Be · Inscrições em eventos — funções comuns das páginas públicas (RPC, QR do bilhete, datas) */
(function(){
  const C = window.ARE_BE_CONFIG || {};
  async function rpc(fn, args){
    if(window.__RPC_MOCK) return window.__RPC_MOCK(fn, args);
    const r = await fetch(`${C.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method:'POST', headers:{ apikey:C.SUPABASE_ANON_KEY, Authorization:'Bearer ' + C.SUPABASE_ANON_KEY, 'Content-Type':'application/json' }, body: JSON.stringify(args || {}) });
    const t = await r.text(); let d = null; try{ d = t ? JSON.parse(t) : null; }catch(e){}
    if(!r.ok) throw new Error((d && (d.message || d.hint)) || 'Não foi possível ligar. Tenta outra vez.');
    return d;
  }
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const tz = { timeZone:'Europe/Lisbon' };
  const MES = ['JAN','FEV','MAR','ABR','MAI','JUN','JUL','AGO','SET','OUT','NOV','DEZ'];
  const fmtDay = iso => { const [d, m] = new Date(iso).toLocaleDateString('en-GB', { ...tz, day:'numeric', month:'numeric' }).split('/'); return `${+d} ${MES[+m - 1]}`; };
  const fmtLong = iso => new Date(iso).toLocaleDateString('pt-PT', { ...tz, weekday:'long', day:'numeric', month:'long' });
  const fmtHour = iso => new Date(iso).toLocaleTimeString('pt-PT', { ...tz, hour:'2-digit', minute:'2-digit' }).replace(':', 'H');
  const hm = iso => new Date(iso).toLocaleTimeString('pt-PT', { ...tz, hour:'2-digit', minute:'2-digit' });
  function toast(m){ const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role','status'); d.textContent = m; document.body.appendChild(d); setTimeout(() => d.remove(), 4200); }
  // QR do bilhete com o logo Vigor ao centro (testado com jsQR e câmaras de telemóvel)
  const masc = new Image(); masc.src = 'img/cookie/vigor.png';
  function drawQR(cv, text){
    const px = cv.width = cv.height = 600, g = cv.getContext('2d');
    const q = qrcode(0, 'H'); q.addData(text); q.make();
    const n = q.getModuleCount(), m = 3, c = px / (n + m * 2), mid = n / 2, hw = n * 0.21, hh = n * 0.085;
    const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); g.fill(); };
    const fin = (r, k) => (r < 7 && k < 7) || (r < 7 && k >= n - 7) || (r >= n - 7 && k < 7);
    g.fillStyle = '#FFF8EF'; g.fillRect(0, 0, px, px); g.fillStyle = '#1E5A3C';
    for(let r = 0; r < n; r++) for(let k = 0; k < n; k++){
      if(!q.isDark(r, k) || fin(r, k)) continue;
      if(Math.abs(r + .5 - mid) < hh && Math.abs(k + .5 - mid) < hw) continue;
      rr((k + m) * c + c * .04, (r + m) * c + c * .04, c * .92 + .5, c * .92 + .5, c * .3);
    }
    for(const [r, k] of [[0, 0], [0, n - 7], [n - 7, 0]]){ const x = (k + m) * c, y = (r + m) * c;
      g.fillStyle = '#1E5A3C'; rr(x, y, 7 * c, 7 * c, c * 1.6); g.fillStyle = '#FFF8EF'; rr(x + c, y + c, 5 * c, 5 * c, c * 1.1); g.fillStyle = '#E03E2D'; rr(x + 2 * c, y + 2 * c, 3 * c, 3 * c, c * .5); }
    const bw = hw * 2 * c, bh = hh * 2 * c; g.fillStyle = '#fff'; rr(px / 2 - bw / 2 - 4, px / 2 - bh / 2 - 4, bw + 8, bh + 8, bh * .3);
    const put = () => { const w = bw * .84, h = w * masc.height / masc.width; g.drawImage(masc, px / 2 - w / 2, px / 2 - h / 2, w, h); };
    if(masc.complete && masc.naturalWidth) put(); else masc.addEventListener('load', put, { once:true });
  }
  // neve: flocos pequenos a cair devagar; desliga com "reduzir movimento" e quando a página está escondida
  function snow(max){
    if(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = document.createElement('canvas'); cv.className = 'snow'; cv.setAttribute('aria-hidden', 'true'); document.body.prepend(cv);
    const g = cv.getContext('2d'); let W, H, F = []; const dpr = Math.min(2, window.devicePixelRatio || 1);
    const flake = any => ({ x: Math.random() * W, y: any ? Math.random() * H : -8, r: .8 + Math.random() * 2.4, v: .25 + Math.random() * .6, a: Math.random() * 6.28, w: .4 + Math.random() * .8 });
    const size = () => { W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); const n = Math.round((W < 640 ? .5 : 1) * (max || 50)); while(F.length < n) F.push(flake(true)); F.length = n; };
    size(); addEventListener('resize', size);
    (function tick(){ if(!document.hidden){ g.clearRect(0, 0, W, H);
      for(const f of F){ f.y += f.v; f.a += .01; f.x += Math.sin(f.a) * f.w * .3; if(f.y > H + 8) Object.assign(f, flake(false));
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.283); g.fillStyle = 'rgba(255,255,255,.95)'; g.shadowColor = 'rgba(30,90,60,.35)'; g.shadowBlur = 2; g.fill(); } }
      requestAnimationFrame(tick); })();
  }
  const WAVE = '<svg class="wave" viewBox="0 0 1440 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 52 C 90 22 150 78 240 60 C 330 42 360 6 450 16 C 540 26 560 86 660 78 C 760 70 790 24 880 28 C 980 32 1000 84 1100 78 C 1200 72 1230 20 1320 26 C 1380 30 1410 46 1440 42 L1440 100 L0 100 Z"/></svg>';
  window.CK = { rpc, snow, WAVE, esc, fmtDay, fmtLong, fmtHour, hm, toast, drawQR, qs: k => new URLSearchParams(location.search).get(k) };
})();
