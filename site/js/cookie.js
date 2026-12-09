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
  // QR do bilhete com a mascote ao centro (testado com jsQR e câmaras de telemóvel)
  const masc = new Image(); masc.src = 'img/cookie/mascote.png';
  function drawQR(cv, text){
    const px = cv.width = cv.height = 600, g = cv.getContext('2d');
    const q = qrcode(0, 'H'); q.addData(text); q.make();
    const n = q.getModuleCount(), m = 3, c = px / (n + m * 2), mid = n / 2, hole = n * 0.11;
    const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); g.fill(); };
    const fin = (r, k) => (r < 7 && k < 7) || (r < 7 && k >= n - 7) || (r >= n - 7 && k < 7);
    g.fillStyle = '#FFF8EF'; g.fillRect(0, 0, px, px); g.fillStyle = '#1E5A3C';
    for(let r = 0; r < n; r++) for(let k = 0; k < n; k++){
      if(!q.isDark(r, k) || fin(r, k)) continue;
      if(Math.abs(r + .5 - mid) < hole && Math.abs(k + .5 - mid) < hole) continue;
      rr((k + m) * c + c * .04, (r + m) * c + c * .04, c * .92 + .5, c * .92 + .5, c * .3);
    }
    for(const [r, k] of [[0, 0], [0, n - 7], [n - 7, 0]]){ const x = (k + m) * c, y = (r + m) * c;
      g.fillStyle = '#1E5A3C'; rr(x, y, 7 * c, 7 * c, c * 1.6); g.fillStyle = '#FFF8EF'; rr(x + c, y + c, 5 * c, 5 * c, c * 1.1); g.fillStyle = '#E03E2D'; rr(x + 2 * c, y + 2 * c, 3 * c, 3 * c, c * .5); }
    const s = hole * 2 * c, o = px / 2 - s / 2; g.fillStyle = '#fff'; rr(o - 4, o - 4, s + 8, s + 8, s * .28);
    const put = () => { const w = s * .92, h = w * masc.height / masc.width; g.drawImage(masc, px / 2 - w / 2, px / 2 - h / 2, w, h); };
    if(masc.complete && masc.naturalWidth) put(); else masc.addEventListener('load', put, { once:true });
  }
  window.CK = { rpc, esc, fmtDay, fmtLong, fmtHour, hm, toast, drawQR, qs: k => new URLSearchParams(location.search).get(k) };
})();
