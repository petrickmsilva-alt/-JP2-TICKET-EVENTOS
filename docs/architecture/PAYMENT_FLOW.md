# Masterplay — Fluxo de pagamento (normativo)

**Status:** Rascunho normativo — produzido para Fase 2. **Não aceito.** Nenhuma conta, credencial, webhook ou transação real foi usado nesta fase.
**Fase de implementação:** 2 — Comércio eletrônico em sandbox (Fase 3 — Emissão permanece parcial).
**Escopo:** checkout, reserva atômica, Orders/Pix, webhook autenticado, reconciliação, pedidos, pagamentos e ingressos.
**Fontes de verdade:** `docs/api/API_SPEC.yaml` (contrato OpenAPI), `packages/database/prisma/migrations/20261219000100_pix_commerce/migration.sql` (schema comercial e funções), `packages/database/prisma/migrations/20261222130000_coupons/migration.sql` (cupons), `apps/api/src/commerce/*` e `apps/api/src/coupons/*` (implementação), `apps/api/test/commerce.e2e.ts` (evidência) e `docs/operations/PAYMENT_PROVIDERS.md` (direção e portas de dinheiro real).

> **Este documento consolida o que a implementação faz e exige, não o que foi aceito.** Itens marcados **PENDENTE** não estão implementados ou não foram aceitos; nenhum deles autoriza produção.

---

## 1. Limites e premissas

1. O piloto cobre **somente evento próprio da Masterplay + Pix comum**. Venda para terceiro, split, repasse, cartão, parcelamento e checkout para visitante **não fazem parte desta fase**.
2. O provedor **nunca confirma pagamento pela resposta de criação nem pelo retorno do navegador**. Pagamento aprovado somente após verificação server-to-server de referência externa, vendedor, valor exato, BRL, método Pix, status nos dois níveis e valores pagos.
3. Dados de homologação: toda venda registrada nesta fase é **fictícia** (`is_fictitious`) e usa evento fictício. Nenhum Mercado Pago real foi chamado; nenhuma credencial, conta ou recurso remoto foi criado.
4. Real sales (`ENABLE_REAL_SALES` e `REAL_WORKFLOW_APPROVED`) permanecem bloqueados por gates **G2–G8**. A flag é controle técnico, não aceite jurídico/financeiro/operacional.
5. Reembolsos, estornos, chargebacks, split e repasse **não estão implementados** (Fase 4 para financeiro). **Cupons estão implementados** no slice comercial: migration `20261222130000_coupons`, desconto aplicado de forma atômica na reserva (nunca na confirmação de pagamento), declarável pela equipe interna (plataforma ou organizador APPROVED), com versionamento otimista e auditoria.

## 2. Ator, escopo e permissões

| Ator/papel | Permissão nominal | Escopo |
|---|---|---|
| Comprador | `orders.create`, `orders.read.own`, `checkout.read.public` | Pedidos próprios; `checkout.read.public` é público. |
| Autoridade interna (`payment_reconcile`) | `payments.reconcile` | Pedidos/pagamentos do escopo operacional (alinhado aos demais módulos). |
| Sistema/webhook | Acesso interno à reconciliação | Verificado por assinatura, nunca por sessão. |

Regras transversais:
- Sem sessão anônima para máquina de compra: comprador autenticado e com perfil `BUYER`; perfil privilegiado sem MFA verificado → `403`.
- MFA exigida para operações privilegiadas (por ação/perfil); sessões revogadas → `401`.
- Auditoria server-side append-only; o payload bruto/credencial Pix nunca persiste em claro.

## 3. Reserva atômica (`POST /orders`)

```
POST /orders (Idempotency-Key + CSRF)
  └─ idempotência local (transacional, payload hash)
       └─ rpc jp2_reserve_order (SQL SECURITY DEFINER, schema jp2_commerce)
            ├─ exige evento PUBLISHED, evento/lote/tipo ACTIVE
            ├─ bloqueia contagem: lote/setor reservados ≤ disponíveis; setor ≥ Σ lote
            ├─ bloqueia venda para terceiros (THIRD_PARTY_SALES_LOCKED)
            ├─ cobre janela de venda (sales_starts_at/sales_ends_at) por item
            ├─ cria ordem + itens + reservas atómicas de estoque (reserved_quantity)
            └─ retorna ordem, total em centavos, expiração e metadados
```

- **Idempotência:** a chave local commita **antes** da chamada do provedor; replay retorna a mesma resposta; divergência de payload → `409`.
- **Concorrência:** os números de estoque são quentes no banco; reserva concorrencial não exceder lote/setor (garantida na função `jp2_reserve_order` e exercitada em testes concorrência).
- **Fictícios vs reais:** evento `is_fictitious=true` não cria pagamento e devolve o `orderId` com `fictitious: true`; registro real cria `payment` com `is_fictitious=false`.
- Erros mapeados: `EVENT_NOT_ON_SALE` (409), `THIRD_PARTY_SALES_LOCKED` (503), `REAL_SALES_LOCKED` (503), `TICKET_BATCH_UNAVAILABLE`/`INSUFFICIENT_STOCK`/`INSUFFICIENT_SECTOR_CAPACITY` (409), `TICKET_QUANTITY_INVALID` (422), `INVALID_ORDER_AMOUNT` (409).

