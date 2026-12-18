# Arquitetura da plataforma de ingressos

| Campo | Valor |
|---|---|
| Status | Baseline técnica do Marco 1 da Fase 0 |
| Produto | JP2 TICKET-EVENTOS |
| Escopo | Arquitetura lógica, limites de módulos e regras transversais |
| Natureza | Especificação; este marco não implementa funcionalidades de venda |
| Documentos relacionados | [Modelo de dados](DATABASE_SCHEMA.md) · [Matriz RBAC](../security/RBAC_MATRIX.md) · [Roadmap](../ROADMAP.md) · [Índice da especificação](../README.md) |

> A diretriz de negócio foi aprovada pelo solicitante. As pendências identificadas nesta especificação não devem ser preenchidas por suposição do agente de desenvolvimento. Modelo de vendedor, fluxo de dinheiro, tributos, PSP, prazos de retenção e políticas de reembolso exigem validação dos responsáveis competentes.

## 1. Diretriz e objetivos

A plataforma será uma **ticketera independente, centralizada e administrada pela própria operação**. Não será um marketplace de autopublicação. A equipe interna cadastra e valida produtores, configura e aprova eventos, acompanha vendas e pagamentos e presta suporte.

### 1.1 Requisitos arquiteturais obrigatórios

| ID | Requisito |
|---|---|
| ARC-001 | Separar tecnicamente as responsabilidades da plataforma, da operação da ticketera e de cada organizador, sem presumir que são a mesma pessoa jurídica. |
| ARC-002 | Atender todas as categorias desde a concepção com um núcleo comum de eventos, estoque, pedidos, pagamentos, ingressos e check-in. |
| ARC-003 | Começar com um monólito modular; microsserviços somente quando métricas justificarem a separação. |
| ARC-004 | Manter PostgreSQL como autoridade de estoque, pedidos, pagamentos, ingressos e razão financeira. |
| ARC-005 | Aplicar autenticação, autorização e isolamento de organizador no backend em toda operação. |
| ARC-006 | Tornar auditáveis as mudanças privilegiadas, financeiras, de preço, capacidade e status. |
| ARC-007 | Nunca emitir ingresso com base apenas em retorno do navegador; exigir confirmação autenticada e idempotente do PSP. |
| ARC-008 | Impedir venda acima da capacidade e dupla validação online do mesmo ingresso por transações no banco. |
| ARC-009 | A ticketera possui repositório, banco, segredos, sessões, ambientes e deploy próprios. |
| ARC-010 | Tratar LGPD, segurança e privacidade como requisitos de desenho, não como texto institucional. |

### 1.2 Fora do escopo deste marco

- Código das aplicações, migrações executáveis e integração efetiva com PSP.
- Autopublicação de eventos por organizadores.
- Um sistema ou banco separado por categoria de evento.
- Processador de pagamentos próprio ou armazenamento de dados completos de cartão.
- Aplicativo nativo, afiliados, cronometragem, certificados automáticos, mapas de assentos e recomendações, salvo preparação de fronteira para evolução.
- Definição unilateral do modelo jurídico de venda, percentuais de comissão, CNAE ou obrigações fiscais.

## 2. Responsabilidades e contexto

| Ator | Responsabilidades | Limites |
|---|---|---|
| Plataforma tecnológica | Software, banco, segurança, vendas, emissão, integrações, logs e disponibilidade. | Não assume a realização material de cada evento. |
| Operação da ticketera | Prospecção, cadastro, análise documental, aprovação, configuração, atendimento, conciliação e suporte. | Não publica evento sem aprovação da versão vigente e documentos obrigatórios. |
| Organizador contratante | Realização do evento, informações fornecidas, estrutura, autorizações e obrigações contratualmente atribuídas. | Acessa somente os próprios recursos e relatórios autorizados; não publica nem altera condições financeiras diretamente. |
| Comprador | Compra, consulta e transferência quando permitida. | Não acessa dados de outros compradores, organizadores ou operações internas. |

