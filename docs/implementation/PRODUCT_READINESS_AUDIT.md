# Masterplay — Auditoria de prontidão para produção (Fase 0)

**Status:** Documento de diagnóstico — produzido para a Diretriz Executiva de transformação da JP2 TICKET EVENTOS em plataforma completa de bilheteria. **Não aceito.** Este documento não autoriza produção, venda real, deploy ou mudança de infraestrutura.
**Data da verificação:** 2026-12-22 (commit `d31dd2a`, branch `arena/1f183844-jp2-ticket-eventos`, PR #3).
**Escopo:** auditoria de código, banco, documentação, CI e infraestrutura do repositório. Não inclui revisão externa (jurídico, fiscal, financeiro, segurança) — essas portas permanecem abertas.

> Nenhum item deste documento é evidência de operação real. Testes locais e homologação não comprovam habilitação, contrato, conformidade ou disponibilidade comercial.

## 1. Como ler este documento

Classificação usada para o estado atual:

- **Implementado** — existe no código, testado localmente, reproduzível por CI.
- **Implementado e testado localmente** — coberto por suíte local/e2e/CI, não testado fora da máquina de origem.
- **Parcial** — existe com lacuna estrutural conhecida (ex.: sem interface para a operação, sem persistência real, sem modo offline).
- **Demonstrativo/somente leitura** — existe apenas como exibição ou rota de demonstração.
- **Ausente** — não existe no repositório (código, teste ou doc).

Distinção obrigatória entre estados:

`Implementado` → `Testado localmente` → `Testado em homologação` → `Homologado com provedor externo` → `Validado em produção` → `Disponível comercialmente`.

**Estado comprovado hoje:** até `Testado localmente` (líder local + CI verde). Nada mais. `Testado em homologação` existe apenas para a topologia de Render+Neon (leitura/smoke), **não** para dinheiro, estoque ou check-in de presença. `Homologado com provedor externo` e `Validado em produção` não existem.

## 2. Verificação executada em 2026-12-22

| Camada | Resultado |
|---|---|
| Lint (turbo) | 8/8 pacotes ✓ |
| Typecheck (turbo) | 8/8 pacotes ✓ |
| Testes unitários (turbo) | 8/8 pacotes ✓ — API 65, web 7, contracts 2, permissions 4, database 36 (114 testes) |
| Integração PostgreSQL (`test:integration`) | 8/8 ✓ (`database.integration.ts`) |
| E2E HTTP (`e2e`) | 12/12 ✓ — auth 6, commerce 4, documents 1, workflow 1 |
| `docs:validate` | 51 paths, 60 operações, 62 links ✓ |
| `permissions:check` | 71 ações sincronizadas com RBAC_MATRIX.md ✓ |
| CI `verify` (GitHub Actions, commit `d31dd2a`) | PASS (1m40s) |

Não executado: deploy, acesso remoto à homologação (`render:smoke` não foi executado nesta rodada), testes com PSP real, Playwright, carga ou concorrência externa. Esses itens ficam explicitamente fora da verificação desta auditoria.

## 3. Arquitetura atual (resumo)

| Componente | Tecnologia | Observação |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | `apps/api`, `apps/web`, `packages/{contracts,database,permissions}` |
| Backend | NestJS | 14 módulos (`audit`, `commerce`, `coupons`, `database`, `documents`, `events`, `identity`, `organizers`, `rate-limit`, `idempotency`, `health` + composição) |
| Frontend | Next.js (app router) | public catalog, event page, checkout, pedidos, ingressos, organizador, master (leia-se: admin) |
| Banco | PostgreSQL 17 (docker) / Neon (homologação) | Prisma 6 + migrations SQL versionados; RLS + roles dedicadas |
| RLS | por papel `jp2_runtime`, `jp2_commerce_definer` | grants de coluna; primitivas `SECURITY DEFINER` em schema dedicado |
| CI | GitHub Actions `verify` | lint, typecheck, build, unit, integração DB, e2e, validate Render, permissions, docs |
| Infra homologação | Render free (API + Web) + Neon | Blueprint `render.yaml`, repo apontado para a branch de homologação; `STORAGE_DRIVER=local` + `/tmp` |

## 4. Matriz de módulos

Status classificado pela verificação de 2026-12-22. A coluna **Critério objetivo de aceite** define o que falta comprovar, não a promessa de produção.

| # | Módulo | Estado atual comprovado | Funcionalidade necessária para produção | Lacuna identificada | Risco técnico/operacional | Solução proposta | Dependências | Critério objetivo de aceite |
|---|---|---|---|---|---|---|---|---|
| 1 | Monorepo + CI | Lint/typecheck/test/e2e + render:validate ✓ | Gates de PR: migrations seguras, playwright, load test, smoke remoto | CI não roda Playwright nem testes de carga; migrations não têm verificação de reversão | Deploy/regressão silenciosa | Adicionar jobs de Playwright + smoke + revisão de migration ao `verify` | Playwright, budgets de carga | CI verde em PR com Playwright + smoke remoto bem sucedidos |
| 2 | Banco de dados (schema, RLS, migrations) | 7 migrations; 34 tabelas; RLS + role runtime ✓ | Migrações reversíveis, backups, replay de migration, restore testado | Sem teste de restore; sem locking de migration status; sem observabilidade de drift | Perda de dados; schema drift | CI com job de restore de backup; verificar migrations em PR | `scripts/render/bootstrap.mjs`, pg_dump | Teste de restore em CI e documentação de backup/RPO/RTO |
| 3 | RBAC / permissões | Catálogo declarativo (71 ações) sincronizado com doc; 4 perfis | Gestão de equipe, convites, roles por organizador | Permissões declarativas existem; sem gestão de membros/convites via API | Isolamento de perfis | Endpoints de convites/membros por organizador + auditoria | RBAC 2.0 | Convite → aceitação → acesso restrito a organizador, testado e auditado |
| 4 | Autenticação, sessões, MFA, CSRF | Login, refresh (rotação), enroll/verify/confirm TOTP, CSRF, rate-limit ✓ | SSO/OAuth?, recuperação de conta (forgot password), 2FA obrigatório em produção | Recuperação de senha não existe; MFA é TOTP-only | Conta irretratável; login fraco | Recuperação de senha com e-mail verificado; exigir MFA em produção | Email provider; rotação de chave | Fluxo de recuperação de conta com e-mail verificado, testado em e2e |
| 5 | Eventos / catálogo público | CRUD + publicação (self-service organizer), página pública individual, checkout público ✓ | Paginação, busca, filtros, categorias, além de CRUD | Busca/filtros globais não existem; página pública sem SEO/metadados | Exposição de catálogo pobre | Página pública redesenhada; busca server-side por título/categoria/data | Event presenter; catalog index | Página pública renderiza dados do organizer, link compartilhável, busca e filtros testados |
| 6 | Organizadores (aprovar, contratos) | CRUD + submit/validate/approve/contracts via API ✓; portal web (editar, publicar, suspender) | Aprovação por plataforma real (master), gestão de equipe, contratos, documentos legais | Contrato é registro (?) sem template; sem gestão de equipe/equipe operacional | Aprovação manual; SoD pode falhar | Contratos + gestão de equipe + RBAC por organizador, com SoD | RBAC; storage S3 | Fluxo master-aprovação → publish self-service → re-approve testado |
| 7 | Documentos | Upload/validação HTTP MIME/assinatura/tamanho; storage local; review flow ✓ | Storage persistente (S3/MinIO); bucket privado; auditoria | Storage em `/tmp` na homologação; sem S3; sem retenção/ciclo de vida | Perda de documentos na homologação/produção | Storage adapter S3 + MinIO; ciclo de vida; metadata auditada | Storage infra; S3 | Upload + download + deleção com bucket persistente, auditoria cruzada, testado por e2e |
| 8 | Commerce — reserva, pedidos, checkout | Reserva atômica (`jp2_reserve_order`), checkout autenticado, idempotência, snapshot ✓ | Carrinho, busca de disponibilidade, edição de pedido, limite por comprador | Sem carrinho; sem refund/cancel; sem edição de pedido; sem limite por comprador na API | Estoque/reserva incoerente para venda real | Carrinho (client) + `maxQuantityPerOrder` enforcement + cancel/refund | Migration; checkout service | Compra concorrente nunca excede estoque/setor; cancel/refund próprio, testado |
| 9 | Pagamentos (Mercado Pago) | Mock HTTP descartável; verification layer; reconcile oficial, sem live_mode ✓ | Live mode, webhook em produção, Pix real, cartão, reconciliação + verificação real | Nenhum PSP real; nenhuma credencial real; nenhum sandbox oficial | Vendas não confirmáveis; taxas escondidas | Ativar sandbox oficial primeiro (G2/G3); depois production mode | Conta MP aprovada; aceite provedor | Transação completa em sandbox com webhook e reconciliação — evidência ao Cliente |
| 10 | Cupons | CRUD + apply atômico + idempotência + clamp + maxUses/concurrency ✓ | Cupons globais e por organizador; geração programática; expiração/ativação | Sem administração master; sem cupons por evento/tipo de lote; sem painel | Cupons administrados apenas via portal próprio + coupon panel | Painel master + cupons por lote/evento + expiração | Coupon service + storage | Cupom aplicada em reserva no cliente, aceita/rejeitada de forma idêntica ao e2e; G2-G3 |
| 11 | Ingressos / check-in | Emissão QR (server-side), credential hash, check-in concorrente, duplicate preservation ✓ | Offline check-in, transferência, reemissão controlada, offline sync | Check-in online only; sem modo offline; sem transferência/reissue/cancel | Ingresso duplicado, QR roubado/reusado; offline sem sync | Offline check-in com preparação/sync/conflitos auditados | Storage tickets; offline app; check-in service | Offline: prepare dados → validar local → sync posterior com auditoria; e2e concorrência |
| 12 | Painel master (Admin) | Read-only: organizers list, events list, audit (filtrado), coupons panel ✓ | CRUD completo, aprovar/rejeitar, suspender/reativar organizadores e eventos, contratos, relatórios, suporte, logs, indicadores | Read-only; sem action CRUD; sem relatórios de financeiro; sem suporte | Aprovação manual; dashboard não confia | Painel Master completo (CRUD + relatórios + suporte + indicadores) | API organizers/events/audit/coupons | Todas as ações funcionais: criar/aprovar/suspender, como e auditado; testado |
| 13 | Painel organizador (web) | Página portal funcional (CRUD + publish/suspend/revisar), formulário | Gestão de equipe, contratos, documentos legais, cupons, relatórios financeiros operacionais | Incompleto; sem relatórios; sem convites; sem cupons por organizador/evento | Organização limitada ao evento | Portal organizador completo: equipe, contratos, documentos, relatórios | Organizer service + RBAC | Portal completo; relatórios financeiros; convites testados |
| 14 | Área do comprador | Catalog, event detail (checkout público), pedidos, ingressos (view), MFA | Carrinho, checkout completo, pedidos com detalhamento, QR download, busca, histórico de compra, notificações in-app | Carrinho não existe; áreas limitadas; notificações in-app não existem | Compra abandonada; acesso à conta não funciona | Cliente redesenhado com carrinho + pedidos + notifications + profil | Buyer service + carrinho client + storage | Compra completa: reserva → pagamento → ingresso → check-in; relatório de histórico |
| 15 | Web/UI | Public catalog, checkout simples, portal organizer (form-based), admin read-only | Design system, responsivo, mobile-first, estados de loading/error, mensagens claras, botões com função | Visual pobre; mobile inconsistente; sem states | UX não profissional; abandono de compra | Redesign com design system e componentes reutilizáveis | Web components | Layout responsivo, mobile-first, todos os botões com endpoint ativo, e2e testado |
| 16 | Armazenamento de documentos | Storage local em diretório (`.data/documents` / `/tmp`) | S3/MinIO + ciclo de vida + retenção | `STORAGE_DRIVER=local` + `/tmp` em Render/produção | Perdas em redeploy; sem auditabilidade de bucket | Storage adapter (S3/MinIO) + configuração por env + dump de bucket | S3 bucket | Upload/download/delete com storage persistente + auditoria; testado e2e |
| 17 | Infraestrutura Render/Neon | Blueprint + health + preflight + smoke; sobe API + Web ✓ | Produção separada de homologação; monitoring; autoscaling; backups | Sem produção separada; free tier limitado; sem alertas | Dependência de homologação compartilhada com staging | Pipeline de homologação→produção; infra produção separada (Neon/Render) | Render plans + Neon | Blueprint de produção separada; smoke remoto; alertas + ratio |
| 18 | Observabilidade e operação | Logging estruturado? Health check ✓ | Logs estruturados, métricas, alertas, erros SaaS | Sem logger centralizado; sem métricas; sem Sentry | Invisibilidade operation | Logs JSON + métricas + alerting + tracing | Sentry/Grafana/CloudWatch | Health + alerta em produção + Sentry |
| 19 | Financeiro (ledger, reembolsos, repasses) | ❌ Ausente | Ledger imutável, reembolsos, retenções, repasse, taxas, relatórios financeiros | Sem código, sem teste, sem migration | Não atende operação real | Migration ledger (imutável) + serviço financeira + admin panel | PSP confirme capabilities, aceite provedor, billing contracts | Fluxo completo: consulta → reembolso → repasse → auditoria |
| 20 | Notificações e suporte | ❌ Ausente | Email/push + suporte para comprador/organizador | Sem triggers, storage, ou delivery queue | Perda de engajamento | Notificações email/push + ticket de suporte | Email provider; infra queues | Fluxo de 1 mensagem: comprador recebe pedido confirmado; ticket de suporte criado |
| 21 | Testes e qualidade | Unit 114, integration 8, e2e 12 (auth/commerce/documents/workflow) | Playwright E2E navegador; load test; regression suite; release gates | Sem Playwright; sem testes de carga; sem real providers | "Como funciona" sem evidência contínua | Playwright + k6/vegeta + release gate | Chromium; vegeta | CI com Playwright + load test verde em PR |
| 22 | Segurança/LGPD | CSRF, MFA, RLS, auditoria, CSP? (parcial) | LGPD compliance, termais, privacidade, retenção, LGPD auditoria | Documentos legais ausentes; retenção não definida | Conformidade legal fraca | LGPD + Termos + Política + Retenção + Auditoria | Jurídico | Documentos publicados + dashboard de consentimento + LGPD audit trail |

## 5. Lacunas críticas (em ordem de prioridade)

1. **Pagamento LIVE** — somente mock/homologação; sem credenciais, sem sandbox real, sem suporte a cartão, sem ledger de taxas, sem repasse.
2. **Financeiro** — sem ledger, sem reembolso/chargeback/repasse, sem taxas sistemáticas.
3. **Verificação LIVE** — sem aceite oficial do PSP; sandbox pendente; sem segurança de reconciliação em multi-instância.
4. **Painel master completo** — leitura apenas, sem ações operacionais; sem relatórios de financeiro/operação.
5. **Painel organizador completo** — sem gestão de equipe, contratos, relatórios operacionais.
6. **Área do comprador completa** — checkout com carrinho; notificações; históricos.
7. **Armazenamento de documentos** — local em `/tmp` (Render); sem S3/MinIO; sem retenção/lifecycle.
8. **Check-in offline** — ausente; sem preparação, sync, conflito/auditoria.
9. **Observabilidade + operação** — sem logs centralizados, métricas, alertas, Sentry, Dashboard operacional.
10. **Notificações e suporte** — ausente; sem delivery queue.
11. **Experiência visual** — sem design system; UX não profissional; sem estados de loading/erro/empty.
12. **Infra produção à parte** — homologação free tier; sem produção separada; sem blue-green; sem smoke remoto in CI.
13. **Testes de carga** — ausente; sem Playwright E2E browser.

## 6. Riscos

| Risco | Classificação | Mitigation |
|---|---|---|
| Vendas baseadas em mock não são vendas reais | Alto | Nunca marcar como LIVE sem sandbox real; gates G2/G3 |
| Storage local + free tier Render = perda em redeploy | Alto | Storage S3/MinIO; não armazenar documentos locais |
| Reconciliação/webhook em múltiplas instâncias | Médio | Idempotência atômica já implementada; validar com filas/Redis em produção |
| Sem ledger = operações financeiras inconciliáveis | Alto | Implementar ledger imutável antes de repasse |
| Sem LGPD/retenção = risco legal | Alto | Publicar Termos/Privacidade/Consentimento; audit LGPD |
| Master panel read-only = operações manuals | Médio | Painel master completo antes da produção |
| Produção sem homologação separada | Médio | Homologação exposta e produção segregada |

## 7. O que não fazer

- Não marcar funcionalidade como LIVE/PRODUÇÃO enquanto não houver sandbox real (G2/G3).
- Não implementar ledger/repasse sem confirmação de capacidades do PSP.
- Não migrar para produção sem aceites jurídico/fiscal/operacional.
- Não remover RLS/MFA/CSRF/audit em troca de conveniência.
- Não armazenar documentos em diretório local em produção.
- Não mudar branch nem código de produção sem autorização.
- Não executar vendas reais sem flag `ENABLE_REAL_SALES + REAL_WORKFLOW_APPROVED + accepted`.
- Não deploy em produção sem autorização explícita.

## 8. Plano de implementação por fases

FASE 0 — este documento. **Entregue:** auditoria + matriz. **Gatilho para FASE 1:** aprovação explícita do Diretor.

FASE 1 — Núcleo comercial (MVP funcional): carrinho, limite por comprador, pedidos completos, área do comprador com checkout mobile, master panel completo, painel organizador completo. **Gate:** E2E operacional (checkout + compra + reconciliação + ingresso).

FASE 2 — Pagamentos e financeiro: PSP LIVE (sandbox primeiro), webhook real, ledger imutável, reembolsos/chargebacks, repasses, relatórios financeiros. **Gate:** sandbox validado + reembolso testado + aceite provedor.

FASE 3 — Painéis operacionais: MASTER completo (CRUD, relatórios, suporte, logs), organizador completo (equipe, contratos, documentos, relatórios), UI consistente. **Gate:** CRUD master testado + SoD + auditoria.

FASE 4 — Operação presencial: check-in offline + sync + operação mobile. **Gate:** e2e concorrência offline + sync auditado.

FASE 5 — Infraestrutura de produção: Redis + filas + workers + storage S3/MinIO + observabilidade + backups. **Gate:** restore testado em CI + alerta em produção.

FASE 6 — Homologação comercial e lançamento: Playwright, carga, PSP real (sandbox→LIVE), LGPD, runbook + launch checklist. **Gate:** go/no-go formal do Diretor.

## 9. Critério objetivo de "Pronto para produção" (fora desta Fase 0)

Uma funcionalidade é considerada pronta somente quando:

1. Implementação completa (sem "rascunho").
2. Interface funcional (botões com endpoint ativo, mobile testado).
3. Backend funcional (testado por e2e).
4. Persistência correta (migrations reversíveis + RLS).
5. Segurança validada (RBAC + MFA + auditoria + CSRF).
6. Testes automatizados (unit + integration + e2e + Playwright).
7. Evidência de execução (log de teste com data).
8. Documentação operacional (runbook).
9. Tratamento de falhas (rollback e recovery testados).
10. Monitoramento adequado (alertas + health checks em produção).

## 10. Mapa de dependências (alto nível)

| Atividade | Depende de |
|---|---|
| Fase 1 (Núcleo comercial) | RBAC final, e2e já verde, master panel CRUD |
| Fase 2 (Pagamentos) | Conta Mercado Pago aprovada; aceite provedor |
| Fase 3 (Painéis operacionais) | Fase 1 concluída + RBAC por organizador |
| Fase 4 (Offline check-in) | Emission/QR/check-in já implementados |
| Fase 5 (Infra produção) | Storage + Redis + observabilidade |
| Fase 6 (Lançamento) | Todas as fases anteriores + aceites externos |

## 11. Riscos abertos e aceites fictícios

- Homologação Render free: proteção por login+MFA, não rede privada; free tier sem A/SLA; não será usada para produção sem migração.
- CNPJ/recebimento/taxas: pendências jurídicas e fiscais — **não modelados neste documento**.
- Testes de carga e concorrência: nenhum no repositório — necessário antes de LIVE.
- PSP real: nenhuma credencial real — todas portas G2–G7 permanecem abertas nesta auditoria.