## 4. Criação do pagamento Pix

```
Cadastro/fetch de senha (Idempotência local)
  └─ createPixOrder (POST /v1/orders)
       └─ claim UPDATE payments SET status=CREATING WHERE status=CREATED
            ├─ sucesso → PENDING + QR persistido (encripted), sem confirmar pagamento
            ├─ falha definitiva de rede/protocolo → release da reserva, 502 PAYMENT_PROVIDER_ERROR
            └─ resultado desconhecido (timeout, resposta ambígua) → NEEDS_REVIEW + 502 PAYMENT_RECONCILIATION_REQUIRED
```

Não há confirmação de pagamento na criação. A resposta da criação é `200/201` com `confirmation: SERVER_RECONCILIATION_REQUIRED`. O QR persistido é encriptado no banco e devolvido somente ao comprador dono do pedido (`/orders/:id/pix`).

## 5. Estados

### 5.1 Pedidos (`orders.status`)

```
PENDING_PAYMENT ──(approve via reconciliação)──▶ PAID
  │                  (release via reconciliação/releaseLocked)
  ├──────────────▶ CANCELLED (releaseLocked handle definitivo)
  └──────────────▶ EXPIRED / PAYMENT_FAILED / PAYMENT_REVIEW / REFUNDED
```

`PENDING_PAYMENT` → `PAID`, `CANCELLED` (liberação), `PAYMENT_FAILED`, `PAYMENT_REVIEW`, `EXPIRED`. (Erros e condições que não se enquadram → `PAYMENT_REVIEW`.)

### 5.2 Inventário (`orders.inventory_status`)

```
RESERVED ──▶ CONFIRMED (após aprovação do pagamento)
RESERVED ──▶ RELEASED (falha definitiva de criação, expiração ou `releaseLocked`)
```

### 5.3 Pagamentos (`payments.status`)

```
CREATED ──▶ CREATING ──▶ PENDING ──▶ APPROVED (somente via reconciliação)
                      ▲
                      │
                 (falha definitiva)
                      ▼
                 FAILED ──▶ CANCELLED / EXPIRED

PENDING / CREATING / CREATED ──(resultado desconhecido)──▶ NEEDS_REVIEW
qualquer estado ──(refund/chargeback)──▶ REFUNDED / CHARGEBACK  (PENDENTE — não implementado)
```

### 5.4 Webhook (`payment_webhook_events.status`)

```
RECEIVED ──▶ PROCESSING ──▶ PROCESSED
                  │
                  └─▶ FAILED / IGNORED
```

## 6. Webhook autenticado

- Raw body exigido; assinatura HMAC-SHA256 do manifesto `id:[data.id];request-id:[x-request-id];ts:[ts];`; window de tempo/replay; ID alfanumérico em minúsculo.
- Query estrita (`data.id` + `type=order`) com conciliação de body/query.
- Dedupe por notification/request ID + hash do payload; advisory locks (notification + request); replay com conteúdo diferente → `409 WEBHOOK_REPLAY_CONFLICT`.
- Falha de processamento marca `FAILED` com `lastErrorCode`; re-try permitido por locks/idade.
- **O webhook nunca confirma pagamento por si só.** Toda a confirmação baixa passa pela reconciliação (`GET /v1/orders`).

## 7. Reconciliação server-to-server (a autoridade)

```
reconcileResource(orderId | providerOrderId)
  ├─ GET remote (GET /v1/orders/{id})
  ├─ Verificar: referência externa, vendedor, IDs, moeda BRL, valor exato,
  │   status order/transação nos DOIS níveis, valores pagos, Pix, live_mode
  ├─ approveLocked → estoque CONFIRMED (decrementado uma vez) + emissão de tickets (credential hashed/encriptada)
  ├─ releaseLocked → estoque RELEASED (decrementado uma vez) + ordem CANCELLED/EXPIRED
  ├─ releaseAfterDefiniteFailure (falha de criação) → estoque released + FAILED
  ├─ markReview/reviewLocked → NEEDS_REVIEW preservando estado anterior
  └─ idempotência: pedido já PAID/APPROVED → só observado; sem nova emissão
```

Regras do approve (`approveLocked`):
- Exige `saleMode = OWN_EVENT`, `currencyCode = BRL`, soma dos itens = total, `tickets` vazios, referência paga presente.
- Estoque: decrementa lote e setor na mesma transação; falha → `INVENTORY_CONFIRMATION_FAILED` → revisão.
- Ingressos: um credential aleatório criptografado por unidade de ingresso; QR gerado no servidor (sem PII); nenhum PII em `details/notes`.