A aprovação cadastral de um produtor **não** equivale à autorização de cada evento. A aprovação do evento deve avaliar documentos específicos por categoria, local e porte, conforme `document_requirements` e `event_document_checks` no [modelo de dados](DATABASE_SCHEMA.md#63-eventos-locais-e-documentos).

### 2.1 Superfícies e capacidades

| Aplicação | Capacidades principais | Fronteira de acesso |
|---|---|---|
| `storefront` | Catálogo público, página do evento, disponibilidade, reserva, checkout e área do comprador. | Conteúdo publicado e recursos próprios do comprador. |
| `admin` | Dashboard, organizadores, eventos, ingressos, pedidos, financeiro, reembolsos, participantes, check-in, atendimento, marketing, relatórios, segurança e configurações. | Permissões internas por ação; ações sensíveis exigem perfis adicionais e segregação. |
| `organizer` | Próprios eventos, documentos, pedidos, participantes, relatórios contratuais e check-in quando contratado. | Escopo obrigatório de `organizer_id`; nenhuma autopublicação. |
| `checkin` | Abertura operacional de sessão, leitura de QR Code, resultado de validação e contingência offline controlada. | Usuário/dispositivo vinculado ao evento, sessão e portão. |
| `api` | Autenticação, autorização, validação, rate limiting, idempotência e todos os módulos de domínio. | Única porta de acesso das experiências aos dados e integrações. |

## 3. Visão lógica

```text
┌──────────────── CAMADA DE EXPERIÊNCIA ────────────────┐
│ Storefront │ Admin │ Organizer │ Check-in PWA          │
└──────────────────────────┬─────────────────────────────┘
                           │ HTTPS / API versão /api/v1
┌──────────────────────────▼─────────────────────────────┐
│ API NestJS — monólito modular                          │
│ Autenticação · Autorização · Validação · Rate limiting │
│ Idempotência · Correlation ID · Tratamento de erros    │
│                                                        │
│ Identidade │ Organizadores │ Eventos │ Catálogo        │
│ Estoque │ Pedidos │ Pagamentos │ Ingressos │ Check-in  │
│ Financeiro │ Atendimento │ Marketing │ Auditoria       │
└───────┬────────────────────────────────────┬───────────┘
        │ autoridade transacional            │ trabalhos assíncronos
┌───────▼──────────┐                  ┌──────▼───────────┐
│ PostgreSQL       │                  │ Redis + BullMQ   │
│ + Prisma         │                  │ cache, locks de  │
│ Outbox           │                  │ apoio e filas    │
└──────────────────┘                  └──────────────────┘
        │
┌───────▼────────────────────────────────────────────────┐
│ Object Storage privado │ E-mail │ WhatsApp │ PSP       │
│ Antifraude │ Nota fiscal, quando aplicável             │
└────────────────────────────────────────────────────────┘
```

Redis pode acelerar leitura e coordenar expirações, mas **não é a fonte da verdade**. Uma reserva ou venda deve permanecer correta mesmo após perda do cache ou da fila.

## 4. Estrutura-alvo do monorepositório

A estrutura abaixo é a organização-alvo das próximas fases; neste marco são criados somente os documentos de especificação.

```text
ticketera-platform/
├── apps/
│   ├── storefront/          # Portal público
│   ├── admin/               # Painel da operação da ticketera
│   ├── organizer/           # Painel do produtor contratante
│   ├── api/                 # API NestJS e monólito modular
│   └── checkin/             # PWA de credenciamento
├── packages/
│   ├── database/            # Prisma, migrações e sementes revisadas
│   ├── contracts/           # DTOs e schemas compartilhados
│   ├── ui/                  # Componentes visuais sem regra de domínio
│   ├── permissions/         # Códigos e avaliação de acesso
│   ├── payments/            # Portas e contratos dos PSPs
│   ├── ticketing/           # Regras puras de ingressos
│   └── observability/       # Logs, métricas e rastreabilidade
├── infrastructure/
│   ├── docker/
│   ├── deployment/
│   └── monitoring/
├── docs/
│   ├── architecture/
│   ├── api/
│   ├── security/
│   └── operations/
└── .github/workflows/
```

Regras de dependência:

1. Aplicações web não acessam PostgreSQL, Redis ou Object Storage diretamente.
2. `packages/ui` não contém regra de negócio, pagamento, estoque ou permissão.
3. `packages/contracts` define formatos, não autoriza operações.
4. Regra de domínio existe uma única vez no módulo responsável; os painéis consomem a API.
5. Pacotes compartilhados não podem importar implementações das aplicações em `apps`.
6. Mudança de contrato público exige versão, teste de compatibilidade e atualização dos consumidores.

### 4.1 Stack tecnológica de referência

| Componente | Tecnologia de referência | Função |
|---|---|---|
| Web e PWA | Next.js + TypeScript | Portal, painéis e check-in responsivo. |
| API | NestJS + TypeScript | Regras de negócio e contratos da API. |
| Banco e ORM | PostgreSQL + Prisma | Dados transacionais, migrações e versionamento do esquema. |
| Cache e filas | Redis + BullMQ ou equivalente | Cache, apoio a reservas temporárias e processamento assíncrono. |
| Arquivos | Object Storage privado | Fotos, documentos, comprovantes e payloads restritos. |
| Hospedagem | Render ou equivalente | Deploy gerenciado, a confirmar em `DEPLOYMENT.md`. |
| Observabilidade | Logs estruturados, métricas e traces | Diagnóstico, auditoria e alertas. |

Versões, provedor final e topologia serão fixados em `DEPLOYMENT.md`; a autoridade transacional permanece no PostgreSQL, independentemente do provedor de cache ou fila.

## 5. Módulos e propriedade dos dados

| Módulo | Responsabilidade e tabelas que possui | Dependências permitidas |
|---|---|---|
| Identidade | `users`, `roles`, `permissions`, `user_roles`, `sessions`, MFA. | Nenhum módulo de negócio define autenticação própria. |
| Autorização | Avaliação de permissões, escopo de organizador e segregação de funções. | Consome identidade e metadados do recurso; não duplica cadastro de papéis. |
| Organizadores | `organizers`, contratos e documentos do produtor. | Identidade e Documentos. |
| Eventos | `events`, categorias, venues, requisitos e perfis de categoria. | Organizadores; publica fatos de mudança de status. |
| Catálogo | `sectors`, `ticket_types`, `ticket_batches` e cupons de configuração. | Eventos; não altera pedido já emitido. |
| Estoque | `ticket_inventories`, `sector_inventories`, `inventory_reservations`. | Catálogo; é o único módulo que altera contadores de estoque. |
| Pedidos | `carts`, `cart_items`, `orders`, `order_items`, redenções de cupom. | Estoque e Catálogo; não confirma pagamento por conta própria. |
| Pagamentos | `payment_intents`, `transactions`, `refunds`, `webhook_events` e adaptadores PSP. | Pedidos; publica fato de pagamento confirmado. |
| Ingressos | `tickets`, credenciais, transferências e emissão. | Pedidos e Pagamentos; não consulta retorno do navegador como prova. |
| Check-in | dispositivos, sessões, logs e `ticket_validations`. | Ingressos; dispositivo só opera no evento e portão autorizados. |
| Financeiro | `fee_schedules`, `fees`, `settlements`, `payouts`, contas e `ledger_entries`. | Recebe fatos de Pedidos/Pagamentos/Ingressos; não reescreve esses domínios. |
| Atendimento | chamados, mensagens e incidentes. | Referência a recursos autorizados, sem cópia irrestrita de dados. |
| Auditoria | `audit_logs`, trilhas e evidências de consentimento. | Todos publicam fatos; nenhum módulo edita a trilha. |
| Notificações | modelos, envios e status de e-mail/WhatsApp. | Consome eventos de domínio; não decide estado de pagamento. |
| Relatórios | consultas e exportações autorizadas. | Somente leitura; aplica o mesmo RBAC e escopo das APIs de origem. |

**Proibição central:** um módulo não executa `UPDATE` ou `DELETE` em tabela pertencente a outro módulo. Comunicações síncronas internas usam serviços de aplicação explícitos; comunicações assíncronas usam outbox e consumidores idempotentes.

## 6. Contratos transversais da API

### 6.1 Convenções mínimas

- REST sob `/api/v1`, JSON UTF-8, OpenAPI como contrato a ser publicado em `docs/api/API_SPEC.yaml`.
- Erros no formato `application/problem+json`, com `type`, `title`, `status`, `detail`, `code` e `correlation_id`; não expor stack trace, SQL ou segredos.
- `Idempotency-Key` obrigatória em criação de reserva, pedido, tentativa de pagamento, reembolso, transferência e repasse.
- A chave de idempotência tem escopo por principal, endpoint e organizador quando aplicável; o hash da requisição detecta reutilização com payload diferente.
- Paginação por cursor nos endpoints de grande volume; filtros não podem remover a restrição de tenant.
- `version` e `If-Match` para atualização otimista de recursos concorrentes; estoque usa também bloqueio transacional.
- Toda requisição e tarefa recebe `correlation_id`; esse ID propaga para logs, outbox, webhooks e auditoria.

### 6.2 Autenticação e sessão

- Senhas com hash adaptativo Argon2id; nunca registrar senha ou token em log.
- Aplicações web usam cookie de sessão `HttpOnly`, `Secure`, `SameSite` adequado e proteção CSRF nas mutações.
- Dispositivos e integrações usam credenciais próprias, com escopo, expiração e revogação; não compartilham sessão humana.
- MFA obrigatório para administrador master e para operadores com permissões privilegiados.
- Refresh token com rotação e armazenamento somente do hash; revogação é verificada no backend.
- CORS restrito às origens oficiais por ambiente; nada de curinga com credenciais.

A matriz normativa de ações está em [RBAC_MATRIX.md](../security/RBAC_MATRIX.md). Esconder botões é apenas uma questão de usabilidade: a API deve repetir a verificação.

### 6.3 Rate limiting e antifraude

Limites por conta, IP, dispositivo, endpoint e organizador, com tratamento específico para login, MFA, checkout, pagamento, transferência e validação. O valor inicial de cada limite será configurado e testado, não espalhado pelo código. Bloqueio de taxa não substitui antifraude nem autorização.

## 7. Fluxos arquiteturais normativos

### 7.1 Cadastro, aprovação e publicação

1. Interno cadastra organizador e coleta documentos; organizador não se autopublica.
2. Validação cadastral e contratação são registradas separadamente da validação do evento.
3. Interno configura evento, local, setores, tipos, lotes, capacidades, preços, regras e meios de pagamento.
4. O sistema avalia `document_requirements` aplicáveis e impede aprovação com requisito obrigatório pendente ou rejeitado.
5. Aprovador interno autorizado revisa a versão exata; o criador ou o último editor não pode aprovar a própria configuração.
6. Publicação exige evento `APPROVED`, `approved_revision = revision`, contrato ativo, configuração válida e permissão de publicação.
7. Mudança de preço, capacidade, condição financeira ou conteúdo sensível incrementa `revision` e invalida a aprovação anterior; em evento publicado, exige suspensão antes da nova submissão.
8. Pedido existente conserva snapshot de preço e condições; nenhuma alteração retroativa silenciosa é permitida.

Estados canônicos estão no [modelo de dados](DATABASE_SCHEMA.md#8-máquinas-de-estado).

### 7.2 Reserva, checkout e pagamento

1. API valida evento publicado, janela de vendas, lote ativo, limites e capacidade.
2. O módulo de Estoque reserva atomicamente no PostgreSQL, com prazo e quantidade.
3. O módulo de Pedidos calcula totais com preços, taxas e descontos vigentes; o resultado é persistido.
4. O módulo de Pagamentos cria a tentativa no PSP. Dados de cartão usam componente hospedado/tokenizado pelo PSP.
5. PSP envia webhook autenticado. A API verifica assinatura, replay e identificador externo antes do processamento.
6. Webhook é persistido uma única vez, processado com lock e registrado de forma idempotente.
7. Pagamento confirmado converte a reserva em venda; somente então o módulo de Ingressos pode emitir.
8. Expiração, webhook duplicado e concorrência são tratados pelas regras de [integridade](DATABASE_SCHEMA.md#9-reserva-e-conversão-de-estoque).

O detalhamento de checkout, estorno e conciliação será normativo em `PAYMENT_FLOW.md`, antes da Fase 2/4 correspondente.

### 7.3 Emissão e entrega

- Um ingresso por unidade vendida, com UUID interno, identificador público e credencial aleatória de alta entropia.
- O QR Code é assinado ou protegido por token; o banco guarda hash, cifra protegida e metadados necessários, nunca o token bruto em log.
- CPF, telefone, e-mail e demais dados pessoais não vão no QR Code.
- No monólito, emissão, decremento da reserva e incremento da venda ocorrem na mesma transação PostgreSQL. Uma saga futura exigirá outbox, estados recuperáveis e prova de que não duplica efeitos.
- Reentrega usa a área autenticada do comprador; número do pedido ou e-mail isolados não autorizam acesso.

### 7.4 Check-in

- Online: verificar assinatura/credencial, escopo do dispositivo, sessão, evento e status; bloquear o ingresso; gravar o primeiro resultado válido; bloquear duplicidade.
- Reconciliação offline: bloquear o ingresso no servidor antes de aceitar o resultado; registrar duplicidade e incidente quando já existir sucesso, sem apagar evidências.
- `ticket_validations` possui índice único que impede mais de uma validação bem-sucedida registrada no servidor, online ou offline reconciliada. Isso não elimina a possibilidade de duplicidade entre dispositivos desconectados, que deve ser tratada na reconciliação.
- Offline: somente contingência controlada por lote, dispositivo, credencial e procedimento operacional. Dois portões desconectados não podem garantir unicidade global; reconciliações e duplicidades devem ser sinalizadas, nunca ocultadas.

### 7.5 Financeiro e reembolso

- GMV, receita da ticketera, valores do organizador, taxas do PSP, impostos, reembolsos e repasses são conceitos distintos.
- Toda movimentação usa lançamentos de débito/crédito balanceados em `ledger_entries`; ajuste é estorno compensatório, nunca edição do histórico.
- Reembolso atualiza, na mesma orquestração transacional e idempotente, pagamento, pedido, ingressos afetados e financeiro.
- Nenhum repasse é executado antes da definição jurídica do vendedor formal, do fluxo de dinheiro e das condições contratuais.

## 8. Transações, concorrência e mensagens

### 8.1 Limites de transação

| Operação | Limite obrigatório |
|---|---|
| Reservar | Locks na ordem global (carrinho → setores → lotes → reservas) + verificação + reserva + contadores em uma transação PostgreSQL. |
| Confirmar pagamento | Locks na ordem global começando pelo pedido + transição permitida + conversão de estoque + emissão. |
| Emitir | Quantidade vendida, ingressos e credenciais consistentes; novas tentativas não duplicam. |
| Validar online | Lock do ingresso + verificação de credencial + único sucesso + log da tentativa. |
| Reembolsar | Locks na ordem global + reembolso + estado dos ingressos + lançamentos compensatórios + outbox. |
| Repassar | Liquidação fechada e conciliada + aprovação + lançamentos + repasse idempotente. |

A ordem global completa está na [seção 9.1 do modelo de dados](DATABASE_SCHEMA.md#91-algoritmo-obrigatório-de-reserva) e é obrigatória para reserva, expiração, webhook e reembolso. Nenhuma chamada externa ao PSP ocorre com locks abertos. Timeouts e novas tentativas têm backoff e são idempotentes; uma nova tentativa não pode contornar uma transição de estado inválida.

### 8.2 Outbox e filas

- `outbox_messages` é gravada na mesma transação da mudança de domínio.
- Um relay de publicação envia para Redis/BullMQ ou broker equivalente; consumidor registra `inbox_messages` para deduplicar.
- Entrega é pelo menos uma vez; consumidores devem ser idempotentes.
- Falha de e-mail/WhatsApp não desfaz compra ou pagamento.
- Falha financeira ou de emissão vai para fila de exceção com alarme e reprocessamento controlado.

## 9. Núcleo comum e módulos por categoria

O fluxo de compra, pagamento, emissão e validação não se ramifica por categoria. A categoria seleciona um perfil de extensão e requisitos documentais.

| Categoria | Extensão lógica | Exemplos de dados específicos |
|---|---|---|
| Esportes e corridas | `event_sport_profiles` e dados de inscrição | Distância, faixa etária, camiseta, kit, número de peito e retirada. |
| Shows e festivais | `event_show_profiles` | Classificação indicativa, sessões, áreas e regras de acesso. |
| Congressos e cursos | `event_congress_profiles` | Trilhas, palestras, certificados e listas de presença. |
| Feiras e experiências | `event_experience_profiles` | Sessões, períodos, expositores e ingressos combinados. |

Novos campos específicos não podem alterar o significado de `orders`, `payment_intents`, `tickets` ou `ledger_entries`. Perfis opcionais pertencem à fase de especialização; o núcleo deve permanecer utilizável sem eles.

## 10. Segurança, privacidade e auditoria

- Negação por padrão no backend, isolamento por `organizer_id`, propriedade por comprador e escopo por dispositivo.
- Criptografia em trânsito e em repouso; segredos em gerenciador próprio por ambiente.
- Object Storage privado para documentos e payloads; URLs pré-assinadas de curta duração e autorização prévia.
- Minimização, finalidade, consentimento, correção, solicitações de titulares e anonimização quando juridicamente permitida.
- Logs estruturados sem senha, token, cartão, QR Code ou dado pessoal desnecessário.
- `audit_logs` e `ledger_entries` são append-only; proteção no banco complementa a proteção na aplicação.
- Backup automático e teste de restauração; RPO/RTO e retenção serão definidos em `DEPLOYMENT.md` e `SECURITY_LGPD.md`.
- Terceirização do cartão reduz exposição, mas não elimina automaticamente o escopo PCI aplicável.

## 11. Integrações externas

### PSP

O adaptador deve oferecer criação/consulta de cobrança, Pix, autorização/captura de cartão, cancelamento quando aplicável, reembolso, webhook autenticado e conciliação. Split/subcontas só serão ativados se juridicamente e contratualmente aprovados.

Contrato mínimo do adaptador: `createIntent`, `getIntent`, `cancelIntent`, `createRefund`, `getRefund` e `verifyWebhook`. Nenhum adaptador pode transformar webhook não autenticado em pagamento pago.

### Demais integrações

- E-mail e WhatsApp: templates versionados, opt-out quando aplicável e registro de entrega sem conteúdo sensível em log.
- Object Storage: documentos, comprovantes e payloads brutos com controle de acesso e hash de integridade.
- Antifraude: decisão e motivos armazenados sem usar resultado como substituto de autorização.
- Nota fiscal: somente quando aplicável e após definição fiscal; falha de integração não pode corromper a razão interna.

## 12. Observabilidade e operação

Métricas mínimas de plataforma: latência e erros por endpoint, fila e idade da mensagem, reservas expirando, pagamentos pendentes, webhooks não processados, falhas de emissão, duplicidades de check-in, repasses pendentes e saturação do banco.

Indicadores de negócio exigidos no painel, sempre com filtro de tenant e sem misturar GMV e receita:

- GMV, receita da ticketera, taxa média por pedido e valores devidos aos organizadores;
- ingressos vendidos, conversão do funil de checkout, pagamentos pendentes/expirados e ocupação da capacidade;
- vendas por evento, produtor e categoria;
- estornos, chargebacks, reembolsos e repasses pendentes/realizados;
- entradas realizadas e participantes ausentes, derivados de `tickets` e `ticket_validations`.

O funil usa timestamps de `carts`, `inventory_reservations`, `orders` e `payment_intents`. As fórmulas contábeis de GMV, receita, taxa média, conversão e participantes ausentes serão definidas no fluxo financeiro e de relatórios, com janela de tempo e tratamento de reembolsos explícitos; o painel não deve improvisar essas fórmulas.

Alertas críticos: pagamento confirmado sem pedido consistente, emissão falhando, estoque negativo ou divergente, webhook repetidamente falhando, ledger desbalanceado e acesso privilegiado anômalo. Dashboards devem distinguir GMV de receita da ticketera.

Logs, métricas e traces carregam `correlation_id`; dados sensíveis são redigidos antes da persistência.

## 13. Ambientes e implantação

`Development`, `Staging` e `Production` terão banco, credenciais, filas, storage e segredos independentes. Staging usa PSP em sandbox e dados sintéticos ou devidamente anonimizados.

CI deve executar lint, tipagem, testes unitários e de integração, análise de vulnerabilidades e validação de migrações. Deploy é controlado, com rollback de aplicação e plano de rollback/forward-fix de migração. Migração destrutiva ou financeira exige revisão específica e backup/restauração testados.

Detalhes de topologia, backup, RPO/RTO e procedimentos ficarão em `DEPLOYMENT.md`; este documento não declara valores ainda não aprovados.

## 14. Requisitos não funcionais e verificação

| Área | Critério mínimo de aceite |
|---|---|
| Isolamento | Organizador A não lê/altera recurso de B mesmo alterando IDs, filtros ou exportação. |
| Estoque | Compras concorrentes nunca ultrapassam capacidade de lote ou setor. |
| Pagamento | Webhooks duplicados e novas tentativas não criam pedido, pagamento ou ingresso duplicado. |
| Ingresso | Credencial inválida/revogada é rejeitada; QR Code não contém PII. |
| Check-in | Segunda validação online válida do mesmo ingresso é bloqueada e auditada. |
| Financeiro | Débitos = créditos por grupo; comissão e valores devidos reconciliam com a transação. |
| Reembolso | Pedido, pagamento, ingressos e ledger permanecem consistentes após novas tentativas. |
| Auditoria | Ação privilegiada registra ator, escopo, recurso, antes/depois e correlation ID. |
| Recuperação | Backup é restaurado em ambiente isolado e validade é evidenciada. |
| Performance | Checkout e check-in passam por teste de carga com metas aprovadas antes da produção. |
| Privacidade | Solicitação de titular e anonimização preservam obrigatoriedades legais e integridade financeira. |

Metas numéricas de disponibilidade, latência, RPO/RTO e carga serão aprovadas em documentos operacionais específicos; não se deve declarar conformidade sem teste e evidência.

## 15. Pendências que bloqueiam implementação correspondente

| Pendência | Responsável recomendado | Bloqueia |
|---|---|---|
| Domínios definitivos | Direção/Produto | Configuração pública e origens de produção. |
| Vendedor formal e titular do recebimento | Jurídico, contábil e direção | PSP de produção, split, repasses e textos de compra. |
| Escolha e habilitação do PSP | Financeiro/Jurídico/Tecnologia | Integração real e conciliação. |
| Tabela de taxas e comissão | Direção/Financeiro | Cobrança e cálculo financeiro real. |
| Matriz de documentos por categoria/local/porte | Operação/Jurídico | Aprovação automática de eventos. |
| Políticas de cancelamento, adiamento e reembolso | Jurídico/Operação | Regras de reembolso por categoria. |
| Checkout para visitante | Produto/Segurança/Jurídico | Endpoint de compra não autenticado; padrão seguro é exigir conta. |
| Política de contingência offline | Operação/Segurança | Modo offline de check-in. |
| Retenção, RPO/RTO e metas de serviço | Segurança/Operação | Produção e exclusão/anonimização. |

## 16. Rastreabilidade do Marco 1

| Arquitetura | Dados | RBAC |
|---|---|---|
| ARC-001, ARC-005 | DB-001, DB-008 | RBAC-001, RBAC-002, RBAC-003 |
| ARC-004, ARC-008 | DB-003, DB-006 | RBAC-007 |
| ARC-006 | DB-004, DB-007 | RBAC-004, RBAC-008 |
| ARC-007 | DB-005 | Entidade de serviço no RBAC |
| ARC-002 | Perfis de categoria e núcleo comum | Mesmos perfis, escopos por recurso |
| ARC-010 | Consentimentos, minimização e retenção | RBAC-006 e permissões de privacidade |

**Resultado deste marco:** limites e responsabilidades definidos, modelo lógico e matriz de acesso coerentes. Nenhuma fase de venda deve ser considerada iniciada sem resolver as pendências que lhe sejam aplicáveis e produzir as especificações de fluxo restantes.
