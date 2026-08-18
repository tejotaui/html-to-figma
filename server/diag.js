const { capture } = require('./capture');
const url = process.argv[2];
capture(url, { width: 1440 }).then((d) => {
  const { dropped, missed } = d.diagnostics;
  const count = (n) => 1 + (n.children || []).reduce((a, c) => a + count(c), 0);
  const capturados = count(d.tree);

  const tally = (arr, key) => {
    const m = new Map();
    for (const it of arr) {
      const k = typeof it === 'string' ? it : it[key];
      m.set(k, (m.get(k) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };

  console.log('capturados        :', capturados);
  console.log('descartados       :', dropped.length);
  console.log('visiveis perdidos :', missed.length);
  const total = capturados + missed.length;
  console.log('COBERTURA         :', ((capturados / total) * 100).toFixed(1) + '%');

  console.log('\n--- motivos do descarte ---');
  tally(dropped, 'reason').forEach(([k, v]) => console.log(String(v).padStart(5), k));

  console.log('\n--- elementos visiveis que escaparam (top 20) ---');
  tally(missed).slice(0, 20).forEach(([k, v]) => console.log(String(v).padStart(5), k));

  console.log('\n--- descartados por tamanho zero, quem sao (top 15) ---');
  tally(dropped.filter((x) => x.reason === 'tamanho zero'), 'el')
    .slice(0, 15).forEach(([k, v]) => console.log(String(v).padStart(5), k));
}).catch((e) => console.error('FALHOU:', e.message));
