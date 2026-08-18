// html→figma — thread principal.
// Recebe a árvore de layout já medida e constrói os nós do Figma.

figma.showUI(__html__, { width: 420, height: 520, themeColors: true });

/* ---------------- fontes ---------------- */

// Peso CSS → nome de estilo no Figma.
const WEIGHT_NAMES = {
  100: 'Thin', 200: 'Extra Light', 300: 'Light', 400: 'Regular',
  500: 'Medium', 600: 'Semi Bold', 700: 'Bold', 800: 'Extra Bold', 900: 'Black',
};
const FALLBACK = 'Inter';

let fontIndex = null;   // family → Set(styles)
const loaded = new Set();

async function buildFontIndex() {
  if (fontIndex) return;
  fontIndex = new Map();
  const all = await figma.listAvailableFontsAsync();
  for (const f of all) {
    if (!fontIndex.has(f.fontName.family)) fontIndex.set(f.fontName.family, new Set());
    fontIndex.get(f.fontName.family).add(f.fontName.style);
  }
}

// Acha o estilo mais próximo do que o site pedia, dentro do que o Figma tem.
function resolveFont(family, weight, italic) {
  const fam = fontIndex.has(family) ? family : FALLBACK;
  const styles = fontIndex.get(fam) || new Set(['Regular']);

  const want = WEIGHT_NAMES[Math.round(weight / 100) * 100] || 'Regular';
  const candidates = [];
  if (italic) {
    candidates.push(want === 'Regular' ? 'Italic' : want + ' Italic');
  }
  candidates.push(want);

  // Vizinhos de peso, do mais próximo pro mais distante.
  const order = [400, 500, 300, 600, 700, 200, 800, 100, 900];
  for (const w of order) candidates.push(WEIGHT_NAMES[w]);
  candidates.push('Regular');

  for (const c of candidates) if (styles.has(c)) return { family: fam, style: c };
  return { family: fam, style: [...styles][0] };
}

async function loadFont(fontName) {
  const key = fontName.family + '|' + fontName.style;
  if (loaded.has(key)) return true;
  try {
    await figma.loadFontAsync(fontName);
    loaded.add(key);
    return true;
  } catch {
    return false;
  }
}

/* ---------------- conversões ---------------- */

const rgb = (c) => ({ r: c.r, g: c.g, b: c.b });

const solid = (c) => ({ type: 'SOLID', color: rgb(c), opacity: c.a });

function gradientPaint(g, w, h) {
  // O Figma descreve gradiente por matriz de transformação; converte o ângulo
  // CSS (0° = pra cima, sentido horário) pro vetor equivalente.
  const rad = ((g.angle - 90) * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  return {
    type: g.type === 'radial' ? 'GRADIENT_RADIAL' : 'GRADIENT_LINEAR',
    gradientTransform: [[cos, sin, 0.5 - (cos + sin) / 2], [-sin, cos, 0.5 - (cos - sin) / 2]],
    gradientStops: g.stops.map((s) => ({
      position: Math.max(0, Math.min(1, s.pos)),
      color: { r: s.color.r, g: s.color.g, b: s.color.b, a: s.color.a },
    })),
  };
}

function effectsFrom(shadows) {
  return shadows.slice(0, 4).map((s) => ({
    type: s.inset ? 'INNER_SHADOW' : 'DROP_SHADOW',
    color: { r: s.color.r, g: s.color.g, b: s.color.b, a: s.color.a },
    offset: { x: s.x, y: s.y },
    radius: Math.max(0, s.blur),
    spread: s.spread || 0,
    visible: true,
    blendMode: 'NORMAL',
  }));
}

function decodeBase64(str) {
  if (typeof figma.base64Decode === 'function') return figma.base64Decode(str);
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = str.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let p = 0, buf = 0, bits = 0;
  for (const ch of clean) {
    buf = (buf << 6) | CHARS.indexOf(ch);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[p++] = (buf >> bits) & 0xff; }
  }
  return out;
}

/* ---------------- construção ---------------- */

const imageCache = new Map();

function imagePaint(base64, fit) {
  if (!base64) return null;
  try {
    let hash = imageCache.get(base64);
    if (!hash) {
      hash = figma.createImage(decodeBase64(base64)).hash;
      imageCache.set(base64, hash);
    }
    return {
      type: 'IMAGE',
      imageHash: hash,
      scaleMode: fit === 'contain' ? 'FIT' : 'FILL',
    };
  } catch {
    return null;
  }
}

const stats = { frames: 0, texts: 0, images: 0, skippedText: 0, failed: 0, firstError: null };

async function buildText(node, payload) {
  const ts = node.textStyle;
  const fontName = resolveFont(ts.family, ts.weight, ts.italic);
  if (!(await loadFont(fontName))) {
    stats.skippedText++;
    return null;
  }

  const t = figma.createText();
  t.fontName = fontName;

  let chars = node.text;
  if (ts.transform === 'uppercase') chars = chars.toUpperCase();
  else if (ts.transform === 'lowercase') chars = chars.toLowerCase();
  t.characters = chars;

  t.fontSize = Math.max(1, ts.size);
  t.fills = [solid(ts.color)];
  if (ts.letterSpacing) t.letterSpacing = { unit: 'PIXELS', value: ts.letterSpacing };
  if (ts.lineHeight) t.lineHeight = { unit: 'PIXELS', value: ts.lineHeight };
  if (['left', 'center', 'right', 'justified'].includes(ts.align)) {
    t.textAlignHorizontal = ts.align === 'justified' ? 'JUSTIFIED' : ts.align.toUpperCase();
  }
  if (ts.decoration && ts.decoration.includes('underline')) t.textDecoration = 'UNDERLINE';

  // Largura fixa medida no navegador; a altura o Figma recalcula ao quebrar linha.
  t.textAutoResize = 'HEIGHT';
  try { t.resize(Math.max(1, node.w), Math.max(1, node.h)); } catch {}

  t.name = (node.name || chars).slice(0, 40);
  stats.texts++;
  return t;
}

