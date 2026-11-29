// Aplica a identidade do espaço parceiro (ex.: Auditório Bombeiros Pinhal Novo) aos links públicos.
// abTheme(brand, nome, chave): brand vem da base de dados (venue_series.brand); a chave guarda a escolha para a próxima abertura não piscar.
(function(){
  const T = {
    auditorio: { css: '/css/tema-auditorio.css', logo: '/img/auditorio/logo-auditorio.jpg', crest: '/img/auditorio/brasao-abvpn.webp',
      site: 'https://auditoriobombeiros.areandbe.pt/eventos', siteTxt: 'auditoriobombeiros.areandbe.pt', color: '#00285A' },
  };
  window.abTheme = function(brand, name, key){
    try{ if(key){ if(brand) localStorage.setItem('ab_theme_' + key, JSON.stringify([brand, name || ''])); else localStorage.removeItem('ab_theme_' + key); } }catch(e){}
    const t = T[brand]; if(!t || document.body.classList.contains('t-' + brand)) return;
    const f = document.createElement('link'); f.rel = 'stylesheet'; f.href = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap'; document.head.appendChild(f);
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = t.css; document.head.appendChild(l);
    document.body.classList.add('t-' + brand);
    const mt = document.querySelector('meta[name=theme-color]'); if(mt) mt.content = t.color;
    const lg = document.querySelector('.brand img'); if(lg){ lg.src = t.logo; lg.alt = name || ''; }
    const ft = document.querySelector('footer');
    if(ft) ft.innerHTML = `<img class="abvpn" src="${t.crest}" alt="Associação Humanitária dos Bombeiros Voluntários de Pinhal Novo">${(name || '').replace(/[&<>]/g, '')} · Programação Are&amp;Be · <a href="${t.site}" target="_blank" rel="noopener">${t.siteTxt}</a>`;
  };
  window.abThemeCached = function(key){ try{ const x = JSON.parse(localStorage.getItem('ab_theme_' + key) || 'null'); if(x) window.abTheme(x[0], x[1]); }catch(e){} };
})();