Regras do release (`releaseLocked`):
- Idempotente por evento/lote/setor; não libera estoque duas vezes (evento/setor de incrementação deve ser a única transição).
- `EXPIRED` libera reserva a partir do `expiresAt`; nunca libera estoque já CONFIRMED.

## 8. Confirmação e expiração

1. **Retorno do navegador nunca confirma pagamento.** PIX QR/ticketUrl são exibidos ao comprador como pendente; `confirmation` na resposta é sempre `SERVER_RECONCILIATION_REQUIRED` (ou `SYNTHETIC_RESERVATION_ONLY` para evento fictício).
2. **Expiration:** a reserva expira em `reservationMinutes` (configurável; `expires_at`). Reserva expirada volta ao estoque exatamente uma vez (release via expiração ou via reconciliação de estado `EXPIRED`).
3. **Retry:** comprador pode retentar o checkout quando o estado permitir (`CREATED`/`PENDING`, pedido `PENDING_PAYMENT`); no `NEEDS_REVIEW`/`PROCESSING` → bloqueado. Retry nunca recria Pix nem confirma pagamento.
4. **Idempotência local:** a chave local commita antes da chamada ao provedor; replay é idempotente; divergência de payload → `409`.

## 9. Controle de concorrência

- Reserva: garantia atômica via `jp2_reserve_order` + locks de linha; testes de concorrência (`commerce.e2e.ts`).
- Reconciliação: locks `SELECT ... FOR UPDATE` em ordem + pagamento, e locks advisory (notification, request).
- Webhook deduplicado por notification/request ID e payload hash (advisory locks + `payment_webhook_events`).
- Falha de confirmação de estoque força revisão (`INVENTORY_CONFIRMATION_FAILED`) em vez de commitar parcialmente.
- Check-in online: lock da linha, no máximo um `SUCCESS`; `DUPLICATE` preserva o primeiro `usedAt`.

## 10. Regras de segurança e privacidade

- Pix QR encriptado no banco; `credencialHash`/`credentialEncrypted` de ingresso encriptadas; nenhum PII em log/QR/QR base64 em claro.
- Payloads brutos nunca persistidos (só o hash/metadado de dedupe).
- Webhook exigente: query estrita, janela antireplay, HMAC-SHA256, `ts` válido, replay conflictando → 409.
- Auditoria `audit_logs` append-only; trilha de pagamentos em `payment_events` (source, outcome, provider ids, detalhes).
- Sessão: CSRF doble-submit, HttpOnly + sameSite, rotação; perfil privilegiado com MFA.

## 11. Fora do escopo nesta fase (PENDENTE)

| Item | Status | Fase/gate |
|---|---|---|
| Cartão / parcelamento | Fora do piloto | G2 |
| Repasse/split/subconta | Fora do piloto | G2 |
| Reembolso/estorno/chargeback | Nao implementado | Fase 4/G4 |
| Checkout para visitante | Fora do piloto | G5 |
| Sandbox/simulador oficial do Mercado Pago | PENDENTE (credenciais + aceite do provedor) | G2/G3 |
| Modo offline do check-in | Fora do slice | G6 |
| Monitoramento/backup/RPO/RTO | PENDENTE | G7 |
| Produção/venda real | BLOQUEADO | G2/G3/G4/G5/G6/G7 |

## 12. Evidências

- `apps/api/test/commerce.e2e.ts`: concorrência de reserva, webhook replay/dedupe, release/re-claim de estoque, emissão de ingressos, check-in lock e duplicate, além do slice de cupons (concorrência, idempotência, clamp de desconto).
- `apps/api/test/mercado-pago-mock.ts`: provedor descartável.
- `apps/api/src/commerce/checkout.service.ts`, `payment.service.ts`, `webhook.service.ts`, `order.service.ts`, `ticket.service.ts`, `checkin.service.ts`: implementação.
- Migration `20261219000100_pix_commerce`: funções `jp2_reserve_order`, schema `jp2_commerce`, grants de coluna, `SECURITY DEFINER`.
- Migration `20261222130000_coupons`: tabela `coupons`, colunas de desconto em pedidos e `jp2_reserve_order` com 6 argumentos (inclui cupom).

## 13. Condições para aceite desta spec

1. Revisão humana (diretor/operação) da lógica de estados, concorrência, webhook e reconciliação.
2. Amostra real de PIX comum no sandbox oficial (com credenciais de teste autorizadas).
3. Confirmação de `live_mode`, currency, valores pagos, seller e status nos dois níveis com a resposta real.
4. Aprovação formal da operação antes de qualquer venda real ou aceite de Fase 2.
