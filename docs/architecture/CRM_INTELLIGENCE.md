# CRM — Inteligência comercial e retenção (Fluxo J)

> Estado: implementado neste repositório. A migração `20261227000000_crm_intelligence`
> aplica ao banco de produção **somente** após autorização explícita. Nenhuma campanha
> real foi enviada: o único provedor de e-mail disponível hoje é o `unconfigured`, que
> falha honestamente sem inventar entrega.

## Objetivo

Transformar pedidos pagos e eventos em inteligência comercial mensurável sem quebrar
duas regras inegociáveis:

1. Visitantes anônimos nunca viram perfis identificados. Todo segmento, campanha, evento
   de recuperação e exportação opera somente sobre **usuários identificados** (compradores
   com confirmação por identidade) com base consentida e observável.
2. Organizadores nunca veem dados de compradores de **outros organizadores**. O acesso
   é sempre por escopo: comprador próprio, interno ou organizador coberto pelo grant.

## Modelo

| Entidade | Propriedade | Notas |
|---|---|---|
| Segmentos (`crm_segments`) | Organizador ou interno | `kind` ∈ frequent_buyer, occasional_buyer, interest_category, favored, city_buyer, value_band, previous_event, campaign_audience, inactive. Membros derivados da pedidos pagos; nunca de visitas anônimas. |
| Campanhas (`crm_campaigns`) | Owner + organizador | kind ∈ EVENT, ORGANIZER, SEGMENT, INSTITUTION; DRAFT → SCHEDULED → SENDING → SENT/FAILED. RLS: apenas owner/interno ou organizador coberto. |
| Campanhas de entrega (`crm_campaign_deliveries`) | Campanha | Cada entrega é uma linha, com status QUEUED→SENT/FAILED e provider/message; deduplicada por campanha+usuário. |
| Templates (`crm_email_templates`) | Organizador ou interno | kind ∈ transactional, marketing. |
| Supressões (`crm_suppressions`) | Interno | Por contato (USER+EMAIL). **Sem envio sem consentimento**: supressão bloqueia entrega. Unsubscribe de newsletter cria supressão de `newsletter` (best-effort). |
| Automações (`crm_automation_rules` + `crm_automation_runs`) | Interno | 10 triggers; 5 ações; retry com backoff exponencial (2 min × 2^n, teto 1 h), máx. 5 tentativas. |
| Checkouts abandonados (`crm_checkout_abandonments`) | Interno/organizador/comprador | Sweep idempotente: ordem PENDING_PAYMENT expirada vira abandono. **Nunca cria pedido/ingresso falso.** Marcação de recuperação exige pedido PAID e mesmo comprador. |
| Interações (`crm_interactions`) | Organizador/comprador | Registrar interações/eventos da campanha (somente SENT conta; nunca fabrica histórico). |

## Regras de negócio

- **Segmentos**: filtros sobre vendas reais (RFCs + dados observados); recompute é
  idempotente e dispara o trigger `segment_updated`.
- **Campanhas**: create → schedule → send. A entrega é suppression-aware (deduplica e
  respeita `consent` da newsletter) e nunca inventa entregas: o caminho de send retorna
  contagem observável de enviados/falhos e grava a campanha `SENT`/`FAILED`.
  Supressões e listas de destinatários não são expostas a não-internos.
- **Automações**: o trigger é fire-and-forget (`enqueueTrigger`) e nunca quebra o fluxo
  de escrita (ex.: publicação de evento). Fila processada por `/crm/automations/runs/process`
  (internal); execuções falidas registram erro e próxima tentativa.
- **Recuperação**: sweep é idempotente (não duplica abandonos); `markRecovered` valida
  comprador, pedido PAID e idempotência (já recuperado não duplica); elegíveis são
  filtrados por consentimento, supressão e janela de contato.
- **Export CSV**: internamente recebe identificadores (user_id, full_name, email);
  organizador recebe export **não-identificável** (sem email/nome) — nenhum vazamento.
- **Analytics**: somente dados observados (visitas de marketing registradas, pedidos
  pagos, retenções, recuperações); nenhum dado estimado misturado.

## Provedor de e-mail

`EmailSenderPort`: `code`, `ready` e `send()`. O único provedor hoje é
`UnconfiguredEmailProvider`, que prepara o contrato sem enviar nada e falha explícito.
Nenhuma campanha real é enviada sem configuração e autorização explícitas.

## Limites

- Sem templates de campanha com personalização avançada além de subject/bodyHtml.
- Sem pixel/click-through (apenas status SENT).
- Sem segmentação por evento anônimo ou IP.
