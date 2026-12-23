# Modelo de dados e regras de integridade

| Campo | Valor |
|---|---|
| Status | Baseline lógica do Marco 1 da Fase 0 |
| Produto | JP2 BUSINESS Holdings · PLATAFORMA MASTERPLAY |
| Banco-alvo | PostgreSQL, com Prisma e migrações versionadas |
| Escopo | Entidades, relacionamentos, estados e invariantes; não é migração executável |
| Documentos relacionados | [Arquitetura](ARCHITECTURE.md) · [Matriz RBAC](../security/RBAC_MATRIX.md) · [Roadmap](../ROADMAP.md) · [Índice](../README.md) |

## 1. Princípios normativos

| ID | Regra |
|---|---|
| DB-001 | Todo recurso pertencente a um organizador possui `organizer_id` direto ou uma cadeia obrigatória de FKs até esse organizador; uma consulta não pode confiar apenas em ID recebido do navegador. |
| DB-002 | Valores monetários usam `bigint` na menor unidade da moeda + `currency_code`; nunca `float` ou `double precision`. |
| DB-003 | Reserva, baixa e estorno de estoque são atômicos no PostgreSQL; Redis não é autoridade. |
| DB-004 | Razão financeira e trilha de auditoria são append-only; correções usam lançamentos compensatórios. |
| DB-005 | Webhook e operação externa são idempotentes, autenticados e rastreáveis; nova tentativa não duplica efeito. |
| DB-006 | Existe no máximo uma validação bem-sucedida registrada no servidor por ingresso, online ou offline reconciliada, reforçada por índice único; isso não presume unicidade entre dispositivos desconectados. |
| DB-007 | Preço, capacidade, status e configuração financeira têm histórico e versão; transação relevante não sofre exclusão física. |
| DB-008 | Pedido conserva snapshots de preço, taxa, contrato e condições; mudança posterior não reescreve compra concluída. |
| DB-009 | Dados pessoais são minimizados; exclusão ou anonimização respeita retenção legal e integridade financeira. |
| DB-010 | Chaves estrangeiras, checks e índices únicos reforçam no banco o que for possível; a aplicação complementa regras entre tabelas. |

## 2. Convenções físicas e lógicas

1. Nomes de tabelas e colunas em `snake_case`, no plural para tabelas.
2. Salvo indicação contrária, toda tabela possui `id uuid PRIMARY KEY` e `created_at timestamptz NOT NULL DEFAULT now()`. UUIDs são gerados por função segura do banco ou pela aplicação.
3. Tabelas mutáveis possuem `updated_at timestamptz NOT NULL DEFAULT now()`; recursos concorrentes listados neste documento possuem `version integer NOT NULL DEFAULT 1` para controle otimista.
4. Instantes usam `timestamptz` e são armazenados em UTC. Evento também guarda `timezone` no padrão IANA para interpretar horários locais.
5. Quantidades são `integer` com check de não negatividade; valores monetários são `bigint`; porcentuais e comissões usam `basis_points integer`, em que `10.000 = 100%`.
6. `currency_code` é `char(3)` no padrão ISO 4217. Todas as linhas de uma mesma transação financeira devem usar a mesma moeda; conversão de moeda não está no escopo inicial.
7. FKs usam `ON DELETE RESTRICT` por padrão. Não há cascade que apague pedido, pagamento, ingresso vendido, webhook financeiro, ledger ou auditoria.
8. `jsonb` é permitido para condições versionadas, metadados de categoria e snapshots explicitamente validados. Não substitui colunas necessárias para invariantes, consulta de tenant ou integridade financeira.
9. Exclusão lógica usa `status` ou `revoked_at`, conforme a entidade. Anonimização é procedimento controlado, não `DELETE` em cascata.
10. A versão do PostgreSQL, as extensões e os parâmetros de conexão serão fixados em `DEPLOYMENT.md`; as migrações devem usar somente recursos aprovados nesse documento.
11. Nos dicionários, `NULL` marca anulabilidade explícita. As demais colunas de domínio são obrigatórias; timestamps como `approved_at`, `signed_at`, `last_login_at` e `processed_at` ficam nulos até o evento correspondente, mesmo quando a notação curta não repetir `NULL`. Exceções, como `password_hash` para identidade federada, estão declaradas no item específico.

## 3. Isolamento entre organizadores

### 3.1 Vínculo obrigatório

Tabelas-raiz de tenant — como `venues`, `events`, `sectors`, `ticket_types`, `ticket_batches`, `carts`, `orders`, `payment_intents`, `tickets`, `checkin_devices`, `settlements` e `payouts` — possuem `organizer_id uuid NOT NULL REFERENCES organizers(id)`.

Tabelas-filhas podem herdar o vínculo por uma cadeia não nula, mas tabelas de alto risco (`order_items`, `inventory_reservations`, `transactions`, `ticket_credentials`, `ticket_validations`, `ledger_entries`) também repetem `organizer_id` para política e auditoria. Essa redundância é validada por FK composta; não é permitido divergência entre os vínculos.

Toda tabela-raiz de tenant possui `UNIQUE (id, organizer_id)`. Exemplos de FKs compostas obrigatórias:

```text
events(venue_id, organizer_id)       -> venues(id, organizer_id)
sectors(event_id, organizer_id)      -> events(id, organizer_id)
ticket_types(sector_id, organizer_id) -> sectors(id, organizer_id)
ticket_batches(ticket_type_id, organizer_id)
                                     -> ticket_types(id, organizer_id)
orders(event_id, organizer_id)       -> events(id, organizer_id)
tickets(event_id, organizer_id)      -> events(id, organizer_id)
ledger_entries(order_id, organizer_id)
                                     -> orders(id, organizer_id), quando order_id existir
```

Uma consulta do painel do organizador deve conter o predicado de tenant derivado da sessão e do recurso carregado no servidor. Receber `event_id`, `order_id` ou `organizer_id` na URL nunca concede acesso.

### 3.2 Row Level Security como defesa em profundidade

- RLS será habilitado e forçado nas tabelas de tenant; a role de runtime não será proprietária nem terá `BYPASSRLS`.
- A API deriva o contexto após autenticar e o define com `set_config(..., true)`, em transação, usando valores do servidor. O navegador nunca envia `is_internal`, lista de organizadores ou role de banco.
- Pool de conexões deve limpar contexto entre transações. Autorização na aplicação continua obrigatória; RLS não a substitui.
- As migrações usam role separada, sem permissão de runtime para alterar policies ou desativar RLS.
- As policies de comprador usam `buyer_user_id` ou titularidade atual; as policies de dispositivo usam vínculo ativo com evento/sessão.

## 4. Identidade, papéis e sessões

### 4.1 `users`

