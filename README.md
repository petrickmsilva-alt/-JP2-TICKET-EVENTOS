# Masterplay — operação centralizada de eventos

Plataforma da **JP2 BUSINESS Holdings** (holding). A plataforma usa a Tixer apenas como referência de funcionalidades; a operação é centralizada: a equipe da Masterplay cadastra organizadores, valida documentos, configura e aprova eventos, acompanha vendas e pagamentos e administra o suporte. Não será um marketplace aberto de autopublicação.

> **Direção registrada:** plataforma própria, Mercado Pago + Pix comum. O CNPJ, o recebimento inicial (conta da BroBond em Banco Inter via Mercado Pago) e a plataforma da Masterplay estão em [PAYMENT_PROVIDERS.md](docs/operations/PAYMENT_PROVIDERS.md). Repasse a terceiros e venda de terceiros ficam fora deste slice e dependem de contrato e aceite específicos.

> **Status atual:** foundation Fase 0 + Fase 1 e um **vertical slice comercial executável com provedor descartável**: cadastro de comprador, catálogo, reserva atômica com aplicação de cupom (criação/gerenciamento pela equipe interna + reserva atômica), Orders/Pix, webhook HMAC, reconciliação server-to-server, pedidos, QR de ingresso e check-in online concorrente. API NestJS, PostgreSQL/Prisma/RLS, Web Next.js, OpenAPI e testes estão no repositório. **Nenhum Mercado Pago real foi chamado.** Sandbox/oficial, habilitação da conta, revisão humana e aceites jurídico, fiscal, operacional e de segurança continuam pendentes; não há venda ou dinheiro real.

## Executar a homologação descartável

Requisitos: Node.js >= 22.14.0 e Corepack 0.34.6. O Corepack 0.31.0 incluído no Node 22.14.0 não é compatível com o formato atual do pnpm 12.30.1.

```bash
npm install --global corepack@0.34.6
corepack enable
corepack pnpm install --frozen-lockfile
node scripts/with-embedded-postgres.mjs bash -c 'set -e; corepack pnpm build && corepack pnpm db:migrate && corepack pnpm db:seed && corepack pnpm dev'
```

Acesse `http://localhost:3000`. O comando cria um PostgreSQL embarcado descartável, aplica migrations e seed, compila os projetos e sobe API + web; ao encerrar, remove o banco temporário. As personas e senhas de desenvolvimento estão em [DEPLOYMENT.md](docs/operations/DEPLOYMENT.md). Perfis privilegiados configuram TOTP na tela.

### Vertical slice Mercado Pago + Pix

O e2e comercial cria um evento, estoque e comprador descartáveis, sobe um mock HTTP do Mercado Pago e exercita compra, webhook, reconciliação, ingresso e check-in:

```bash
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/postgres'
export PRISMA_OFFLINE_STRICT=1 NEXT_TELEMETRY_DISABLED=1 PAYMENT_RECONCILIATION_INTERVAL_MS=0
corepack pnpm --filter @jp2/contracts build
corepack pnpm --filter @jp2/database build
cd apps/api && corepack pnpm exec vitest run --project e2e test/commerce.e2e.ts
```

Esse teste comprova somente o comportamento local contra o mock, incluindo estoque, propriedade, resultado ambíguo, recovery, deduplicação e dois check-ins simultâneos. **Ele não é homologação do Mercado Pago.** O simulador/sandbox oficial, a rota e os campos reais de Orders, BRL, `live_mode`, query/assinatura do webhook e a conta empresarial ainda precisa ser validada sem usar credenciais de produção. Vendas LIVE exige `NODE_ENV=production`, HTTPS, seller/plataforma, webhook, `ENABLE_REAL_SALES=true`, `REAL_WORKFLOW_APPROVED=true` e os aceites externos aplicáveis; as flags sozinhas não autorizam operação.

### Homologação privada no Render free

O [guia da homologação](RENDER_HOMOLOGACAO.md) documenta a topologia pública com proxy same-origin, PostgreSQL privado, provisionamento administrativo de `jp2_runtime`/`jp2_commerce_definer`, segredos, MFA, smoke e limites do plano free. “Privada” significa controle por login+MFA, não rede privada. Dados de negócio ficam somente leitura; não há aprovação jurídica, contrato ou venda real.

```bash
corepack pnpm render:validate
corepack pnpm test:render
```

