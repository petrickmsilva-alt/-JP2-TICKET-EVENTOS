# JP2 TICKET-EVENTOS — Índice da especificação de engenharia

## Status

| Entrega | Estado | Resultado |
|---|---|---|
| Marco 1 — Arquitetura, dados e RBAC | Baseline documentada | Arquitetura, modelo lógico e matriz de permissões relacionados entre si. |
| Foundation Fase 0 + Fase 1 | Executável, sem aceite formal | API, banco/RLS, web, OpenAPI, testes e CI implementados com dados fictícios; fases não declaradas concluídas. |
| Demonstração Render free | Preparação local; remoto pendente | Blueprint, TLS, conta única+MFA, locks e guia operacional; nenhum deploy remoto aplicado. |
| Demais fluxos e operação | Planejado/bloqueado por gates | Não iniciar desenvolvimento dependente sem a especificação e as decisões correspondentes. |
| Aplicações e vendas | Foundation sem comércio | Existem apps API e web; não há integração com PSP nem funcionalidade de venda. |

As evidências datadas, a cobertura RBAC e as pendências estão em [PHASE_0_1_STATUS.md](implementation/PHASE_0_1_STATUS.md).

## Documentos publicados

| Documento | Conteúdo normativo/técnico | Requisitos principais |
|---|---|---|
| [ARCHITECTURE.md](architecture/ARCHITECTURE.md) | Contexto, monólito modular, propriedade dos dados, API, transações, integrações e aceite. | ARC-001 a ARC-010 |
| [DATABASE_SCHEMA.md](architecture/DATABASE_SCHEMA.md) | Esquema lógico PostgreSQL, isolamento por organizador, estados, estoque, pagamentos, ingressos, check-in e ledger. | DB-001 a DB-010 |
| [RBAC_MATRIX.md](security/RBAC_MATRIX.md) | 71 ações, quatro perfis humanos, entidades não humanas, SoD e 17 cenários de teste. | RBAC-001 a RBAC-010; RBAC-T01 a RBAC-T17 |
| [ROADMAP.md](ROADMAP.md) | Ordem de construção, dependências, responsabilidades e definição de pronto. | Planejamento e gates de execução |
| [API_SPEC.yaml](api/API_SPEC.yaml) | Contrato OpenAPI 3.0.3 da foundation, segurança, schemas e RFC 7807. | 31 paths e 38 operações implementadas |
| [DEPLOYMENT.md](operations/DEPLOYMENT.md) | Versões, ambiente local, variáveis, migrations, CI e bloqueios de produção. | Execução reproduzível e recovery pendente de G7 |
| [RENDER_DEMO.md](../RENDER_DEMO.md) | Demonstração privada free, papel runtime, TLS, segredos, MFA, smoke e recuperação. | Controle de aplicação; deploy e aceite remoto pendentes |
| [PHASE_0_1_STATUS.md](implementation/PHASE_0_1_STATUS.md) | Evidências, testes, rastreabilidade RBAC e limites atuais. | Estado sem declaração prematura de conclusão |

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

Os arquivos abaixo ainda **não foram criados**:

| Arquivo planejado | Finalidade | Quando produzir |
|---|---|---|
| `architecture/PAYMENT_FLOW.md` | Checkout, PSP, webhooks, estornos e conciliação. | Antes da Fase 2, com as decisões financeiras aplicáveis. |
| `architecture/TICKETING_FLOW.md` | Emissão, credencial, entrega, transferência, cancelamento e validação. | Antes da Fase 3. |
| `security/SECURITY_LGPD.md` | Segurança, privacidade, retenção e governança. | Antes dos fluxos que tratam credenciais e dados pessoais; prazos definidos pelos responsáveis. |

## Regra de manutenção

Mudanças em estados, nomes de tabelas, códigos de permissão ou regras de tenant devem atualizar, na mesma alteração:

1. os documentos afetados;
2. a rastreabilidade;
3. as futuras migrações e seeds;
4. os testes de concorrência, financeiros e de autorização;
5. o contrato OpenAPI e o validador `corepack pnpm docs:validate`.

Divergências entre documentos e implementação devem ser tratadas como defeito a revisar, não escolhidas silenciosamente pelo agente. O estado atual e as exceções conhecidas são registrados no [relatório da foundation](implementation/PHASE_0_1_STATUS.md).