Colunas mínimas: `email_normalized text NOT NULL UNIQUE`, `email text NOT NULL`, `full_name text NOT NULL`, `password_hash text`, `status text NOT NULL`, `mfa_enabled boolean NOT NULL DEFAULT false`, `last_login_at timestamptz NULL`, `created_at`, `updated_at`.

- `status`: `PENDING_VERIFICATION`, `ACTIVE`, `BLOCKED`.
- `password_hash` pode ser nulo somente para identidade federada formalmente implementada; nenhum login local sem hash.
- E-mail normalizado é usado para unicidade; o endereço original é preservado para comunicação.

### 4.2 `roles`, `permissions`, `role_permissions`

- `roles`: `code text UNIQUE`, `name text`, `profile_type text CHECK (profile_type IN ('MASTER_ADMIN', 'INTERNAL_OPERATOR', 'ORGANIZER', 'BUYER'))`, `scope text CHECK (scope IN ('GLOBAL', 'ORGANIZER'))`, `is_system boolean`.
- `permissions`: `code text UNIQUE`, `description text`, `is_system boolean`.
- `role_permissions`: `(role_id, permission_id)` como PK composta, além de `created_at`.
- Um check composto exige `profile_type = 'ORGANIZER'` somente com `scope = 'ORGANIZER'`; os demais perfis usam `scope = 'GLOBAL'`.
- Códigos de permissão são a fonte compartilhada com [RBAC_MATRIX.md](../security/RBAC_MATRIX.md); nova permissão entra por migração revisada e negação por padrão para perfis não master.

### 4.3 `user_roles`

Colunas: `user_id`, `role_id`, `organizer_id NULL`, `granted_by`, `granted_at`, `revoked_at NULL`, `revoked_by NULL`.

- Papel `GLOBAL` exige `organizer_id IS NULL`; papel `ORGANIZER` exige `organizer_id IS NOT NULL`.
- Essa regra entre tabelas será reforçada por trigger, além da validação na aplicação.
- Índices únicos parciais evitam concessões ativas duplicadas:

```sql
CREATE UNIQUE INDEX uq_user_roles_global_active
  ON user_roles (user_id, role_id)
  WHERE organizer_id IS NULL AND revoked_at IS NULL;

CREATE UNIQUE INDEX uq_user_roles_organizer_active
  ON user_roles (user_id, role_id, organizer_id)
  WHERE organizer_id IS NOT NULL AND revoked_at IS NULL;
```

### 4.4 `sessions` e `mfa_enrollments`

- `sessions`: `user_id`, `refresh_token_hash text UNIQUE`, `mfa_verified_at NULL`, `expires_at`, `revoked_at NULL`, `last_seen_at NULL`, `user_agent`, `ip_address`.
- somente hashes de refresh token são armazenados; rotação e revogação são obrigatórias.
- `mfa_enrollments`: `user_id`, `method`, `secret_encrypted`, `status`, `verified_at NULL`, `revoked_at NULL`; segredo nunca aparece em log ou resposta comum.
- IP e user agent têm finalidade de segurança, retenção limitada e acesso restrito.

## 5. Organizadores, contratos e documentos

### 5.1 `organizers`

Colunas: `legal_name`, `trade_name`, `tax_id_encrypted`, `tax_id_hash UNIQUE`, `status`, `primary_contact_user_id NULL`, `validation_notes text` de acesso interno, `validated_by NULL`, `validated_at NULL`, `approved_by NULL`, `approved_at NULL`, `created_by`, `updated_at`, `version`.

- `status`: `DRAFT`, `PENDING_VALIDATION`, `APPROVED`, `REJECTED`, `SUSPENDED`.
- Hash permite unicidade/consulta controlada sem expor o documento; criptografia e acesso ao valor original são restritos.
- Cadastro aprovado não aprova automaticamente eventos. Validação e aprovação exigem autores diferentes do criador, conforme RBAC.

### 5.2 `organizer_contracts`

Colunas: `organizer_id`, `contract_number`, `version`, `status`, `commercial_model NULL`, `terms_snapshot jsonb`, `contract_document_key`, `valid_from`, `valid_until NULL`, `signed_at NULL`, `created_by`, `updated_at`.

- `status`: `DRAFT`, `PENDING_SIGNATURE`, `ACTIVE`, `SUSPENDED`, `TERMINATED`.
- `commercial_model`: somente `INTERMEDIATION` ou `TICKET_SALE`, quando preenchido.
- Venda real exige modelo jurídico aprovado, contrato `ACTIVE` e snapshot das condições aplicáveis. Até lá, payout e split permanecem bloqueados.
- `UNIQUE (organizer_id, contract_number, version)`.

### 5.3 `organizer_documents` e `event_documents`

Colunas comuns: vínculo com `organizer_id` e, no segundo caso, `event_id`; `requirement_id NULL`, `document_type`, `status`, `storage_object_key UNIQUE`, `mime_type`, `size_bytes`, `sha256`, `uploaded_by`, `reviewed_by NULL`, `reviewed_at NULL`, `rejection_reason NULL`, `valid_until NULL`, `version`.

- `status`: `PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`.
- Objeto fica em storage privado; a tabela não guarda URL pública permanente.
- Substituir documento cria nova versão/registro; a análise anterior permanece auditável. A aprovação exige `uploaded_by != reviewed_by`.

### 5.4 `document_requirements` e `event_document_checks`

- `document_requirements`: `scope` (`ORGANIZER` ou `EVENT`), `category_id NULL`, `document_type`, `condition_json`, `condition_version`, `mandatory boolean`, `active boolean`, `valid_from`, `valid_until NULL`.
- `event_document_checks`: `event_id`, `organizer_id`, `requirement_id`, `document_id NULL`, `status` (`PENDING`, `SATISFIED`, `REJECTED`, `EXPIRED`, `NOT_APPLICABLE`), `evaluated_at`, `evaluated_by NULL`.
- `UNIQUE (event_id, requirement_id, evaluated_at)` preserva avaliações; uma view/consulta atual seleciona a mais recente.
- A matriz de condições por categoria, local e porte é um conjunto de dados versionados, não condicionais espalhadas pelos painéis. Seu conteúdo inicial depende de validação operacional/jurídica.

## 6. Eventos, categorias e locais

### 6.1 `event_categories`

`code text UNIQUE`, `name`, `parent_id NULL`, `module_code NULL`, `active boolean`. O `module_code` seleciona extensão; não cria banco ou fluxo de pagamento separado.

### 6.2 `venues`

`organizer_id`, `name`, `address_snapshot jsonb`, `city`, `state`, `country_code`, `capacity_total NULL`, `timezone`, `active boolean`, `created_by`, `updated_at`, `version`.

Na versão inicial, cada venue pertence explicitamente a um organizador. Um diretório global reutilizável somente será introduzido com modelo próprio de propriedade e permissões.

