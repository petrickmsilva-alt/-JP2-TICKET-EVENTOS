# Masterplay — Índice da especificação de engenharia

## Status

| Entrega | Estado | Resultado |
|---|---|---|
| Marco 1 — Arquitetura, dados e RBAC | Baseline documentada | Arquitetura, modelo lógico e matriz de permissões relacionados entre si. |
| Foundation Fase 0 + Fase 1 | Executável, fechada | API, banco/RLS, web, OpenAPI, testes e CI implementados com dados sínteticos da homologação; Fase 1 fechada em 2026-12-22 (aceite da direção, commit `4fb350e`/`d8af733`, PR #3). |
| Homologação Render free | Preparação local; remoto pendente | Blueprint, TLS, conta única+MFA, locks e guia operacional; nenhum deploy remoto aplicado. |
| Demais fluxos e operação | Planejado/bloqueado por gates | Não iniciar desenvolvimento dependente sem a especificação e as decisões correspondentes. |
| Vertical slice comercial | Implementado com provedor descartável; Fases 2/3 parcial; aceite e sandbox real pendentes | Cadastro BUYER, catálogo/checkout autenticado, reserva, Mercado Pago Orders/Pix, webhook, reconciliação, pedidos, ingressos QR e check-in online; PAYMENT_FLOW.md produzido em 2026-12-22 para a Fase 2 (não aceito). |
| Direção Masterplay e piloto Pix | Direção registrada; operação real bloqueada | Marca Masterplay, CNPJ, recebimento inicial pela BroBond em Banco Inter via Mercado Pago, Mercado Pago, Pix comum e primeiro evento próprio; conta/taxas/jurídico/fiscal/operação pendentes. |
| Fases 2 e 3 | Parciais, iniciadas | Fases 2/3 em andamento; cupons entregues no repo; sandbox real e visitante pendentes; transferência, offline, reembolso, ledger e repasse fora do slice. |
| Fluxo G — Repasse (contas, repasses, ledger, PSP) | Implementado; migrar quando aprovar | Contas de recebimento (validação/suspensão/histórico), repasses (request/approve/mark-paid/reject/cancel, SoD + idempotência), ledger contábil, conciliação PSP, configuração de PSP (TEST/LIVE explícito) — sem repasse real nem ativação LIVE. |
| Fluxo H — Habilitação de organizadores (KYC) | Implementado; migração pendente de autorização | Fila/detail/correções/histórico admin, PF/PJ + representante, KYC por adapter plugável (TEST; LIVE recusa 503), webhook HMAC idempotente, revisão manual auditada, LIVE-prep explícita — plataforma permanece TEST até o Diretor ratificar. |
| Fluxo J — CRM (segmentos, campanhas, automações, recuperação e analytics) | Implementado; migração pendente de autorização | Inteligência comercial sobre usuários identificados: segmentos por compra, campanhas suppression-aware e auditadas, automações com retry (10 triggers), sweep idempotente de abandonos de checkout, recuperação sob restrição de comprador/PAID, 10 permissões `crm.*`, export CSV não-identificável para organizador — migrations e sem envio de campanha real sem configuração/autorização. |

| Fluxo I — Vitrine pública | Implementado; migração pendente de autorização | Catálogo público filtrado (busca/categoria/cidade/estado/faixa/free), vitrine de destaques (isFeatured), categorias/cidades/organizadores, favoritos e newsletter (consentimento), sitemap/robots/OG/JSON-LD, beacon de conversão por tipo, admin de vitrine — RLS PUBLISHED-only + políticas owner-only para favoritos/newsletter/auditoria. |

As evidências datadas, a cobertura RBAC e as pendências estão em [PHASE_0_1_STATUS.md](implementation/PHASE_0_1_STATUS.md).

## Documentos publicados

| Documento | Conteúdo normativo/técnico | Requisitos principais |
|---|---|---|
| [ARCHITECTURE.md](architecture/ARCHITECTURE.md) | Contexto, monólito modular, propriedade dos dados, API, transações, integrações e aceite. | ARC-001 a ARC-010 |
| [DATABASE_SCHEMA.md](architecture/DATABASE_SCHEMA.md) | Esquema lógico PostgreSQL, isolamento por organizador, estados, estoque, pagamentos, ingressos, check-in e ledger. | DB-001 a DB-010 |
| [RBAC_MATRIX.md](security/RBAC_MATRIX.md) | 83 ações, quatro perfis humanos, entidades não humanas, SoD e 21 cenários de teste. | RBAC-001 a RBAC-010; RBAC-T01 a RBAC-T21 |
| [ROADMAP.md](ROADMAP.md) | Ordem de construção, dependências, responsabilidades e definição de pronto. | Planejamento e gates de execução |
| [API_SPEC.yaml](api/API_SPEC.yaml) | Contrato OpenAPI 3.0.3 da foundation, slice comercial, repasse, habilitação/KYC e CRM (Fluxo J), segurança, schemas e RFC 7807. | 134 paths e 162 operações implementadas |
| [DEPLOYMENT.md](operations/DEPLOYMENT.md) | Versões, ambiente local, variáveis, migrations, CI e bloqueios de produção. | Execução reproduzível e recovery pendente de G7 |
| [PAYMENT_PROVIDERS.md](operations/PAYMENT_PROVIDERS.md) | Direção do produto, contrato Orders documentado, evidências locais e portas para dinheiro real. | Mercado Pago + Pix comum + evento próprio; sandbox/conta real pendentes |
| [RENDER_HOMOLOGACAO.md](../RENDER_HOMOLOGACAO.md) | Homologação privada free, roles runtime/definer, TLS, segredos, MFA, smoke e recuperação. | Controle de aplicação; deploy e aceite remoto pendentes |
| [PAYMENT_FLOW.md](architecture/PAYMENT_FLOW.md) | Fluxo de pagamento normativo (Fase 2): reserva, Pix, estados, webhook, reconciliação, concorrência, segurança. | Rascunho normativo produzido em 2026-12-22; não aceito; Fase 2 iniciada |
| [CRM_INTELLIGENCE.md](architecture/CRM_INTELLIGENCE.md) | Inteligência CRM (Fluxo J): modelo, regras de negócio, provedor de e-mail e limites. | Decreto e limite operativo deste fluxo |
| [PHASE_0_1_STATUS.md](implementation/PHASE_0_1_STATUS.md) | Evidências, testes, rastreabilidade RBAC e limites atuais. | Estado sem declaração prematura de conclusão |
| [PRODUCT_READINESS_AUDIT.md](implementation/PRODUCT_READINESS_AUDIT.md) | Auditoria de prontidão para produção (Fase 0): matriz de módulos, lacunas, riscos e plano de implementação. | Diagnóstico de 2026-12-22; não aceito; não autoriza produção |

## Mapa de rastreabilidade

| Pilar | Arquitetura | Dados | Acesso |
|---|---|---|---|
| Responsabilidades e isolamento entre organizadores | ARC-001, ARC-005 | DB-001, DB-008 | RBAC-001, RBAC-002, RBAC-003 |
| Núcleo comum para todas as categorias | ARC-002 | Categorias e perfis de extensão | Mesmos perfis, com escopo por recurso |
| Monólito modular | ARC-003 | Propriedade de tabelas por módulo | Permissões por ação |
| Estoque e conversão de venda | ARC-004, ARC-008 | DB-003 e algoritmo de reserva | Autorização de serviço e escopo do recurso |
| Pagamento autenticado e idempotente | ARC-007 | DB-005 | Entidade de webhook e workload |
| Auditoria e segregação de funções | ARC-006 | DB-004, DB-007 | RBAC-004, RBAC-008 |
| Ingressos e check-in | ARC-008 | DB-006 e credenciais rotativas | RBAC-006, RBAC-007 |
| LGPD e privacidade | ARC-010 | DB-009, consentimentos e retenção | RBAC-005, RBAC-006 e permissões de privacidade |
| Relatórios e exportações | ARC-005 | Mesmo escopo da leitura de origem | RBAC-009 |

## Próximos documentos planejados

Os arquivos abaixo ainda **não foram criados**. O vertical slice existe como implementação experimental e não declara retroativamente que seus pré-requisitos normativos foram aceitos:

| Arquivo planejado | Finalidade | Quando produzir |
|---|---|---|
| `architecture/TICKETING_FLOW.md` | Consolidar emissão, credencial, entrega, transferência, cancelamento e validação; registrar o escopo parcial atual. | Antes do aceite da Fase 3. |
| `security/SECURITY_LGPD.md` | Segurança, privacidade, retenção e governança. | Antes de dados pessoais reais; prazos definidos pelos responsáveis. |

`architecture/PAYMENT_FLOW.md` foi produzido (2026-12-22) como rascunho normativo para a Fase 2; antes do aceite da Fase 2 e de qualquer sandbox com dados reais, precisa de revisão humana e aceite formal.

## Regra de manutenção

Mudanças em estados, nomes de tabelas, códigos de permissão ou regras de tenant devem atualizar, na mesma alteração:

1. os documentos afetados;
2. a rastreabilidade;
3. as futuras migrações e seeds;
4. os testes de concorrência, financeiros e de autorização;
5. o contrato OpenAPI e o validador `corepack pnpm docs:validate`.

Divergências entre documentos e implementação devem ser tratadas como defeito a revisar, não escolhidas silenciosamente pelo agente. O estado atual e as exceções conhecidas são registrados no [relatório da foundation](implementation/PHASE_0_1_STATUS.md).
