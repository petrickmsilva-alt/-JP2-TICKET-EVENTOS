# Matriz comparativa Sympla x Master PlayX

Referência pública verificada em 2026-12-18 (páginas externas da Sympla lidas via fetch_page — conteúdo não é copiado, apenas documentado).
Master PlayX atual = código do repositório @ `feature/masterplayx-visual-rebuild` (base `main` @ 6026672).

| Elemento Sympla | Comportamento e finalidade | Situação atual Master PlayX | Modificação necessária | Rota / componente alterado |
|---|---|---|---|---|
| Hero de busca (cidade + evento) | Captura de consciência + entrada direta ao catálogo com `?q=` | Hero existe (`MpHero`) mas a search não usa filtro de cidade estruturado e o CTA é genérico | Hero refeito: busca com foco, CTAs e estatísticas reais | `page.tsx`, `premium/mp-hero.tsx` |
| Categorias com foto | Navegação por experiência com imagens de apoio | Categorias com ícone estático, uma tile com foto real (Esportes) | 2 blocos temáticos com fotografia real do acervo: corridas, shows/festivais | `premium/mp-categories.tsx`, `app/page.tsx` |
| Destaques (cards com preço/data) | Vitrine com imagem, título, data, preço, CTA | Cards existem (`MpFeatured`) sem imagem de capa; corrida do highlight | Cards refinados + capa/ambiente corrida | `premium/mp-featured.tsx` |
| Seção "Próximos eventos" | Grade de eventos ordenados por data | Ausente na home | Nova seção com dados reais, vazio honesto | `premium/mp-upcoming.tsx`, `app/page.tsx` |
| Catálogo com filtros combináveis | Busca + cidade + categoria + ordenação + preço + gratuito | Existe (`PublicCatalog`) com os mesmos eixos, visual leve | Reestruturar cards com preço/vagas/badges e botão de vazia | `components/public-catalog.tsx` |
| Página do evento com imagem + meta + preço + CTA | Hero com identidade, descrição, local, data, compra destacada | `MpEventHero` existe; falta organização de informações e "segurança/atendimento" + relacionadas | Página completa com destaque do CTA, ticket section, relacionados | `app/eventos/[slug]/page.tsx`, `premium/mp-event-hero.tsx` |
| Pré-venda + cupom + resumo de valores | Compra com cupom e resumo de valores | Checkout existe e aplica cupom (validado pelo servidor), mas sem steps visuais | Steps (1/2/3/4), resumo sticky, identidade visual premium | `components/event-checkout.tsx` |
| Admin SaaS com sidebar + módulos | Navegação lateral com módulos (visão geral, eventos, ingressos, pedidos, marketing, financeiro, etc.) | Painel único com cards em sequência | Shell SaaS com sidebar + topbar, estados honestas | `admin-shell.tsx`, `jp2-app.tsx`, `admin-dashboard.tsx` |
| Assistente de criação de evento | Passo a passo guiado por etapas | Formulário único com todos os campos | Stepper de 4 etapas (suportadas pelo backend) + gaps documentados | `components/event-manager.tsx` |

## Lacunas de backend (não simuladas)
- Imagem de capa / logotipo / materiais por evento — não existem no contrato `createEventSchema`.
- Formulários de participantes / campos dinâmicos — não existem.
- Publicação com prévia + revisão — existe submit/approve/publish; a prévia é a página do evento publicada, não um preview no wizard.
- Check-in multi-evento e biblioteca de mídia — não há API para isso; o check-in existe via `/checkin` (rota real) e a biblioteca de mídia está marcada "em breve".
- Relatórios financeiros consolidados — existe `finance/summary` + `finance/ledger`, mas sem um módulo dedicado de exportação de relatórios.
- Usuários e permissões — existe RBAC no backend; o painel de administração de usuários não existe (marcado "em breve").

## Progresso da reconstrução (verificado 2026-12-18 nesta janela)

- Identidade e marca: Hero refinado, header/footer, paleta premium, ícones SVG brand (a fotografia do acervo continua no hero e nas seções temáticas).
- Catálogo/vitrine: hero de busca, categorias com tiles honestas, destaques, seção de próximos eventos com vazio honesto, página de categoria.
- Evento: hero, painel de detalhes (data/local/fuso/duração/classificação), Sobre, **Disponibilidade e vendas** (status derivado de `salesStartsAt`/`salesEndsAt` via `saleStatus`, unidade testada), seção de compra destacada, related events reais, sidebar sticky com checkout.
- Checkout: stepper visual (Ingressos → Comprador → Pagamento), resumo sticky, cupom em maiúsculo, teto por ordem/lote, paginação/idempotência com `sessionStorage`, `PixPayment` reutilizado (zero seções inline duplicadas), tracker de conversão.
- Admin: shell SaaS (topbar sticky, menu mobile, sidebar de módulos, estado honesto "Em breve", login/MFA inline), visões gerais com KPI reais, gestão de eventos/ofertas, marketing/cupons, financeiro, CRM, auditoria; painel de login dedicado (estado `loadingSession` + shell público quando não autenticado).
- Criação de evento: stepper de 4 etapas (Categoria → Informações → Ingressos e lotes → Revisão) — somente campos suportados pelo backend; lacunas honestas (imagens/materiais, formulários de participantes, prévia de publicação) documentadas no stepper.
- Infra/estrutura: rotas públicas intactas via route group `(public)` (header/footer público); `/admin` renderiza o shell chromeless sem header/footer de marketing.
- Incognito validado por curl: `/`, `/admin` (SSR de loading honesto — sessão é client), `/favoritos`, `/pedidos`, `/ingressos`, `/checkin`, `/organizador`, `/eventos/[slug]` (200 + `not found` honesto), `/categorias/[code]` (404 honesto, sem eventos), `/organizadores/[id]` (404 honesto), `/sitemap.xml`, `/robots.txt`.
- Gates: typecheck, eslint, 39/39 testes (10 arquivos), `next build` verde.
- Ainda pendente: validação visual em browser (bloqueado — sem browser na sandbox), screenshots, verificação no Render (indisponível), e merge/PR — aguardando autorização explícita.