### 6.3 Eventos, locais e documentos

`events` possui:

- Tenant e classificação: `organizer_id`, `category_id`, `venue_id`, `currency_code`.
- Conteúdo: `title`, `slug text UNIQUE`, `description`, `age_rating NULL`.
- Agenda: `starts_at`, `ends_at NULL`, `sales_starts_at`, `sales_ends_at NULL`, `timezone`.
- Fluxo interno: `status`, `revision`, `approved_revision NULL`, `created_by`, `last_modified_by`, `submitted_by NULL`, `approved_by NULL`, `approved_at NULL`, `published_by NULL`, `published_at NULL`, `rejection_reason NULL`.
- Controle: `created_at`, `updated_at`, `version` para controle de concorrência.

`status`: `DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `PUBLISHED`, `SUSPENDED`, `CANCELLED`, `FINISHED`.

Regras:

1. `ends_at`, quando existir, deve ser posterior a `starts_at`; `sales_ends_at`, quando existir, deve ser posterior a `sales_starts_at`.
2. Venda exige `status = 'PUBLISHED'`, janela de vendas válida, organizador aprovado, contrato ativo e lote disponível.
3. `approved_by`, `approved_at` e `approved_revision` identificam exatamente a versão revisada. Uma edição sensível incrementa `revision` e zera `approved_by`, `approved_at` e `approved_revision`; a publicação exige `approved_revision = revision`.
4. Organizador não possui transição para `APPROVED` ou `PUBLISHED`.
5. `slug` é identificador de URL, não credencial de acesso a recursos internos.
6. `revision` começa em 1 e incrementa a cada edição sensível; `version` é o controle otimista de concorrência e muda a cada atualização.

Perfis de extensão preparados: `event_sport_profiles`, `event_show_profiles`, `event_congress_profiles` e `event_experience_profiles`, todos com `event_id UNIQUE`, `organizer_id` e campos validados pelo módulo da categoria. A exigência do perfil e seus campos será definida por categoria em especificação própria; compra e pagamento permanecem comuns.

## 7. Catálogo, estoque, pedidos, pagamentos e ingressos

### 7.1 Setores, tipos e lotes

**`sectors`**: `event_id`, `organizer_id`, `name`, `description NULL`, `sort_order`, `status` (`ACTIVE`, `INACTIVE`), `version`; `UNIQUE (event_id, name)`.

**`sector_inventories`**: `sector_id` como PK/FK, `event_id`, `organizer_id`, `capacity`, `reserved_quantity DEFAULT 0`, `sold_quantity DEFAULT 0`, `version`.

**`ticket_types`**: `event_id`, `organizer_id`, `sector_id`, `name`, `description NULL`, `base_price_amount`, `status` (`DRAFT`, `ACTIVE`, `INACTIVE`), `min_quantity_per_order DEFAULT 1`, `max_quantity_per_order NULL`, `transferable boolean`, `version`.

**`ticket_batches`**: `ticket_type_id`, `event_id`, `organizer_id`, `sector_id`, `name`, `price_amount`, `currency_code`, `sales_starts_at`, `sales_ends_at NULL`, `status` (`DRAFT`, `ACTIVE`, `PAUSED`, `CLOSED`), `version`; `UNIQUE (ticket_type_id, name)`.

**`ticket_inventories`**: `ticket_batch_id` como PK/FK, `event_id`, `organizer_id`, `sector_id`, `total_quantity`, `reserved_quantity DEFAULT 0`, `sold_quantity DEFAULT 0`, `version`.

Checks em ambos os inventários:

```text
capacity/total_quantity >= 0
reserved_quantity >= 0
sold_quantity >= 0
reserved_quantity + sold_quantity <= capacity/total_quantity
```

Adicionalmente:

- Preço do lote é o preço usado no checkout; `base_price_amount` é referência de configuração, não altera pedido.
- A capacidade do setor é aplicada pelos contadores de `sector_inventories` em toda reserva/baixa, mesmo quando a soma dos lotes excede a capacidade. Lotes sequenciais são permitidos; ativar um lote nunca aumenta a capacidade do setor.
- Todo evento deve ter ao menos um setor; lote referencia o mesmo evento, setor e organizador do seu tipo.
- `SOLD_OUT` é disponibilidade derivada, não um status que possa divergir dos contadores.

### 7.2 Carrinhos e reservas

**`carts`**: `organizer_id`, `event_id`, `buyer_user_id NULL`, `status`, `currency_code`, `expires_at`, `version`.

- `status`: `ACTIVE`, `CONVERTED`, `EXPIRED`, `ABANDONED`.
- O modelo admite visitante no físico, mas a API exige comprador autenticado por padrão até que checkout sem conta seja aprovado. Nenhum acesso posterior é concedido apenas por número do pedido + e-mail.

**`cart_items`**: `cart_id`, `organizer_id`, `ticket_batch_id`, `quantity > 0`; `UNIQUE (cart_id, ticket_batch_id)`.

**`inventory_reservations`**: `cart_id`, `cart_item_id`, `ticket_batch_id`, `sector_id`, `event_id`, `organizer_id`, `quantity > 0`, `status`, `expires_at`, `converted_at NULL`, `released_at NULL`, `version`.

- `status`: `PENDING`, `CONVERTED`, `RELEASED`, `EXPIRED`.
- Índice único parcial por `cart_item_id` onde `status = 'PENDING'`; índice parcial por `(status, expires_at)` para expiração.
- O prazo é configurado por ambiente/regra aprovada e persistido; não fica somente em TTL do Redis.

### 7.3 Cupons

**`coupons`**: `scope` (`PLATFORM`, `ORGANIZER`, `EVENT`), `organizer_id NULL`, `event_id NULL`, `code`, `discount_type` (`PERCENTAGE`, `FIXED`), `discount_value > 0`, `currency_code NULL`, `status` (`DRAFT`, `ACTIVE`, `PAUSED`, `EXPIRED`), `starts_at`, `ends_at NULL`, `max_redemptions NULL`, `per_user_limit NULL`, `min_order_amount NULL`, `version`.

- Escopo `PLATFORM`: organizador e evento nulos; `ORGANIZER`: somente organizador; `EVENT`: ambos preenchidos e pertencentes entre si.
- Percentual usa basis points e não pode exceder `10.000`; valor fixo usa `currency_code` e menor unidade monetária.
- A unicidade usa índices parciais: `UNIQUE (code) WHERE scope = 'PLATFORM'`; `UNIQUE (organizer_id, code) WHERE scope = 'ORGANIZER'`; e `UNIQUE (event_id, code) WHERE scope = 'EVENT'`. Assim, NULL não permite códigos duplicados.

**`coupon_redemptions`**: `coupon_id`, `order_id UNIQUE`, `organizer_id`, `buyer_user_id NULL`, `discount_amount`, `created_at`. Consumo e limite são verificados na mesma transação do pedido.

### 7.4 Pedidos

**`orders`**: `order_number text UNIQUE`, `cart_id UNIQUE`, `organizer_id`, `event_id`, `buyer_user_id NULL`, `contract_id`, `contract_terms_snapshot jsonb`, `coupon_id NULL`, `commercial_model NULL`, `status`, `currency_code`, `items_gross_amount`, `discount_amount`, `buyer_fee_amount`, `total_amount`, `paid_at NULL`, `cancelled_at NULL`, `version`.

- `status`: `PENDING_PAYMENT`, `PAID`, `CANCELLED`, `EXPIRED`, `PARTIALLY_REFUNDED`, `REFUNDED`.
- Check: valores >= 0 e `total_amount = items_gross_amount - discount_amount + buyer_fee_amount`.
- `commercial_model`, `contract_id` e `contract_terms_snapshot` são obrigatórios antes da venda real: o ID referencia a versão do contrato, e o JSON preserva as condições aplicadas. O modelo deve ser compatível com o contrato vigente.
- Receita da ticketera, repasse e taxas do PSP não são deduzidos apenas do GMV; são determinados por contrato e evidenciados no ledger/conciliação.

**`order_items`**: `order_id`, `organizer_id`, `event_id`, `ticket_batch_id`, `ticket_type_id`, `sector_id`, `ticket_type_name_snapshot`, `batch_name_snapshot`, `quantity > 0`, `unit_price_amount`, `discount_amount`, `buyer_fee_amount`, `total_amount`.

- Snapshot é imutável após pagamento; `total_amount = quantity * unit_price_amount - discount_amount + buyer_fee_amount`.
- Preço, nome e condições não mudam quando o catálogo muda.
- Pedido real em v1 tem pagamento integral; pagamentos parciais somente com nova especificação.

### 7.5 Pagamentos, transações, webhooks e reembolsos

**`payment_intents`**: `order_id`, `organizer_id`, `attempt_number`, `psp_provider`, `psp_intent_id NULL`, `method` (`PIX`, `CARD`), `amount`, `currency_code`, `status`, `expires_at NULL`, `paid_at NULL`, `version`.

- `status`: `CREATED`, `PENDING`, `AUTHORIZED`, `CAPTURED`, `PAID`, `EXPIRED`, `FAILED`, `REFUND_PENDING`, `REFUNDED`, `DISPUTED`.
- `UNIQUE (order_id, attempt_number)` e `UNIQUE (psp_provider, psp_intent_id)` quando não nulo, por índice parcial.
- Índice único parcial por `order_id` com predicado `WHERE status NOT IN ('FAILED', 'EXPIRED')` impede tentativas ativas ou bem-sucedidas simultâneas para o mesmo pedido. Nova tentativa só pode ser criada após a anterior chegar a `FAILED` ou `EXPIRED`; as transições também serializam pela ordem global de locks.
- `amount = orders.total_amount` para o pagamento integral de v1.

**`transactions`**: `payment_intent_id`, `order_id`, `organizer_id`, `psp_provider`, `type` (`AUTHORIZE`, `CAPTURE`, `VOID`, `PAY`, `REFUND`, `CHARGEBACK`, `DISPUTE`), `psp_transaction_id NULL`, `amount`, `currency_code`, `status`, `webhook_event_id NULL`, `processed_at`, `created_at`.

- Índice único parcial `(psp_provider, psp_transaction_id, type)` com predicado `WHERE psp_transaction_id IS NOT NULL`.
- ID, tipo, valor e moeda são imutáveis; somente estado/processamento permitido pode mudar. Nenhuma exclusão física.

**`webhook_events`**: `psp_provider`, `external_event_id`, `event_type`, `payload_storage_key UNIQUE`, `payload_sha256`, `signature_verified boolean`, `processing_status`, `attempt_count`, `received_at`, `processed_at NULL`, `last_error NULL`.

- `processing_status`: `RECEIVED`, `PROCESSING`, `PROCESSED`, `FAILED`, `IGNORED`.
- `UNIQUE (psp_provider, external_event_id)` e `UNIQUE (psp_provider, payload_sha256)`. Se o PSP não fornecer ID, a integração precisa de estratégia aprovada baseada em hash canônico, sem perder deduplicação.
- Payload bruto fica em storage restrito e imutável; somente colunas de processamento podem ser atualizadas.
- Assinatura e replay são verificados antes de qualquer mudança de pagamento. Requisições não autenticadas vão apenas para log de segurança controlado.

**`refunds`**: `order_id`, `payment_intent_id`, `organizer_id`, `psp_provider`, `amount`, `currency_code`, `reason`, `status`, `requested_by`, `approved_by NULL`, `psp_refund_id NULL`, `requested_at`, `approved_at NULL`, `completed_at NULL`, `version`.

- `status`: `REQUESTED`, `APPROVED`, `REJECTED`, `PENDING`, `COMPLETED`, `FAILED`, `CANCELLED`.
- Solicitante e aprovador devem ser diferentes; execução no PSP é idempotente. Índice único parcial `(psp_provider, psp_refund_id)` quando `psp_refund_id IS NOT NULL`.
- Itens/ingressos afetados são ligados por `refund_items(refund_id, order_item_id, ticket_id NULL, amount)`; não se presume reembolso total. A transação bloqueia na ordem global, exige que a soma de `refund_items` seja igual a `refunds.amount` e impede que a soma de reembolsos `COMPLETED` exceda o total pago.

### 7.6 Ingressos, credenciais e transferências

**`tickets`**: `order_id`, `order_item_id`, `event_id`, `organizer_id`, `ticket_batch_id`, `ticket_type_id`, `sector_id`, `public_id text UNIQUE`, `current_holder_user_id NULL`, `status`, `issued_at`, `checked_in_at NULL`, `cancelled_at NULL`, `version`.

- `status`: `ISSUED`, `TRANSFER_PENDING`, `CHECKED_IN`, `CANCELLED`, `REFUNDED`.
- `public_id` é aleatório e não autoriza consulta isoladamente.
- Titular atual e histórico de transferências são distintos; transferência não apaga o histórico.

**`ticket_credentials`**: `ticket_id`, `organizer_id`, `token_hash text UNIQUE`, `token_encrypted bytea NOT NULL`, `key_id`, `status` (`ACTIVE`, `REVOKED`, `EXPIRED`), `expires_at NULL`, `created_at`, `revoked_at NULL`.

- Token gerado com CSPRNG e alta entropia; somente hash é usado para busca. Cifra e chave para reentrega ficam protegidas por gerenciador de segredos/KMS.
- Índice único parcial garante no máximo uma credencial `ACTIVE` por ingresso.
- Rotação revoga a credencial anterior e cria a nova na mesma transação. Token/QR nunca vai para log.
- O formato exato de assinatura, expiração e rotação será normativo em `TICKETING_FLOW.md` e `SECURITY_LGPD.md`.

**`ticket_transfers`**: `ticket_id`, `organizer_id`, `from_user_id`, `to_user_id NULL`, `destination_contact_encrypted NULL`, `status`, `expires_at`, `accepted_at NULL`, `created_by`, `version`.

- `status`: `PENDING`, `ACCEPTED`, `REJECTED`, `CANCELLED`, `EXPIRED`.
- Aceite altera titular, revoga credencial antiga e emite nova atomicamente. Regras de bloqueio durante pendência serão definidas no fluxo de transferência; por segurança, credencial `REVOKED` nunca valida.

### 7.7 Check-in

**`checkin_devices`**: `organizer_id`, `name`, `public_key`, `key_id`, `status` (`PENDING`, `ACTIVE`, `REVOKED`), `last_seen_at NULL`, `version`. Chave privada nunca é armazenada no banco.

**`checkin_device_events`**: vínculo muitos-para-muitos de dispositivo a evento, com `valid_from`, `valid_until NULL`, `revoked_at NULL`; impede dispositivo global irrestrito. Índice único parcial por `(device_id, event_id)` quando `revoked_at IS NULL`.

**`checkin_gates`**: `event_id`, `organizer_id`, `name`, `status` (`ACTIVE`, `INACTIVE`), `version`; `UNIQUE (event_id, name)`.

**`checkin_offline_batches`**: `session_id`, `device_id`, `event_id`, `organizer_id`, `status` (`OPEN`, `SYNCED`, `RECONCILED`, `FAILED`), `credential_list_hash`, `created_at`, `synced_at NULL`, `reconciled_at NULL`.

**`checkin_sessions`**: `event_id`, `organizer_id`, `device_id`, `gate_id`, `opened_by`, `status` (`OPEN`, `CLOSED`, `OFFLINE`), `opened_at`, `closed_at NULL`, `offline_batch_id NULL`, `version`.

**`checkin_logs`**: `session_id`, `device_id`, `organizer_id`, `event_id`, `ticket_id NULL`, `credential_id NULL`, `idempotency_key`, `received_at`, `payload_sha256`, `result_code`; append-only e sem token bruto.

**`ticket_validations`**: `ticket_id`, `credential_id`, `session_id`, `device_id`, `event_id`, `organizer_id`, `result`, `reason_code`, `validated_at`, `checkin_log_id UNIQUE`; tabela append-only.

- `result`: `VALID`, `DUPLICATE`, `INVALID`, `REVOKED`, `EXPIRED`, `OFFLINE_PENDING`, `OFFLINE_ACCEPTED`, `OFFLINE_DUPLICATE`.
- `VALID` é exclusivo da validação online. Resultados offline preservam a contingência e não comprovam unicidade global.
- `validation_reconciliations` registra `validation_id`, `status` (`PENDING`, `CONFIRMED`, `DUPLICATE`, `INVALID`), `duplicate_of_validation_id NULL`, `resolved_by`, `resolved_at` e `reason`; a validação original não é reescrita.
- `checkin_logs` e `ticket_validations` negam `UPDATE`/`DELETE` à role de runtime; reconciliação gera novos registros.
- Índice obrigatório:

```sql
CREATE UNIQUE INDEX uq_ticket_successful_validation
  ON ticket_validations (ticket_id)
  WHERE result IN ('VALID', 'OFFLINE_ACCEPTED');
