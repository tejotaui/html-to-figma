// Abre uma URL num Chromium de verdade e devolve a árvore de layout já medida.
// Todo o trabalho pesado acontece aqui: HTML cru não tem posição nem tamanho,
// isso só existe depois que o navegador resolve CSS, fontes e JavaScript.

const { chromium } = require('playwright');

/* ------------------------------------------------------------------ *
 * Código que roda DENTRO da página. Não tem acesso ao Node.
 * ------------------------------------------------------------------ */

function pageWalker() {
  const IGNORE = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'HEAD', 'TITLE', 'BR', 'TEMPLATE',
  ]);
  // Elementos que não dá pra reconstruir com retângulos — viram imagem.
  const RASTERIZE = new Set(['SVG', 'CANVAS', 'VIDEO', 'IFRAME']);

  let snapIndex = 0;
  const snapshots = [];
  const images = [];
  // SVGs são serializados e rasterizados por canvas, não por screenshot:
  // screenshot precisa rolar até o elemento e esperar ele parar de se mexer,
  // o que nunca acontece em site animado. Idênticos entram uma vez só.
  const svgs = [];
  const svgSeen = new Map();
  const dropped = [];
  // Maior tamanho em que cada imagem aparece — define a resolução do rasterizado.
  const imageMeta = {};
  const noteImage = (src, w, h) => {
    images.push(src);
    const cur = imageMeta[src];
    if (!cur) imageMeta[src] = { w, h };
    else { cur.w = Math.max(cur.w, w); cur.h = Math.max(cur.h, h); }
  };

  const describe = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(' ')[0] : '';
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  };
  const drop = (el, reason, extra) => {
    dropped.push({ el: describe(el), reason, ...extra });
    return null;
  };

  const parseColor = (str) => {
    if (!str || str === 'none' || str === 'transparent') return null;
    const m = str.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (p.length < 3 || p.some(Number.isNaN)) return null;
    const a = p.length > 3 ? p[3] : 1;
    if (a === 0) return null;
    return { r: p[0] / 255, g: p[1] / 255, b: p[2] / 255, a };
  };

  // Quebra a lista de stops respeitando os parênteses das funções de cor.
  const splitTop = (str) => {
    const out = [];
    let depth = 0, cur = '';
    for (const ch of str) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };

  const parseGradient = (str) => {
    const m = str.match(/^(linear|radial)-gradient\((.*)\)$/s);
    if (!m) return null;
    const parts = splitTop(m[2]);
    let angle = 180;
    if (/^-?[\d.]+deg$/.test(parts[0])) angle = parseFloat(parts.shift());
    else if (/^to\s/.test(parts[0])) {
      const dir = parts.shift().replace('to ', '').trim();
      angle = { top: 0, right: 90, bottom: 180, left: 270,
                'top right': 45, 'bottom right': 135,
                'bottom left': 225, 'top left': 315 }[dir] ?? 180;
    }
    const stops = [];
    parts.forEach((p, i) => {
      const cm = p.match(/(rgba?\([^)]+\)|#[0-9a-f]{3,8})\s*([\d.]+%)?/i);
      if (!cm) return;
      const color = parseColor(cm[1]) || (cm[1][0] === '#' ? hexColor(cm[1]) : null);
      if (!color) return;
      const pos = cm[2] ? parseFloat(cm[2]) / 100 : (i / Math.max(1, parts.length - 1));
      stops.push({ color, pos });
    });
    if (stops.length < 2) return null;
    return { type: m[1], angle, stops };
  };

  const hexColor = (h) => {
    h = h.slice(1);
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (h.length < 6) return null;
    return {
      r: parseInt(h.slice(0, 2), 16) / 255,
      g: parseInt(h.slice(2, 4), 16) / 255,
      b: parseInt(h.slice(4, 6), 16) / 255,
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  };

  const parseShadows = (str) => {
    if (!str || str === 'none') return [];
    return splitTop(str).map((s) => {
      const inset = /inset/.test(s);
      const color = parseColor(s);
      const nums = (s.match(/-?[\d.]+px/g) || []).map(parseFloat);
      if (nums.length < 2 || !color) return null;
      return { color, x: nums[0], y: nums[1], blur: nums[2] || 0, spread: nums[3] || 0, inset };
    }).filter(Boolean);
  };

  const bgImageUrl = (str) => {
    const m = str && str.match(/url\(["']?(.*?)["']?\)/);
    return m ? m[1] : null;
  };

  const round = (n) => Math.round(n * 100) / 100;

  function styleOf(el, cs, rect) {
    const radius = ['borderTopLeftRadius', 'borderTopRightRadius',
                    'borderBottomRightRadius', 'borderBottomLeftRadius']
      .map((k) => {
        const v = parseFloat(cs[k]) || 0;
        // Porcentagem vira pill; limita ao menor lado como o Figma faz.
        return cs[k].includes('%') ? Math.min(rect.width, rect.height) / 2 : v;
      });

    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((s) => ({
      w: parseFloat(cs['border' + s + 'Width']) || 0,
      color: parseColor(cs['border' + s + 'Color']),
      style: cs['border' + s + 'Style'],
    }));
    const visible = sides.filter((s) => s.w > 0 && s.color && s.style !== 'none');
    const uniform = visible.length === 4 &&
      visible.every((s) => s.w === visible[0].w &&
        JSON.stringify(s.color) === JSON.stringify(visible[0].color));

    return {
      radius,
      fill: parseColor(cs.backgroundColor),
      gradient: parseGradient(cs.backgroundImage),
      border: uniform ? { w: visible[0].w, color: visible[0].color } : null,
      shadows: parseShadows(cs.boxShadow),
      // Elemento em opacity:0 quase sempre é animação de scroll que não
      // disparou — captura visível. Fixed em opacity:0 é modal/overlay: some.
      opacity: parseFloat(cs.opacity) === 0 && cs.position !== 'fixed'
        ? 1 : parseFloat(cs.opacity),
      clip: cs.overflow === 'hidden' || cs.overflowY === 'hidden',
    };
  }

  function textStyleOf(cs) {
    return {
      family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      size: parseFloat(cs.fontSize) || 16,
      weight: parseInt(cs.fontWeight, 10) || 400,
      italic: cs.fontStyle === 'italic',
      color: parseColor(cs.color) || { r: 0, g: 0, b: 0, a: 1 },
      lineHeight: cs.lineHeight === 'normal' ? null : parseFloat(cs.lineHeight),
      letterSpacing: cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing) || 0,
      align: cs.textAlign,
      transform: cs.textTransform,
      decoration: cs.textDecorationLine,
    };
  }

  function walk(el) {
    if (IGNORE.has(el.tagName)) return null;

    const cs = getComputedStyle(el);
    if (cs.display === 'none') return drop(el, 'display:none');
    if (cs.visibility === 'hidden') return drop(el, 'visibility:hidden');

    const rect = el.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    // Caixa sem tamanho não some com os filhos junto: <picture>, wrappers de
    // float e spans de layout têm altura zero mas carregam conteúdo visível.
    if (w <= 0 || h <= 0) {
      drop(el, 'tamanho zero', { w, h });
      const inner = [];
      for (const child of el.childNodes) {
        if (child.nodeType !== 1) continue;
        const sub = walk(child);
        if (!sub) continue;
        // Achatar aqui é obrigatório: caixa sem tamanho dentro de outra caixa
        // sem tamanho geraria um nó sem tag, que quebra o plugin.
        if (sub.passthrough) inner.push(...sub.children);
        else inner.push(sub);
      }
      return inner.length ? { passthrough: true, children: inner } : null;
    }
    if (rect.bottom + scrollY < -2000) return drop(el, 'fora da página');

    el.setAttribute('data-h2f-seen', '1');

    const x = rect.left + scrollX;
    const y = rect.top + scrollY;

    const node = {
      tag: el.tagName.toLowerCase(),
      name: el.getAttribute('aria-label') || el.id || el.className?.baseVal ||
            (typeof el.className === 'string' ? el.className.split(' ')[0] : '') || null,
      x: round(x), y: round(y), w: round(w), h: round(h),
      style: styleOf(el, cs, rect),
      children: [],
    };

    // SVG: serializa o markup e rasteriza depois, fora da página.
    if (el.tagName.toLowerCase() === 'svg') {
      try {
        const clone = el.cloneNode(true);
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        if (!clone.getAttribute('viewBox')) {
          const vb = el.viewBox?.baseVal;
          clone.setAttribute('viewBox',
            vb && vb.width ? `${vb.x} ${vb.y} ${vb.width} ${vb.height}` : `0 0 ${w} ${h}`);
        }
        clone.setAttribute('width', String(w));
        clone.setAttribute('height', String(h));
        // Ícone com fill="currentColor" fica preto se sair sem a cor herdada.
        clone.style.color = cs.color;
        const markup = new XMLSerializer().serializeToString(clone);

        let idx = svgSeen.get(markup);
        if (idx === undefined) {
          idx = svgs.length;
          svgs.push({ markup, w, h });
          svgSeen.set(markup, idx);
        }
        node.svg = idx;
        return node;
      } catch {
        return drop(el, 'svg ilegível');
      }
    }

    // Canvas, vídeo e iframe ainda precisam de screenshot de verdade.
    if (RASTERIZE.has(el.tagName.toUpperCase())) {
      const idx = snapIndex++;
      el.setAttribute('data-h2f-snap', String(idx));
      node.snapshot = idx;
      return node;
    }

    if (el.tagName === 'IMG') {
      const src = el.currentSrc || el.src;
      if (src && !src.startsWith('data:')) {
        node.image = src;
        noteImage(src, w, h);
      } else if (src) {
        node.imageData = src;
      }
      node.objectFit = cs.objectFit;
      return node;
    }

    const bgUrl = bgImageUrl(cs.backgroundImage);
    if (bgUrl && !node.style.gradient) {
      if (bgUrl.startsWith('data:')) node.imageData = bgUrl;
      else { node.image = bgUrl; noteImage(bgUrl, w, h); }
      node.objectFit = cs.backgroundSize === 'contain' ? 'contain' : 'cover';
    }

    // Percorre filhos: nós de texto viram caixas de texto próprias,
    // o que resolve conteúdo misto tipo <p>oi <b>mundo</b></p>.
    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        const raw = child.textContent;
        if (!raw || !raw.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(child);
        const r = range.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        node.children.push({
          tag: '#text',
          name: raw.trim().slice(0, 40),
          x: round(r.left + scrollX), y: round(r.top + scrollY),
          w: round(r.width), h: round(r.height),
          text: raw.replace(/\s+/g, ' ').trim(),
          textStyle: textStyleOf(cs),
          children: [],
        });
      } else if (child.nodeType === 1) {
        const sub = walk(child);
        if (!sub) continue;
        // Caixa sem tamanho não vira frame: os filhos sobem pro avô.
        if (sub.passthrough) node.children.push(...sub.children);
        else node.children.push(sub);
      }
    }

    return node;
  }

  const body = document.body;
  const tree = walk(body);
  const pageBg = parseColor(getComputedStyle(body).backgroundColor) ||
                 parseColor(getComputedStyle(document.documentElement).backgroundColor) ||
                 { r: 1, g: 1, b: 1, a: 1 };

  // Cobertura: o que o navegador considera visível e o extrator não pegou.
  const missed = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (IGNORE.has(el.tagName)) continue;
    if (el.hasAttribute('data-h2f-seen')) continue;
    if (el.closest('[data-h2f-snap]')) continue; // dentro de algo rasterizado
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    missed.push(describe(el));
  }

  return {
    title: document.title,
    url: location.href,
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
    background: pageBg,
    tree,
    images: [...new Set(images)],
    imageMeta,
    svgs,
    snapshotCount: snapIndex,
    diagnostics: { dropped, missed },
  };
}

/* ------------------------------------------------------------------ *
 * Orquestração no Node
 * ------------------------------------------------------------------ */

async function capture(url, opts = {}) {
  const width = opts.width || 1440;
  const maxImageBytes = opts.maxImageBytes || 2_000_000;

  // Cronômetro por etapa: sem isso, otimizar vira chute.
  const stages = {};
  let mark = Date.now();
  const stage = (nome) => {
    stages[nome] = Date.now() - mark;
    mark = Date.now();
  };

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    // 1x de propósito: a nitidez vem da rasterização de SVG e imagens, que é
    // feita à parte. Em 2x a viewport esticada consome memória à toa.
    deviceScaleFactor: 1,
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  try {
    // Espera em camadas. `networkidle` sozinho estoura em qualquer site com
    // analytics ou chat, que ficam abrindo conexão pra sempre — então ele é
    // só um bônus opcional, nunca o critério de parada.
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    stage('abrir');

    // Mata animação e transição. Duas razões: revelações de scroll saltam
    // direto pro estado final em vez de rodar 800ms cada, e nada fica se
    // mexendo na hora de medir.
    await page.addStyleTag({
      content: `*, *::before, *::after {
        animation-duration: .001s !important;
        animation-delay: 0s !important;
        transition-duration: .001s !important;
        transition-delay: 0s !important;
        scroll-behavior: auto !important;
      }
      [data-aos], .wow, .reveal, [data-scroll], .fade-in, .animate {
        opacity: 1 !important;
        transform: none !important;
        visibility: visible !important;
      }`,
    }).catch(() => {});
    stage('estilo');

    // Estica a viewport até a altura da página. Isso faz todo
    // IntersectionObserver disparar de uma vez — frameworks como Framer e Next
    // só montam a seção quando ela "entra na tela". Rolar em passos é lento e
    // deixa seção pra trás; esticar resolve tudo numa tacada.
    const JANELA = 9000;
    let altura = await page.evaluate(() => document.documentElement.scrollHeight);

    for (let volta = 0; volta < 4; volta++) {
      const topo = Math.min(altura, JANELA);
      await page.setViewportSize({ width, height: topo });
      await page.waitForTimeout(700);

      // Página mais alta que a janela gigante: varre o resto em saltos grandes.
      if (altura > JANELA) {
        for (let y = 0; y < altura; y += JANELA) {
          await page.evaluate((v) => window.scrollTo(0, v), y);
          await page.waitForTimeout(220);
        }
      }

      const nova = await page.evaluate(() => document.documentElement.scrollHeight);
      const cresceu = nova > altura + 50;
      altura = nova;
      if (!cresceu) break;
    }

    // Volta ao tamanho real antes de medir: com a viewport gigante, tudo que
    // usa 100vh viraria um bloco de 9000px de altura.
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(700);
    stage('rolar');

    // fonts.ready pode nunca resolver se uma fonte falhou — corrida com teto.
    await Promise.race([
      page.evaluate(() => document.fonts.ready),
      page.waitForTimeout(3000),
    ]);
    stage('fontes');

    const data = await page.evaluate(pageWalker);
    stage('medir');

    // Rasteriza um lote inteiro dentro da página, numa ida só. Tudo vira PNG
    // porque o createImage() do Figma não aceita SVG, WebP nem AVIF.
    const rasterize = (itens) => page.evaluate(async (lista) => {
      const um = async ({ dataUrl, w, h }) => {
        const img = new Image();
        const ok = await new Promise((resolve) => {
          img.onload = () => resolve(true);
          img.onerror = () => resolve(false);
          img.src = dataUrl;
        });
        if (!ok) return null;

        const natW = img.naturalWidth || w || 64;
        const natH = img.naturalHeight || h || 64;
        const escala = Math.min(Math.max((w * 2) / natW, 1), 4);
        const cw = Math.min(Math.round(natW * escala), 3000);
        const ch = Math.min(Math.round(natH * escala), 3000);
        if (cw < 1 || ch < 1) return null;

        const canvas = document.createElement('canvas');
        canvas.width = cw; canvas.height = ch;
        canvas.getContext('2d').drawImage(img, 0, 0, cw, ch);
        try {
          return canvas.toDataURL('image/png').split(',')[1];
        } catch {
          return null;
        }
      };
      return Promise.all(lista.map((it) => um(it).catch(() => null)));
    }, itens);

    // SVGs: já vieram serializados, não precisam de screenshot nenhum.
    data.svgData = {};
    if (data.svgs.length) {
      const lote = data.svgs.map((s) => ({
        dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s.markup),
        w: s.w, h: s.h,
      }));
      const png = await rasterize(lote);
      png.forEach((b64, i) => { if (b64) data.svgData[i] = b64; });
    }

    // Canvas, vídeo e iframe: aqui screenshot é inevitável, mas são poucos.
    data.snapshots = {};
    for (let i = 0; i < data.snapshotCount; i++) {
      try {
        const el = page.locator(`[data-h2f-snap="${i}"]`).first();
        const buf = await el.screenshot({ timeout: 3000, animations: 'disabled' });
        data.snapshots[i] = buf.toString('base64');
      } catch {
        /* elemento instável ou fora da tela — segue sem ele */
      }
    }
    stage('rasterizar');

    // Baixa as imagens reusando os cookies e o referer da própria sessão, e
    // converte tudo pra PNG: o createImage() do Figma só aceita PNG, JPEG e GIF,
    // e a web hoje é quase toda SVG, WebP e AVIF.
    data.imageData = {};
    const meta = data.imageMeta || {};

    const fetchOne = async (src) => {
      try {
        const res = await context.request.get(src, { timeout: 15000 });
        if (!res.ok()) return null;
        const buf = await res.body();
        if (!buf.length || buf.length > maxImageBytes) return null;
        const mime = (res.headers()['content-type'] || 'image/png').split(';')[0].trim();
        return { src, b64: buf.toString('base64'), mime };
      } catch {
        return null;
      }
    };

    // Em paralelo, mas em lotes, pra não abrir 200 conexões de uma vez.
    const fetched = [];
    for (let i = 0; i < data.images.length; i += 8) {
      const lote = await Promise.all(data.images.slice(i, i + 8).map(fetchOne));
      fetched.push(...lote.filter(Boolean));
    }

    // Converte todas de uma vez. Uma ida à página por imagem custava 74s
    // num site real; em lote isso vira poucos segundos.
    for (let i = 0; i < fetched.length; i += 30) {
      const bloco = fetched.slice(i, i + 30);
      const png = await rasterize(bloco.map((it) => {
        const size = meta[it.src] || { w: 0, h: 0 };
        return { dataUrl: `data:${it.mime};base64,${it.b64}`, w: size.w, h: size.h };
      }));
      png.forEach((b64, j) => { if (b64) data.imageData[bloco[j].src] = b64; });
    }
    stage('imagens');
    data.stages = stages;

    delete data.images;
    delete data.imageMeta;
    delete data.snapshotCount;
    delete data.svgs;
    return data;
  } finally {
    await browser.close();
  }
}

module.exports = { capture };