O harness local exige TLS e usa um owner sem `CREATEROLE`; ele não comprova deploy, rede, IAM ou TLS no Render. Nenhum recurso remoto foi aplicado por esta preparação.

Para Docker Compose, variáveis, migrations, recovery e bloqueios de produção, consulte o [guia de deployment](docs/operations/DEPLOYMENT.md).

## Documentos disponíveis

1. [Arquitetura da plataforma](docs/architecture/ARCHITECTURE.md): monólito modular, limites dos módulos, fluxos transversais, integrações, segurança e critérios de aceite.
2. [Modelo de dados e regras de integridade](docs/architecture/DATABASE_SCHEMA.md): entidades, relacionamentos, isolamento por organizador, estados, estoque atômico, webhooks idempotentes, ingressos e razão financeira.
3. [Matriz de permissões e controle de acesso](docs/security/RBAC_MATRIX.md): quatro perfis humanos, permissões por ação, escopo por organizador/comprador, dispositivos, serviços e segregação de funções.
4. [Roadmap de construção](docs/ROADMAP.md): fases, portas de decisão, responsabilidades e critérios de aceite.
5. [Contrato OpenAPI](docs/api/API_SPEC.yaml): 134 paths e 162 operações da foundation, do slice comercial, do repasse, da habilitação/KYC (Fluxos G e H) e do CRM (Fluxo J), com cookie opaco, CSRF, idempotência e RFC 7807.
6. [Homologação privada no Render](RENDER_HOMOLOGACAO.md): Blueprint free, papel runtime, TLS, segredos, MFA, smoke, rotação e limites remoto/local.
7. [Deployment e operação local](docs/operations/DEPLOYMENT.md): versões, comandos, variáveis, migrations e pendências de produção.
8. [Estado e evidências da Fase 0 + Fase 1](docs/implementation/PHASE_0_1_STATUS.md): implementado, testes executados, cobertura RBAC e limites.
9. [Workflow de CI](.github/workflows/ci.yml): install congelado, permissions/docs, lint, typecheck, build, unitários, integração PostgreSQL, E2E e harness Render.
10. [Decisão e portas do piloto Pix](docs/operations/PAYMENT_PROVIDERS.md): Mercado Pago/evento próprio, contrato Orders documentado, validações pendentes e bloqueios antes de dinheiro real.
11. [Ativação real do Pix/Mercado Pago](docs/operations/MERCADO_PAGO_ACTIVATION.md): plano ordenado, gates G2–G8 e o que precisamos do dono do negócio antes de ativar.

O [índice da especificação](docs/README.md) apresenta a rastreabilidade e os documentos ainda planejados.

## Verificação

```bash
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/postgres'
export PRISMA_OFFLINE_STRICT=1 NEXT_TELEMETRY_DISABLED=1
corepack pnpm permissions:check
corepack pnpm docs:validate
corepack pnpm render:validate
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm build
corepack pnpm test
corepack pnpm test:integration
corepack pnpm test:render
```

A URL é um placeholder para geração Prisma offline; os testes de banco criam instância própria. O harness Render requer OpenSSL e PostgreSQL embarcado com TLS. Os resultados datados estão no [relatório de estado](docs/implementation/PHASE_0_1_STATUS.md); nenhum resultado local representa deploy ou aceite remoto no Render.

## Premissas inegociáveis

- PostgreSQL é a autoridade transacional; Redis e filas são apoios, não fontes da verdade.
- Nenhum organizador publica ou aprova eventos diretamente.
- Um produtor não acessa dados de outro, inclusive por relatórios, exportações ou downloads.
- Estoque é reservado e baixado atomicamente; pagamento confirmado não pode gerar venda acima da capacidade.
- Webhook é autenticado e idempotente; o navegador nunca confirma pagamento por si só.
- Cada ingresso possui credencial protegida e no máximo uma validação bem-sucedida registrada no servidor; a contingência offline é reconciliada.
- Ledger e auditoria são append-only; correções usam lançamentos compensatórios.
- GMV, receita da plataforma, valores do organizador, taxas e repasses são indicadores distintos.
- A holding possui repositório, banco, credenciais, sessões, ambientes e deploy próprios.

## Decisões que ainda bloqueiam a operação real

A documentação não presume respostas para pontos que exigem validação competente:

- domínios definitivos;
- vendedor formal perante o comprador e titular do recebimento (conta da BroBond em Banco Inter via Mercado Pago);
- habilitação da conta Mercado Pago, taxas efetivas, split/repasse, tributação e enquadramento jurídico-contábil;
- tabela comercial de taxas e comissões;
- documentos exigidos por categoria, local e porte;
- políticas de cancelamento, adiamento e reembolso;
- checkout para visitantes;
- procedimento de contingência offline;
- retenção de dados, RPO/RTO e metas de serviço.

Essas pendências bloqueiam somente a implementação ou operação dependente; não devem ser resolvidas por suposição do agente de desenvolvimento. G2 vendas reais/split/repasses, G3 aprovação real, G4 reembolsos, G5 visitante, G6 offline, G7 produção e G8 módulos especializados continuam como gates posteriores.

## Limites da foundation atual

- O painel administrativo web agora executa as mutações do Fluxo G (contas/repasses/conciliação) e do Fluxo H (habilitação e KYC, ativação LIVE explícita); a área do comprador possui cadastro/login, checkout, pedidos, Pix e ingressos.
- Documentos usam storage local privado apenas na homologação; Object Storage durável e backup consistente ficam para a infraestrutura de produção.
- Redis/BullMQ e MinIO estão no Compose como planejamento, mas não integrados ao código atual.
- RBAC-T08 e a complementação de T09 dependem de rotas administrativas/financeiras ainda não implementadas; por isso não há declaração de fase concluída.
- Fluxo C (entrada): página operacional `/checkin` — leitura de QR Code por câmera (progressive enhancement, `BarcodeDetector`) ou credencial manual, validação via `POST /checkin/validate` (MFA obrigatório) e registro de entrada via `GET /checkin/logs`/`GET /checkin/stats` (escopo `checkin.logs.read`, limitado por organizador, sem ator/credenciais).
- Fluxo D (promoção): captura de `?utm_campaign=`/UTM na página do evento, beacon público `POST /public/marketing/visits` (202, rate-limited por IP, sem PII), atribuição persistida no pedido (`campaignCode`) e páginas de compartilhamento em WhatsApp/Facebook/X/Telegram. Fluxo E: o painel `/admin` consome `GET /marketing/campaigns` (top 25 por receita) e `GET /marketing/events/:id/stats` (visitas, pedidos, receita, ingressos, cupons e campanhas por evento) quando a sessão tem `marketing.campaigns.read`; não há ainda split/repasse nem relatório fiscal completo.
- Fluxo G (repasse): contas de recebimento (`/finance/accounts`) com validação/suspensão/histórico, repasses request/approve/mark-paid/reject/cancel com SoD e idempotência, ledger contábil, relatório de eventos, conciliação PSP e configuração de provedor PSP — incluindo a rotação de credenciais com rotação explícita e a habilitação LIVE somente por ação administrativa verificada + justificada (reason ≥ 20 caracteres). O painel `/admin` consome as ações de contabilidade e a administração de contas/repasses.
- Fluxo J (CRM): inteligência comercial sobre usuários identificados — segmentos por compra, campanhas suppression-aware com entrega auditada (sem envio real sem configuração/autorização), automações com retry e fila (10 triggers/5 ações), sweep idempotente de abandonos de checkout, recuperação com validação de comprador/PAID, analytics somente observados e exportação não-identificável para organizador. RBAC `crm.*` (10 permissões) e RLS por escopo.
- Fluxo H (habilitação): ciclo PF/PJ separado entre cadastro (`/organizers/{id}/onboarding`), validação (casos KYC, `/organizers/{id}/kyc`) e recebimento-authorization (conta de repasse + repasse bloqueado por `onboardingStatus != APPROVED`). Fila de habilitação admin (`/organizers/onboarding/queue`), detail por organizador, aprovação/rejeição/complementação/bloqueio/desbloqueio (`/onboarding/approve|reject|complement|block|unblock`), registro de correções (`/onboarding/corrections`) e histórico. KYC: adapter plugável (`simulated-kyc` TEST; LIVE recusa 503), webhook HMAC idempotente (dedupe por `(providerCode, providerEventId)`; ambiguidade → 503), revisão manual auditada e PII mascarada. O Diretor realiza a ativação final LIVE (`/kyc/providers/{id}/activate-live` + enable do PSP) apenas com confirmação explícita — plataforma permanece TEST até então.
- Existe somente o vertical slice de checkout autenticado/Pix/ingresso/check-in online com provedor descartável. Não há homologação real, venda de terceiros, split, repasse, reembolso, ledger contábil, checkout para visitante, contingência offline ou módulos especializados.