```

- O índice é único por ingresso quando `result IN ('VALID', 'OFFLINE_ACCEPTED')`; assim, também impede uma validação online e uma offline reconciliada para o mesmo ingresso no servidor.
- Tentativa duplicada gera log e resultado `DUPLICATE`, sem apagar a primeira validação.
- `OFFLINE_PENDING` não comprova unicidade global. Reconciliação posterior deve marcar duplicidades e gerar ocorrência; procedimento offline precisa de aprovação prévia.

### 7.8 Financeiro

**`ledger_accounts`**: `code text UNIQUE`, `name`, `type` (`ASSET`, `LIABILITY`, `REVENUE`, `EXPENSE`), `normal_balance` (`DEBIT`, `CREDIT`), `active boolean`.

**`fee_schedules`**: `organizer_id NULL`, `name`, `version`, `status` (`DRAFT`, `ACTIVE`, `INACTIVE`), `valid_from`, `valid_until NULL`.

**`fees`**: `fee_schedule_id`, `organizer_id NULL`, `event_id NULL`, `ticket_type_id NULL`, `kind` (`COMMISSION_PERCENT`, `FIXED_PER_TICKET`, `IMPLANTATION`, `SERVICE`), `basis_points NULL`, `amount NULL`, `currency_code NULL`, `active boolean`.

- Exatamente uma forma de valor é preenchida conforme `kind`; percentual usa basis points e valor fixo usa amount + moeda.
- Nenhum percentual comercial é fixado neste documento.

**`settlements`**: `organizer_id`, `contract_id`, `period_start`, `period_end`, `status`, `currency_code`, `gross_amount`, `fee_amount`, `refund_amount`, `net_amount`, `closed_at NULL`, `reconciled_at NULL`, `version`.

- `status`: `OPEN`, `CLOSED`, `RECONCILED`, `CANCELLED`.
- Fechamento e conciliação são transições privilegiadas; valores derivam de ledger e transações, não de edição manual livre.

**`payouts`**: `organizer_id`, `requested_by`, `decided_by NULL`, `amount`, `currency_code`, `status`, `reason`, `provider_payout_id NULL`, `correlation_id`, `version`, `created_at`, `updated_at`.

- `status`: `REQUESTED`, `PROCESSING`, `PAID`, `REJECTED`, `CANCELLED`.
- Criador e aprovador diferentes; apenas o organizador aprovado solicita e apenas interno aprova/paga; o saldo disponível é derivado do ledger (net acumulado menos repasses commitados REQUESTED/PROCESSING/PAID e refund adjustments), jamais de campo manual.
- Apenas `REQUESTED` pode ser cancelado. `REQUESTED` → `PROCESSING` → `PAID` é o ciclo feliz; `REQUESTED` → `REJECTED` para recusa; `REQUESTED` → `CANCELLED` para cancelamento do dono.
- `UNIQUE (organizer_id, correlation_id)`; índice por `(organizer_id, status)` e por `requested_by`.

**`ledger_entries`**: `entry_group_id`, `organizer_id NULL`, `order_id NULL`, `payment_intent_id NULL`, `settlement_id NULL`, `payout_id NULL`, `account_code`, `direction` (`DEBIT`, `CREDIT`), `amount > 0`, `currency_code`, `description`, `occurred_at`, `reversal_of_entry_id NULL`, `created_by`, `created_at`.

- Somente inserção por trigger e permissões de banco; `UPDATE` e `DELETE` são negados à role de runtime.
- Cada `entry_group_id` deve ter ao menos dois lançamentos e soma(débitos) = soma(créditos), na mesma moeda. Regra entre linhas usa constraint trigger deferrable ou transação equivalente com teste.
- Correção cria novo `entry_group_id` e referencia `reversal_of_entry_id`; nunca edita o lançamento original.
- É razão auxiliar da plataforma, não substitui contabilidade formal nem valida, sozinha, enquadramento fiscal.

### 7.9 Atendimento, marketing, privacidade e integração

Catálogo lógico complementar:

| Tabela | Colunas/chaves mínimas e finalidade |
|---|---|
| `support_tickets` | `requester_user_id`, `organizer_id NULL`, `order_id NULL`, `event_id NULL`, `assigned_to NULL`, `subject`, `status` (`OPEN`, `IN_PROGRESS`, `WAITING_CUSTOMER`, `RESOLVED`, `CLOSED`), `priority`, `version`. |
| `support_messages` | `support_ticket_id`, `author_user_id NULL`, `body_encrypted` ou storage privado, `created_at`; visibilidade interna/pública explicitamente classificada. |
| `incidents` | `organizer_id NULL`, `event_id NULL`, `type`, `severity`, `status`, `detected_at`, `resolved_at NULL`, `description`; ligação com pagamentos/check-in quando aplicável. |
| `campaigns` | `organizer_id NULL`, `name`, `status`, `starts_at`, `ends_at`; detalhes de afiliados ficam para a Fase 5. |
| `affiliates` | `organizer_id NULL`, `user_id NULL`, `code UNIQUE`, `status`, `commission_terms_snapshot`; nenhuma comissão real antes de especificação própria. |
| `consent_records` | `user_id`, `purpose`, `notice_version`, `status` (`GRANTED`, `DENIED`, `WITHDRAWN`), `recorded_at`, `expires_at NULL`, `evidence_hash`; cada concessão ou revogação insere um novo registro, sem sobrescrever o histórico. |
| `privacy_requests` | `user_id`, `type` (`ACCESS`, `CORRECTION`, `DELETION`, `ANONYMIZATION`, `PORTABILITY`), `status`, `requested_at`, `completed_at NULL`, `assigned_to NULL`; exclusão respeita retenções legais. |
| `idempotency_keys` | `principal_id`, `organizer_id NULL`, `endpoint`, `key`, `request_hash`, `response_status`, `response_snapshot`, `status`, `expires_at`; índice único `(principal_id, endpoint, key)` quando `organizer_id IS NULL` e `(principal_id, organizer_id, endpoint, key)` quando preenchido. |
| `outbox_messages` | `aggregate_type`, `aggregate_id`, `event_type`, `event_version`, `payload`, `occurred_at`, `published_at NULL`, `attempt_count`, `last_error NULL`; gravada na transação de origem. |
| `inbox_messages` | `consumer_name`, `message_id`, `received_at`, `processed_at NULL`; PK `(consumer_name, message_id)` para deduplicar. |
| `audit_logs` | `actor_user_id NULL`, `actor_role`, `organizer_id NULL`, `event_id NULL`, `entity_type`, `entity_id`, `action`, `before_json NULL`, `after_json NULL`, `reason NULL`, `correlation_id`, `request_id`, `occurred_at`; append-only e com redactação de dados sensíveis. |

## 8. Máquinas de estado

Transições não listadas são proibidas. Toda transição privilegiada registra ator, motivo, versão e correlation ID.

### 8.1 Organizadores e eventos

```text
Organizador:
DRAFT -> PENDING_VALIDATION
PENDING_VALIDATION -> APPROVED | REJECTED | DRAFT
APPROVED -> SUSPENDED | REJECTED (em revisão)
SUSPENDED -> APPROVED | REJECTED
REJECTED -> DRAFT (nova submissão)

