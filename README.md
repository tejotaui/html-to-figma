# HTML to Figma

Cola a URL de um site e ele entra no Figma como camadas editáveis — frames
aninhados, textos de verdade, cores, sombras e imagens.

## Por que são duas partes

Um plugin de Figma sozinho não consegue baixar um site. Dois motivos:

1. **CORS.** O iframe do plugin tem origem `null`. Quase todo site recusa a
   requisição antes mesmo de responder.
2. **HTML cru não tem layout.** Onde cada elemento fica na tela só existe
   depois que um navegador resolve CSS, fontes e JavaScript. Sem isso você tem
   texto, não design.

Por isso existe um servidor que roda **na sua própria máquina**: ele abre a
página num Chromium real, mede tudo e entrega a árvore pronta pro plugin.

```
[ Chromium local ]  →  árvore de layout medida  →  [ Plugin do Figma ]
  abre a URL,           geometria, cores,            constrói frames,
  rola, espera          textos, imagens              textos e imagens
  fontes e JS
```

Como roda local, é de graça, é privado, e funciona em site que exige login se
você adaptar o servidor pra usar um perfil de navegador seu.

## Requisitos

- **Node.js 18 ou superior** — [nodejs.org](https://nodejs.org)
- **Figma desktop** (a versão web não importa plugin de desenvolvimento)
- ~400 MB de disco para o Chromium do Playwright

## Instalação

### 1. Servidor

No macOS, clique duas vezes em **`iniciar.command`**. Na primeira vez ele
instala tudo sozinho e depois liga o servidor.

Pelo terminal, em qualquer sistema:

```bash
cd server
npm install
npx playwright install chromium
npm start
```

Deve aparecer `html→figma rodando em http://localhost:8787`. Deixe a janela
aberta enquanto usar o plugin.

### 2. Plugin

No Figma desktop: **Plugins → Development → Import plugin from manifest…** e
escolha `plugin/manifest.json`.

Ele fica salvo em **Plugins → Development → HTML to Figma**.

## Uso

Abra o plugin. Se aparecer **servidor conectado** em verde, cole a URL, escolha
a largura e importe. Sites pesados levam de 15 a 60 segundos.

O site entra à direita do que já existe na página, sem cobrir nada.

## O que ele traz

| Traz | Como |
|---|---|
| Estrutura | Frames aninhados com os nomes das classes do site |
| Texto | Editável de verdade, com fonte, peso, cor, espaçamento e alinhamento |
| Cores | Sólidas e gradientes lineares/radiais |
| Bordas | Espessura, cor e raio por canto |
| Sombras | Externas e internas, com blur e spread |
| Imagens | Baixadas e embutidas, respeitando `object-fit` |
| SVG e ícones | Rasterizados em PNG 2x |
| Recorte | `overflow: hidden` vira clip de frame |

## Limites honestos

**Sem auto-layout.** Tudo entra posicionado em coordenada absoluta. As camadas
são editáveis e organizadas, mas mover um item não empurra os vizinhos.

**SVG vira imagem.** Ícones e logos entram como PNG, não como vetor editável.

**Fontes.** Se o Figma não tiver a fonte do site, cai pro Inter no peso mais
próximo. O texto continua editável, só muda a cara.

**Elementos fixos.** Header `sticky` ou `fixed` entra na posição em que estava
quando a página foi medida.

**Uma captura por vez.** O servidor rejeita a segunda requisição simultânea.
Suficiente para uso pessoal; para vários usuários seria preciso uma fila.

## Por que tudo vira PNG

O `createImage()` do Figma aceita **só PNG, JPEG e GIF**. A web de hoje é quase
toda SVG, WebP e AVIF — num site real medido durante o desenvolvimento, apenas
**9% das imagens** estavam num formato que o Figma engole. As outras sumiam sem
erro nenhum.

A conversão acontece no servidor, dentro do próprio Chromium: os bytes baixados
viram uma data URL (que não suja o canvas com CORS), são desenhados num
`<canvas>` no dobro do tamanho de exibição e saem como PNG.

## Ferramentas de desenvolvimento

```bash
node timing.js https://exemplo.com 1440   # tempo gasto por etapa
node diag.js https://exemplo.com          # cobertura: o que ficou de fora
```

O diagnóstico registra cada elemento descartado e o motivo, e compara com o que
o navegador considera visível. Serve pra investigar quando algo não é importado.

## Responsabilidade

Esta ferramenta importa páginas públicas para uso em design. Você é responsável
por respeitar os direitos de quem publicou o conteúdo que importar.

## Licença

MIT — veja [LICENSE](LICENSE).
