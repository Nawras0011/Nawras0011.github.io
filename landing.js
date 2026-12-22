// تفاصيل الزاوية: ساعة القطيف والتاريخ الهجري الآن، وحرارة القطيف الحالية من Open-Meteo إن توفرت
(() => {
  const el = document.getElementById('live');
  let temp = '';
  const tick = () => {
    const now = new Date();
    let t = '', h = '';
    try { t = now.toLocaleTimeString('ar-SA-u-nu-latn', { timeZone: 'Asia/Riyadh', hour: 'numeric', minute: '2-digit' }); } catch (e) {}
    try { h = now.toLocaleDateString('ar-SA-u-ca-islamic-umalqura-nu-latn', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) {}
    el.textContent = [t && 'الحين في القطيف ' + t, h, temp].filter(Boolean).join(' · ');
  };
  tick(); setInterval(tick, 30000);
  const ctl = 'AbortController' in window ? new AbortController() : null;
  if (ctl) setTimeout(() => ctl.abort(), 5000);
  fetch('https://api.open-meteo.com/v1/forecast?latitude=26.5585&longitude=50.01&current=temperature_2m', ctl ? { signal: ctl.signal } : {})
    .then(r => r.ok ? r.json() : null)
    .then(d => { const v = d && d.current && d.current.temperature_2m; if (typeof v === 'number') { temp = Math.round(v) + '° الحرارة'; tick(); } })
    .catch(() => {});
})();