async function buildNode(node, payload) {
  if (node.tag === '#text') return buildText(node, payload);

  const st = node.style || {};
  const tag = node.tag || 'div';
  const frame = figma.createFrame();
  frame.name = String(node.name ? `${tag}.${node.name}` : tag).slice(0, 60);
  frame.resize(Math.max(0.01, node.w), Math.max(0.01, node.h));
  frame.clipsContent = !!st.clip;

  // Preenchimento: imagem > gradiente > cor sólida.
  const fills = [];
  const svg = node.svg != null ? (payload.svgData || {})[node.svg] : null;
  const snap = node.snapshot != null ? payload.snapshots[node.snapshot] : null;
  const imgData = svg || snap || node.imageData?.split(',')[1] ||
                  (node.image ? payload.imageData[node.image] : null);

  if (imgData) {
    const paint = imagePaint(imgData, node.objectFit);
    if (paint) { fills.push(paint); stats.images++; }
    else if (st.fill) fills.push(solid(st.fill));
  } else if (st.gradient) {
    fills.push(gradientPaint(st.gradient, node.w, node.h));
  } else if (st.fill) {
    fills.push(solid(st.fill));
  }
  frame.fills = fills;

  if (st.border) {
    frame.strokes = [solid(st.border.color)];
    frame.strokeWeight = Math.max(0.1, st.border.w);
    frame.strokeAlign = 'INSIDE';
  } else {
    frame.strokes = [];
  }

  if (st.radius && st.radius.some((r) => r > 0)) {
    const [tl, tr, br, bl] = st.radius;
    frame.topLeftRadius = tl; frame.topRightRadius = tr;
    frame.bottomRightRadius = br; frame.bottomLeftRadius = bl;
  }

  if (st.shadows && st.shadows.length) frame.effects = effectsFrom(st.shadows);
  if (st.opacity != null && st.opacity < 1) frame.opacity = st.opacity;

  stats.frames++;
  return frame;
}

// Monta a árvore inteira. Coordenadas vêm absolutas da página, então cada
// filho é reposicionado em relação ao pai depois de entrar nele.
async function buildTree(node, parent, parentX, parentY, payload, onProgress) {
  let built = null;
  try {
    built = await buildNode(node, payload);
  } catch (err) {
    // Um nó problemático não pode custar a página inteira: registra, pula ele
    // e segue construindo os filhos direto no pai.
    stats.failed++;
    if (!stats.firstError) {
      stats.firstError = `${node.tag || '?'}${node.name ? '.' + node.name : ''}: ${err.message}`;
    }
  }

  if (!built) {
    for (const child of node.children || []) {
      await buildTree(child, parent, parentX, parentY, payload, onProgress);
    }
    return;
  }

  parent.appendChild(built);
  built.x = (node.x || 0) - parentX;
  built.y = (node.y || 0) - parentY;

  onProgress();

  for (const child of node.children || []) {
    await buildTree(child, built, node.x || 0, node.y || 0, payload, onProgress);
  }
}

async function importPage(payload) {
  await buildFontIndex();
  stats.frames = stats.texts = stats.images = stats.skippedText = 0;

  const root = figma.createFrame();
  root.name = payload.title || payload.url;
  root.resize(Math.max(1, payload.width), Math.max(1, payload.height));
  root.fills = payload.background ? [solid(payload.background)] : [];
  root.clipsContent = true;

  // Coloca à direita do que já existe na página, sem cobrir nada.
  const existing = figma.currentPage.children;
  let x = 0;
  for (const n of existing) x = Math.max(x, n.x + n.width + 200);
  root.x = Math.round(x);
  root.y = 0;

  let done = 0;
  const total = countNodes(payload.tree);
  const tick = () => {
    done++;
    if (done % 100 === 0) {
      figma.ui.postMessage({ type: 'progress', done, total });
    }
  };

  for (const child of payload.tree.children || []) {
    await buildTree(child, root, 0, 0, payload, tick);
  }

  figma.currentPage.selection = [root];
  figma.viewport.scrollAndZoomIntoView([root]);
  return stats;
}

function countNodes(n) {
  return 1 + (n.children || []).reduce((a, c) => a + countNodes(c), 0);
}

/* ---------------- ponte com a UI ---------------- */

figma.ui.onmessage = async (msg) => {
  if (msg.type !== 'import') return;
  try {
    const result = await importPage(msg.payload);
    figma.ui.postMessage({ type: 'done', stats: result });
    let extra = result.skippedText ? `, ${result.skippedText} textos sem fonte` : '';
    if (result.failed) extra += `, ${result.failed} nós com problema`;
    figma.notify(
      `Importado: ${result.frames} frames, ${result.texts} textos, ${result.images} imagens${extra}`
    );
  } catch (err) {
    figma.ui.postMessage({ type: 'error', message: err.message });
    figma.notify('Erro ao construir: ' + err.message, { error: true });
  }
};
