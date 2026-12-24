# Inventário de Assets — Master PlayX (missão de reconstrução)

Data da extração: 2026-12-24
Fonte: https://corridas.masterplayx.com.br/ (site oficial mapeado em texto via fetch)

## Status de extração — LEITURA 1

| Item | Origem | Extraído | Situação |
|------|--------|----------|----------|
| Texto do calendário (nome, data, edição, distância, região) | corridas.masterplayx.com.br (página renderizada) | ✅ completo | 11 eventos 2027 |
| Regulamentos (imagens) | mesmas URLs | ❌ blobs | Bloqueado — acesso de rede ao domínio direto recusado pelo sandbox (TLS/SSL_ERROR_SYSCALL) e fetch de binário via fetch_page retornou HTTP 500. **Servido como nota, não incluído nos assets.** |
| Cartazes/posters dos eventos (imagens) | mesmas URLs | ❌ blobs | Bloqueado — idem. Imagens reais **não** foram incluídas (não fabricamos cartazes). |
| Logo Master PlayX | não encontrável na página | ❌ | Só o wordmark institucional; marca original produzida como SVG inline no projeto |

> Restrição técnica: o sandbox permite apenas github.com/codeload.github.com/api.github.com/registry.npmjs.org/pypi.org/files.pythonhosted.org. A extração direta de imagens (mesmos hosts do site original) está bloqueada. Documentar como pendência e não substituir por cartazes fictícios.

## Inventário dos eventos extraídos (2027) — texto real da página de origem

| # | Evento | Data | Região | Distâncias | Obs/confiança |
|---|--------|------|--------|------------|---------------|
| 1 | Cerrado Run 1ª Edição | 06/02/27 – Sábado | Região Leste | 3km – 5km – 10km | Alto (nome/cidade/data/rota) |
| 2 | Brobond Run 1ª Edição | 20/02/27 – Domingo | Região Central | 3km – 5km – 10km | Alto |
| 3 | Pulse Pink Run 1ª Edição | 28/03/27 – Domingo | Região Sul | 3km – 5km | Alto (feminina) |
| 4 | Cerrado Run 2ª Edição | 01/05/27 – Sábado | Região Leste | 3km – 5km – 10km | Alto |
| 5 | Brobond Run 2ª Edição (02) | 05/06/27 – Sábado | Região Sul | 3km – 5km – 10km | Alto |
| 6 | Pulse Pink Run 2ª Edição | 03/07/27 – Sábado | Região Leste | 3km – 5km | Alto (feminina) |
| 7 | Cerrado Run 2ª Edição (promocional) | 01/08/27 – Domingo | Região Oeste | 3km – 5km – 10km | Alto |
| 8 | Cerrado Run 3ª Edição | 02/10/27 – Sábado | Região Sul | 3km – 5km – 10km | Alto |
| 9 | Brobond Run 2ª Edição (segunda etapa) | 07/11/27 – Domingo | Região Sul | 3km – 5km – 10km | Alto |
| 10 | Pulse Pink Run 3ª Edição | 14/11/27 – Domingo | Região Oeste | 3km – 5km – 10km | Alto (feminina) |
| 11 | Cerrado Run 4ª Edição | 05/12/27 – Domingo | Região Sul | 3km – 5km – 10km | Alto |

Programação padrão da página de origem (repetida): abertura 05:00h · encerramento 12:30h · largada 07:00h (1ª corrida 10km; 5km e 3km intervalo 15min); kit de corrida; premiação + troféu até 5º lugar; Dj; chip de cronometragem; espaços check-in/volume/arena atleta/saúde/alimentação/fotos/pós-largada.

## Assets gerados (originais, não extraídos)

| Arquivo | Uso | Observações |
|---------|-----|-------------|
| apps/web/public/media/brand/masterplayx-hero.jpg | Hero + OG image (arte de marca) | Gerada via text-to-image: atmosfera abstrata premium, sem textos/logos/pessoas |
| Componentes SVG inline (`mp-brand-mark`) | Header/Footer/Menu | Vetor original, consistente com a marca |

## Pendências
- Obter os cartazes/regulamentos reais dos eventos 2027 (acesso à rede/domínio bloqueado no sandbox atual). Substituição dos placeholders da vitrine está guardada por código — a página nunca exibe imagem fictícia: sem poster, a vitrine usa tipografia editorial.
- Verificação visual real em browser/Lighthouse do build (não executável neste sandbox sem servidor de preview).