Evento:
DRAFT -> PENDING_APPROVAL
PENDING_APPROVAL -> APPROVED | DRAFT
APPROVED -> PUBLISHED | PENDING_APPROVAL | CANCELLED
PUBLISHED -> SUSPENDED | CANCELLED | FINISHED
SUSPENDED -> PUBLISHED | PENDING_APPROVAL | CANCELLED
```

- `APPROVED` e `PUBLISHED` não são alcançáveis por organizador.
- A publicação exige `approved_revision = revision`, contrato ativo e documentos obrigatórios satisfeitos.
- Edição sensível incrementa `revision`, zera `approved_by`, `approved_at` e `approved_revision`, invalidando a aprovação. Evento publicado deve ser suspenso antes de retornar a `PENDING_APPROVAL`.
- `SUSPENDED -> PUBLISHED` é permitido somente para suspensão operacional revertida, sem edição sensível e com autorização auditada.
- Rejeição e nova submissão preservam o histórico de versões e decisões.

### 8.2 Pedido e pagamento

```text
Pagamento:
CREATED -> PENDING | FAILED
PENDING -> AUTHORIZED | CAPTURED | PAID | EXPIRED | FAILED
AUTHORIZED -> CAPTURED | EXPIRED | FAILED
CAPTURED -> PAID
PAID -> REFUND_PENDING | DISPUTED
REFUND_PENDING -> REFUNDED | PAID
DISPUTED -> PAID | REFUNDED
```

- Pix pode seguir `PENDING -> PAID`; cartão pode passar por autorização e captura. O adaptador mapeia estados do PSP sem pular evidência necessária.
- `REFUND_PENDING -> PAID` ocorre somente quando falha um reembolso total, com evidência registrada; `DISPUTED -> PAID` exige evidência da resolução.
- No intent, `REFUND_PENDING`/`REFUNDED` representam reembolso total. Reembolso parcial não altera o status do intent, que permanece `PAID`; somente `refunds`, `transactions`, ingressos afetados, ledger e o pedido mudam. Quando a soma atinge o total, o intent segue para `REFUND_PENDING`/`REFUNDED`.
- `EXPIRED`, `FAILED` e `REFUNDED` são terminais para aquela tentativa. Nova cobrança usa novo `attempt_number`.
- Nenhum estado é definido por callback do navegador.
- Falha depois de captura não pode ser simplesmente marcada como `FAILED`; abre incidentes de reconciliação e tratamento financeiro.

```text
Pedido:
PENDING_PAYMENT -> PAID
PENDING_PAYMENT -> EXPIRED | CANCELLED (somente sem pagamento bem-sucedido)
PAID -> PARTIALLY_REFUNDED -> REFUNDED
PAID -> REFUNDED
```

- `PAID` exige intent `PAID`, reserva convertida, estoque baixado e emissão consistente na mesma transação.
- Disputa fica registrada no pagamento/transação e gera tratativa financeira; não apaga nem reescreve o pedido.
- Reembolso parcial e total são calculados a partir de `refunds` com status `COMPLETED`; novos reembolsos parciais mantêm o pedido em `PARTIALLY_REFUNDED` até atingir o total, e uma nova tentativa não altera o total duas vezes.

### 8.3 Ingresso, reembolso e repasse

```text
Ingresso:
ISSUED -> TRANSFER_PENDING | CHECKED_IN
TRANSFER_PENDING -> ISSUED (aceite com novo titular, cancelamento, rejeição ou expiração)
TRANSFER_PENDING -> CHECKED_IN somente se regra aprovada permitir; por padrão, é bloqueado
ISSUED/TRANSFER_PENDING/CHECKED_IN -> CANCELLED | REFUNDED conforme política aprovada

