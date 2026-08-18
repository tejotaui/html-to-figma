const { capture } = require('./capture');
const url = process.argv[2];
const width = parseInt(process.argv[3], 10) || 1920;
const t = Date.now();
capture(url, { width }).then((d) => {
  const total = (Date.now() - t) / 1000;
  const count = (n) => 1 + (n.children || []).reduce((a, c) => a + count(c), 0);
  console.log('TOTAL:', total.toFixed(1) + 's  |', d.width + 'x' + d.height,
              '| nós:', count(d.tree));
  console.log('\netapa          tempo    % do total');
  for (const [k, v] of Object.entries(d.stages)) {
    const s = v / 1000;
    const pct = (s / total) * 100;
    console.log('  ' + k.padEnd(13), (s.toFixed(1) + 's').padStart(7),
                '  ' + '█'.repeat(Math.round(pct / 2)) + ' ' + pct.toFixed(0) + '%');
  }
  console.log("\nSVGs:", Object.keys(d.svgData||{}).length, "| screenshots:", Object.keys(d.snapshots).length, "| imagens:", Object.keys(d.imageData).length);
}).catch((e) => console.error('FALHOU:', e.message));
