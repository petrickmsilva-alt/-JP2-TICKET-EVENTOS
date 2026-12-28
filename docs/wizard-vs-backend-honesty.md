# Wizard vs. Backend — Honestidade da Criação de Evento

Documento de fronteira entre o assistente de criação de eventos (`components/event-manager.tsx`)
e o contrato real da API (`POST /api/v1/events`, contrato em `packages/contracts`).
**Nunca simulamos:** campos não suportados pelo contrato não são renderizados como se funcionassem.
Cada campo é listado com o estado honesto da sua entrega.

## Pipeline de ciclo de vida (sempre real)

```
DRAFT → (submeter) → PENDING_APPROVAL → (aprovar) → APPROVED → (publicar) → PUBLISHED
```

- O assistente cria **rascunhos** (`DRAFT`) e nunca publica sozinho.
- `submit`, `approve`, `publish`, `suspend` são ações de servidor com permissão efetiva do operador (RBAC).
- A segregação de funções é respeitada: quem cria não aprova o próprio evento.

## Por etapa do assistente

| Etapa | Conteúdo | Backend | Estado |
|---|---|---|---|
| 1 — Tipo e categoria | Organizador (somente APPROVED, listagem filtrada), categoria (código com datalist do catálogo público) | `POST /events` exige `organizerId` + `categoryCode` | **Real** — os dados são enviados ao contrato; a API recusa organizadores não aprovados |
| 2 — Informações | Nome, descrição, início, início das vendas, local (nome/cidade/estado/fuso) | `POST /events.venue` + `startsAt`/`salesStartsAt`/`timezone` | **Real** |
| 3 — Ingressos e lotes | Setor, capacidade, ingresso (nome/preço), lote (nome/preço/quantidade/ início das vendas) | `POST /events.sectors[].ticketTypes[].batches[]` | **Real** — um setor, um ingresso e um lote são criados na criação (simplificação honesta do assistente; edição/múltiplos setores está prevista) |
| 4 — Revisão | Resumo legível, criação do rascunho | — | **Real** |

## Lacunas explícitas (não suportadas — não fingidas)

| Pedido Sympla / UX esperado | Backend | Tratamento na UI |
|---|---|---|
| Imagens de capa / materiais por evento | Não existe no contrato `createEventSchema` | Note no step 3 ("imagens e materiais… não têm suporte no contrato") |
| Formulário de participantes / campos dinâmicos | Não existe | Note no step 3 |
| Modalidade da corrida / percurso | Não existe no contrato (a criação de evento é genérica, não corrida-específica) | **Fora do assistente** — o wizard não é um formulário de corrida; corridas usam o fluxo genérico até que o contrato peça defaults de modalidade |
| Regulação / regulamento de upload | Não existe no contrato | **Fora do assistente** |
| Patrocinadores | Não existe no contrato | **Fora do assistente** |
| Dados financeiros/plataforma (comissão, repasse) no cadastro | Financeiro é responsabilidade do módulo de financeiro, não do wizard | **Fora do assistente** |
| Pré-visualização do evento publicado antes do submit | A página pública real (`/eventos/[slug]`) é a única "preview" real | **Sem preview in-wizard** — o step 4 mostra revisão e o fluxo submit → approve → publish segue honesto |
| Publicação direta (wizard cria e já vai ao ar) | Não existe publicação automática; o servidor exige submit → approve → publish | **Sem publicação automática** — step 4 explica o fluxo |

## O que o assistente NÃO faz (e a API não permite)

1. Criar eventos já publicados — tudo nasce como `DRAFT`.
2. Publicar sozinho — exige aprovação de outro operador.
3. Criar múltiplos setores/lotes no mesmo cadastro — o assistente cria um setor, um ingresso e um lote por criação; a edição posterior (quando existir) não está no backlog.
4. Enviar imagens, regulamento ou documentos — não há campo no contrato.

## Como verificar no backend (evidência)

- Contrato e validação: `packages/contracts` (`createEventSchema`).
- Handler: `apps/api` — `POST /events` retorna o rascunho; erros de validação chegam como Problem Details com `issues` por campo.
- Permissões: o assistente só exibe botões para o que o operador tem — mas a autoridade é sempre o servidor. Nenhum botão do front é controle de acesso.