Transferência:
PENDING -> ACCEPTED | REJECTED | CANCELLED | EXPIRED

Reembolso:
REQUESTED -> APPROVED | REJECTED | CANCELLED (cancelamento somente antes da execução, se a política permitir)
APPROVED -> PENDING
PENDING -> COMPLETED | FAILED
FAILED -> PENDING (somente após consulta ao PSP e nova tentativa controlada)

Repasse:
PENDING -> APPROVED | CANCELLED
APPROVED -> PAID | FAILED | CANCELLED
```

- Aceite de transferência altera titular e rotaciona a credencial na mesma transação.
- Cancelamento/reembolso de ingresso já validado exige regra operacional e jurídica explícita; o histórico de check-in nunca é apagado.
- `FAILED` em repasse não tem nova tentativa automática: primeiro reconcilia com o PSP para excluir resultado desconhecido; nova tentativa é idempotente e vinculada ao histórico.

## 9. Reserva e conversão de estoque

### 9.1 Algoritmo obrigatório de reserva

A ordem global de locks para compra e pagamento é: `carts`/`orders` → `sector_inventories` (por `id`) → `ticket_inventories` (por `id`) → `inventory_reservations` (por `id`) → `payment_intents` (por `id`) → `tickets` (por `id`) → `ticket_credentials` (por `id`). Todas as operações, inclusive expiração, webhook e reembolso, devem segui-la ao bloquear essas entidades. Nenhuma chamada externa ao PSP ocorre com esses locks abertos.

1. A API valida autenticação/autorização, evento publicado, janela, setor, tipo, lote, limites e idempotência.
2. Sem lock, lê o carrinho e as reservas para descobrir setor e lotes. Na transação, bloqueia na ordem global somente as entidades necessárias: carrinho, setores ordenados por `id`, lotes ordenados por `id` e reservas existentes ordenadas por `id`; relê todos os dados após os locks.
3. Libera reservas vencidas e atualiza os contadores antes de calcular a disponibilidade.
4. Recarrega `sector_inventories` e `ticket_inventories` com `FOR UPDATE`; verifica `reserved + quantity + sold <= capacidade/total` e os limites por pedido, sem presumir que a soma de lotes sequenciais representa estoque simultâneo.
5. Insere `inventory_reservations(PENDING)` e incrementa `reserved_quantity` no lote e no setor na mesma transação.
6. Persiste a expiração no banco. O cache é invalidado após o commit; a fila apenas agenda trabalho.

`reserved_quantity` inclui reservas `PENDING` ainda não liberadas, inclusive vencidas aguardando job. Portanto, a disponibilidade pode ficar temporariamente conservadora, mas nunca positiva indevidamente. Job e operações de leitura/checkout executam liberação de vencidas; divergência prolongada dispara alarme.

### 9.2 Expiração

- O job seleciona candidatas `PENDING` com `expires_at <= now()` e, para cada uma, bloqueia carrinho/pedido, setores, lote e reserva na ordem global; muda para `EXPIRED` somente se ainda estiver `PENDING` após o lock.
- Decrementa os contadores pela quantidade efetivamente liberada e atualiza o carrinho quando aplicável.
- Dois workers podem competir: lock + comparação de estado impede dupla liberação.
- TTL no Redis pode antecipar aviso, mas não é necessário para correção nem substitui o job PostgreSQL.

### 9.3 Confirmação e conversão

1. Webhook autenticado é deduplicado. Após ler intent e reserva sem lock para descobrir pedido, setor e lotes, a transação bloqueia na ordem global: pedido, setores, lotes, reserva, payment intent, ingressos e credenciais; todos os dados são relidos depois dos locks.
2. Se a reserva já expirou/foi liberada, não há emissão nem venda acima da capacidade. Pagamento confirmado sem reserva vira exceção financeira/operacional para tratamento conforme política; não se “cria” estoque.
3. Se válida, a transação altera pagamento/pedido, marca reserva `CONVERTED`, decrementa `reserved_quantity`, incrementa `sold_quantity` no lote e setor e cria os ingressos/credenciais.
4. Lançamentos financeiros iniciais e outbox são gravados na mesma transação. E-mail/WhatsApp ocorre depois do commit.
5. Repetição do mesmo webhook encontra `webhook_events`/`transactions` já processados e não repete nenhum efeito.

A transação única é o padrão do monólito. Uma saga futura somente será aceita com estados recuperáveis, reconciliação e prova de que não duplica ingresso ou venda.

## 10. Regras transacionais de pagamento e check-in

### 10.1 Webhook

- Verificar assinatura, timestamp/replay e provedor antes de persistir como webhook válido.
- Inserir `webhook_events` com unicidade; payload bruto e hash preservam evidência.
- Aplicar os locks na ordem global da seção 9, começando pelo pedido; reler intent e reserva após os locks, validar transição e valor/moeda e registrar `transactions` com ID externo único.
- Processamento pode ser reexecutado após falha técnica, mas efeito de negócio ocorre uma vez.
- Divergência de valor, moeda, pedido ou organizador gera incidente e alarme, nunca ajuste silencioso.

### 10.2 Validação online

1. Verificar credencial criptográfica e seu hash/status, dispositivo ativo no evento, sessão aberta e escopo do operador.
2. Transação com `SELECT ... FOR UPDATE` no ingresso; rejeitar credencial revogada, evento/status inválido, validação online anterior ou aceitação offline já reconciliada.
3. No primeiro sucesso, insere-se `ticket_validations(VALID)`, atualiza ingresso para `CHECKED_IN` e grava log/outbox.
4. Segunda tentativa retorna `DUPLICATE` e preserva evidência; índice único é a última barreira mesmo se a aplicação falhar.
5. Offline segue lote e reconciliação próprios; não é permitido apresentar contingência como garantia global de unicidade.

### 10.3 Reconciliação offline

1. O dispositivo envia um lote identificado, com hash da lista de credenciais, logs e chave de idempotência; o servidor autentica o dispositivo e preserva os registros brutos.
2. Para cada tentativa, a reconciliação bloqueia o ingresso antes de inserir o resultado, na ordem global. Se não houver sucesso anterior, insere `OFFLINE_ACCEPTED`, atualiza o ingresso para `CHECKED_IN` e reconcilia o lote.
3. Se já houver `VALID` ou `OFFLINE_ACCEPTED`, insere `OFFLINE_DUPLICATE`, abre incidente e preserva ambas as evidências. O índice único da seção 7.7 é a barreira final no servidor.
4. A precedência entre registros offline divergentes (timestamp confiável, sequência do lote e procedimento de exceção) deve ser aprovada na política de contingência. Sincronizar primeiro não pode ser o único critério silencioso.
5. Enquanto dispositivos estão desconectados, não existe garantia global de unicidade. A contingência é excepcional, monitorada e reconciliada; nunca é apresentada como equivalente ao check-in online.

## 11. Razão financeira e reconciliação

- Cada venda, taxa, reembolso, chargeback, ajuste e repasse gera um grupo balanceado de lançamentos.
- GMV é o valor bruto transacionado; receita da ticketera é reconhecida conforme contrato; valores de organizador e obrigações com PSP/impostos são contas distintas.
- Conciliação compara PSP, `payment_intents`, `transactions`, `orders`, `refunds`, `settlements` e ledger. Divergência abre incidente e bloqueia o repasse afetado.
- Estorno usa lançamentos compensatórios ligados ao original. Não existe atualização para “corrigir” valor antigo.
- Relatórios do organizador mostram somente valores autorizados do próprio contrato; não expõem contas internas, payloads ou dados de outros tenants.

## 12. Índices e consultas mínimas

Além de PKs, FKs e únicos já citados:

| Consulta | Índice mínimo |
|---|---|
| Portal por evento | `UNIQUE (slug)`; índice parcial em `events(status, starts_at)` para publicados. |
| Tenant/eventos | `events(organizer_id, status, starts_at)` e índices equivalentes nas tabelas de tenant. |
| Reservas por lote | `inventory_reservations(ticket_batch_id, status)` e parcial `(status, expires_at)` para pendentes. |
| Pedidos do comprador | `orders(buyer_user_id, created_at DESC)` com predicado de tenant quando aplicável. |
| Pedidos do organizador | `orders(organizer_id, event_id, created_at DESC)`. |
| Ingressos do titular | `tickets(current_holder_user_id, status)` e `tickets(event_id, organizer_id, status)`. |
| Credencial | `UNIQUE(token_hash)` e único parcial de credencial ativa por `ticket_id`. |
| Webhook | `UNIQUE(psp_provider, external_event_id)` e fila por `(processing_status, received_at)`. |
| Ledger | `ledger_entries(entry_group_id)`, `(organizer_id, occurred_at)` e `(order_id, occurred_at)`. |
| Auditoria | `(entity_type, entity_id, occurred_at)`, `(actor_user_id, occurred_at)` e `(correlation_id)`. |

Índices são validados com planos de execução e volume realista; ausência de índice não pode ser “resolvida” removendo filtro de tenant.

## 13. Retenção, privacidade e exclusão

- Documentos, payloads, sessões, logs e dados de contato têm prazos de retenção a definir em `SECURITY_LGPD.md`, com base jurídica e finalidade.
- Solicitação de exclusão não apaga lançamentos financeiros ou evidências que devam ser retidas; dados pessoais elegíveis são anonimizados por procedimento auditado.
- Backup não é meio de contornar a retenção; restaurar backup exige reaplicar políticas de exclusão/anonimização aplicáveis.
- Acesso a documento, payload bruto, token decifrado e dado fiscal é separado dos relatórios operacionais e registrado.
- Nenhum QR Code, URL pública de evento ou número do pedido pode funcionar como autorização para dados pessoais.

## 14. Migrações e testes obrigatórios

1. Toda migração é revisada, versionada e compatível com rollback/forward-fix definido; dados financeiros nunca são apagados para “limpar” teste de produção.
2. Sementes de papéis/permissões e categorias são idempotentes e revisadas junto com RBAC.
3. Testes de concorrência executam duas ou mais reservas simultâneas no mesmo lote/setor e provam que a capacidade nunca é excedida.
4. Testes disparam o mesmo webhook sequencialmente e em paralelo; resultado deve conter um único efeito financeiro e uma única emissão.
5. Testes comprovam isolamento A/B em leitura, mutação, relatório, exportação e download de documento.
6. Testes de reembolso parcial/total verificam pedido, pagamento, ingressos e débitos/créditos após novas tentativas.
7. Testes de check-in online simultâneo admitem apenas um `VALID`; a tentativa duplicada fica registrada.
8. Testes de reconciliação offline concorrente admitem no máximo um `OFFLINE_ACCEPTED` no servidor; duplicidades online/offline geram `OFFLINE_DUPLICATE` e incidente, sem apagar evidências.
9. Testes de criação concorrente de payment intents para o mesmo pedido admitem no máximo uma tentativa ativa ou bem-sucedida pelo índice parcial.
10. Testes de reembolsos parciais mantêm o intent `PAID` e o pedido `PARTIALLY_REFUNDED`; ao atingir o total, intent e pedido seguem os estados de reembolso total, sem duplicar valores em novas tentativas.
11. Teste de restauração comprova integridade de FKs, contadores, ledger e credenciais, não apenas a existência do arquivo de backup.

## 15. Rastreabilidade e pendências

| Requisito | Implementação lógica | Teste de aceite |
|---|---|---|
| DB-001 / ARC-005 | Tenant direto ou FK composta + RLS + autorização | Acesso cruzado negado em toda API |
| DB-002 / DB-008 | Valores inteiros, moeda e snapshots | Totais e preços não mudam retroativamente |
| DB-003 / ARC-008 | Locks, checks, reservas e contadores | Concorrência sem venda acima da capacidade |
| DB-004 / ARC-006 | Ledger/audit append-only e reversão | UPDATE/DELETE negados; grupo balanceado |
| DB-005 / ARC-007 | Webhook único, assinatura, lock e outbox | Nova tentativa sem duplicidade |
| DB-006 / ARC-008 | Lock + índice de validação única | Um único sucesso online/offline reconciliado; duplicidades geram incidente |
| DB-009 / ARC-010 | Minimização, consentimentos e anonimização | Retenção e solicitação de titular testadas |

As seguintes pendências bloqueiam a implementação correspondente até decisão competente: modelo de vendedor e fluxo de dinheiro, PSP, tabela de taxas, matriz documental, política de reembolsos, checkout de visitante, contingência offline, retenção e metas de recuperação. O esquema prepara fronteiras, mas não autoriza operar essas regras por suposição.
