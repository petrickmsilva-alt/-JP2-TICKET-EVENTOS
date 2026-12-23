import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { CrmService } from '../crm/crm.service';
import type { Principal } from '../identity/principal';
import type {
  NewsletterSubscribeInput,
  PublicEventListQuery,
} from '@jp2/contracts';

function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let i = 0; i < 8 && current; i++) {
    if (seen.has(current)) return false;
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    if (/unique|duplicate|23505/i.test(message)) return true;
    current = (current as { cause?: unknown } | null)?.cause;
  }
  return false;
}

function iso(value: Date | null | undefined): string | null {
  if (!value) return null;
  try { return value.toISOString(); } catch { return null; }
}

function safeInteger(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number.parseInt(value.trim(), 10);
  if (value && typeof value === 'object' && 'toString' in (value as Record<string, unknown>)) {
    const s = String(value);
    if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
  }
  return 0;
}

interface RawRow {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  age_rating: string | null;
  starts_at: Date;
  ends_at: Date | null;
  sales_starts_at: Date;
  sales_ends_at: Date | null;
  timezone: string;
  currency_code: string;
  is_fictitious: boolean;
  is_featured: boolean;
  featured_order: number | null;
  category_code: string;
  category_name: string;
  venue_name: string;
  venue_city: string;
  venue_state: string;
  venue_country_code: string;
  venue_timezone: string;
  organizer_id: string | null;
  organizer_legal_name: string | null;
  organizer_trade_name: string | null;
  organizer_is_fictitious: boolean | null;
  min_price_cents: unknown;
  max_price_cents: unknown;
  available_quantity: unknown;
  visits: unknown;
}

function presentRow(row: RawRow, now: Date): Record<string, unknown> {
  const minPriceCents = safeInteger(row.min_price_cents);
  const maxPriceCents = safeInteger(row.max_price_cents);
  const availableQuantity = safeInteger(row.available_quantity);
  const isFree = minPriceCents <= 0 && availableQuantity > 0;
  const salePhase: 'pre_sale' | 'selling' | 'sold_out' | 'closed' =
    availableQuantity === 0 ? 'sold_out'
      : now < row.sales_starts_at ? 'pre_sale'
        : (row.sales_ends_at && now > row.sales_ends_at) ? 'closed'
          : 'selling';
  const name = (row.organizer_trade_name ?? row.organizer_legal_name ?? 'Organizador').trim();
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    description: row.description,
    ageRating: row.age_rating,
    startsAt: iso(row.starts_at),
    endsAt: iso(row.ends_at),
    salesStartsAt: iso(row.sales_starts_at),
    salesEndsAt: iso(row.sales_ends_at),
    timezone: row.timezone,
    currencyCode: row.currency_code,
    isFictitious: row.is_fictitious,
    isFeatured: row.is_featured,
    category: { code: row.category_code, name: row.category_name },
    venue: {
      name: row.venue_name, city: row.venue_city, state: row.venue_state,
      countryCode: row.venue_country_code, timezone: row.venue_timezone,
    },
    organizer: { id: row.organizer_id ?? '', name, tradeName: row.organizer_trade_name ?? null },
    minPriceCents,
    maxPriceCents,
    availableQuantity,
    free: isFree,
    salePhase,
    visits: safeInteger(row.visits),
  };
}

// Public projection: only columns that must not leak beyond published,
// approved, non-PII data. Prices come from ACTIVE ticket_batches; availability
// from ACTIVE ticket_inventories minus sold/reserved.
const SELECT_COLUMNS = `
  SELECT
  e.id, e.title, e.slug, e.description, e.age_rating, e.starts_at, e.ends_at,
  e.sales_starts_at, e.sales_ends_at, e.timezone, e.currency_code, e.is_fictitious,
  e.is_featured, e.featured_order,
  c.code AS category_code, c.name AS category_name,
  v.name AS venue_name, v.city AS venue_city, v.state AS venue_state,
  v.country_code AS venue_country_code, v.timezone AS venue_timezone,
  o.id AS organizer_id, o.legal_name AS organizer_legal_name, o.trade_name AS organizer_trade_name,
  o.is_fictitious AS organizer_is_fictitious,
  min(b.price_amount) AS min_price_cents,
  max(b.price_amount) AS max_price_cents,
  COALESCE(SUM(GREATEST(0, bi.total_quantity - bi.reserved_quantity - bi.sold_quantity)), 0) AS available_quantity,
  (SELECT COUNT(*)::int FROM marketing_visits mv WHERE mv.event_id = e.id AND mv.kind = 'visit') AS visits
`;

const FROM_CLAUSE = `
  FROM events e
  JOIN event_categories c ON c.id = e.category_id
  JOIN venues v ON v.id = e.venue_id AND v.organizer_id = e.organizer_id
  LEFT JOIN public_organizer_directory o ON o.id = e.organizer_id
  LEFT JOIN sectors s ON s.event_id = e.id AND s.status = 'ACTIVE'
  LEFT JOIN ticket_types tt ON tt.sector_id = s.id AND tt.status = 'ACTIVE'
  LEFT JOIN ticket_batches b ON b.ticket_type_id = tt.id AND b.status = 'ACTIVE'
  LEFT JOIN ticket_inventories bi ON bi.ticket_batch_id = b.id
`;

const GROUP_BY = `
  GROUP BY e.id, c.code, c.name, v.id, v.name, v.city, v.state, v.country_code, v.timezone,
    o.id, o.legal_name, o.trade_name, o.is_fictitious
`;

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset })).toString('base64');
}

function decodeCursor(cursor: string): number | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64').toString('utf8'));
    return Number.isInteger(parsed?.offset) && parsed.offset >= 0 ? parsed.offset : null;
  } catch { return null; }
}

function safeOrganizer(name: string | null, tradeName: string | null): string {
  return (tradeName ?? name ?? 'Organizador').trim();
}

type Tx = {
  $queryRawUnsafe: <T>(sql: string, ...params: unknown[]) => Promise<T>;
};

/**
 * Fluxo I — backend da vitrine pública.
 *
 * Leitura de eventos passa por withSystem (somente servidor, never from request
 * input) porque:
 *  - marketing_visits só é legível por internal (RLS), e a classificação
 *    de popularidade usa isso no ORDER BY;
 *  - o LEFT JOIN na view `public_organizer_directory` já aplica a projeção
 *    mínima e o filtro de aprovados (security invoker = false);
 *  - a tabela events continua forçando RLS e somente PUBLISHED são legíveis.
 * Tudo o que chega ao cliente é filtrado por e.status='PUBLISHED' e chega
 * como dados de projeção pública (sem PII).
 */
@Injectable()
export class PublicMarketplaceService {
  constructor(private readonly database: DatabaseService, private readonly crm: CrmService) {}

  private buildFilters(query: PublicEventListQuery, params: unknown[]): { where: string; having: string } {
    const where: string[] = [];
    const having: string[] = [];
    const bind = (value: unknown): string => { params.push(value); return `$${params.length}`; };
    if (query.q) {
      const term = bind(`%${escapeLike(query.q.trim())}%`);
      where.push(`(e.title ILIKE ${term} ESCAPE '\\' OR e.description ILIKE ${term} ESCAPE '\\' OR c.name ILIKE ${term} ESCAPE '\\' OR v.name ILIKE ${term} ESCAPE '\\' OR v.city ILIKE ${term} ESCAPE '\\' OR COALESCE(o.trade_name, o.legal_name) ILIKE ${term} ESCAPE '\\')`);
    }
    if (query.categoryCode) where.push(`c.code = ${bind(query.categoryCode.toUpperCase())}`);
    if (query.city) where.push(`v.city ILIKE ${bind(`%${escapeLike(query.city.trim())}%`)} ESCAPE '\\'`);
    if (query.state) where.push(`v.state ILIKE ${bind(query.state.trim())}`);
    if (query.startsAfter) where.push(`e.starts_at >= ${bind(new Date(query.startsAfter))}`);
    if (query.startsBefore) where.push(`e.starts_at <= ${bind(new Date(query.startsBefore))}`);
    if (query.minPriceCents !== undefined) having.push(`min(b.price_amount) >= ${bind(query.minPriceCents)}`);
    if (query.maxPriceCents !== undefined) having.push(`min(b.price_amount) <= ${bind(query.maxPriceCents)}`);
    if (query.freeOnly === true) having.push(`min(b.price_amount) = 0`);
    return {
      where: where.length ? ` AND ${where.join(' AND ')}` : '',
      having: having.length ? ` HAVING ${having.join(' AND ')}` : '',
    };
  }

  private orderExpr(sort: PublicEventListQuery['sort']): string {
    if (sort === 'popularity') {
      return `(SELECT COUNT(*)::int FROM marketing_visits mv WHERE mv.event_id = e.id AND mv.kind = 'visit') DESC, e.starts_at ASC, e.id ASC`;
    }
    if (sort === 'date') return 'e.starts_at ASC, e.id ASC';
    return 'e.is_featured DESC, e.featured_order ASC NULLS LAST, e.starts_at ASC, e.id ASC';
  }

  private async fetchRows(tx: Tx, sql: string, params: unknown[]): Promise<RawRow[]> {
    return tx.$queryRawUnsafe<RawRow[]>(sql, ...params);
  }

  async list(query: PublicEventListQuery): Promise<Record<string, unknown>> {
    return this.database.withSystem(async (tx) => {
      const params: unknown[] = [];
      const { where, having } = this.buildFilters(query, params);
      const orderExpr = this.orderExpr(query.sort);
      const offset = query.cursor ? decodeCursor(query.cursor) ?? 0 : 0;
      const take = query.limit + 1;

      const base = `${SELECT_COLUMNS}\n${FROM_CLAUSE}WHERE e.status = 'PUBLISHED'${where}\n${GROUP_BY}${having}`;
      const countSql = `SELECT COUNT(*) AS total FROM (${base}) x`;
      const rowsSql = `${base} ORDER BY ${orderExpr} LIMIT ${take} OFFSET ${offset}`;

      const [rows, countRows] = await Promise.all([
        this.fetchRows(tx, rowsSql, params),
        tx.$queryRawUnsafe<Array<{ total: bigint | number | string }>>(countSql, ...params),
      ]);

      const items = rows.slice(0, query.limit).map((row) => presentRow(row, new Date()));
      const total = safeInteger(countRows[0]?.total);
      return {
        items,
        nextCursor: rows.length > query.limit ? encodeCursor(offset + query.limit) : null,
        total,
        categories: await this.categories(tx),
      };
    });
  }

  async featured(): Promise<Record<string, unknown>> {
    return this.database.withSystem(async (tx) => {
      const now = new Date();
      const rows = await this.fetchRows(tx,
        `${SELECT_COLUMNS}\n${FROM_CLAUSE}WHERE e.status = 'PUBLISHED' AND e.is_featured = TRUE\n${GROUP_BY} ORDER BY e.featured_order ASC NULLS LAST, e.starts_at ASC, e.id ASC LIMIT 12`,
        [],
      );
      return { items: rows.map((row) => presentRow(row, now)), total: rows.length };
    });
  }

  private async categories(tx: Tx): Promise<{ code: string; name: string; eventCount: number }[]> {
    const rows = await tx.$queryRawUnsafe<Array<{ code: string; name: string; eventCount: bigint | number | string }>>(
      `SELECT c.code, c.name, COUNT(e.id) AS "eventCount" FROM event_categories c
       JOIN events e ON e.category_id = c.id AND e.status = 'PUBLISHED'
       WHERE c.active = TRUE
       GROUP BY c.code, c.name ORDER BY c.name ASC`,
    );
    return rows.map((row) => ({ code: row.code, name: row.name, eventCount: safeInteger(row.eventCount) }));
  }

  async cities(limit?: number): Promise<Record<string, unknown>> {
    return this.database.withSystem(async (tx) => {
      const take = Math.min(Math.max(limit ?? 24, 1), 100);
      const rows = await tx.$queryRawUnsafe<Array<{ city: string; state: string; eventCount: bigint | number | string }>>(
        `SELECT v.city, v.state, COUNT(e.id) AS "eventCount"
         FROM events e
         JOIN venues v ON v.id = e.venue_id AND v.organizer_id = e.organizer_id
         WHERE e.status = 'PUBLISHED'
         GROUP BY v.city, v.state
         ORDER BY "eventCount" DESC, v.city ASC
         LIMIT ${take}`,
      );
      return { items: rows.map((row) => ({ city: row.city, state: row.state, eventCount: safeInteger(row.eventCount) })) };
    });
  }

  async categoriesList(): Promise<Record<string, unknown>> {
    return this.database.withSystem(async (tx) => {
      return { items: await this.categories(tx) };
    });
  }

  async organizer(id: string, limit = 12): Promise<Record<string, unknown>> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) {
      throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Organizer not found');
    }
    return this.database.withSystem(async (tx) => {
      const rows = await tx.$queryRawUnsafe<Array<{
        id: string; legal_name: string; trade_name: string | null; is_fictitious: boolean;
        published_count: bigint | number | string; upcoming_count: bigint | number | string;
      }>>(
        `SELECT o.id, o.legal_name, o.trade_name, o.is_fictitious,
                COUNT(e.id) AS published_count,
                COUNT(e.id) FILTER (WHERE e.starts_at > NOW()) AS upcoming_count
         FROM public_organizer_directory o
         LEFT JOIN events e ON e.organizer_id = o.id AND e.status = 'PUBLISHED'
         WHERE o.id = $1::uuid
         GROUP BY o.id, o.legal_name, o.trade_name, o.is_fictitious
         LIMIT 1`,
        id,
      );
      const row = rows[0];
      if (!row) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Organizer not found');
      const eventRows = await this.fetchRows(tx,
        `${SELECT_COLUMNS}\n${FROM_CLAUSE}WHERE e.status = 'PUBLISHED' AND e.organizer_id = $1::uuid\n${GROUP_BY} ORDER BY e.starts_at ASC, e.id ASC LIMIT $2`,
        [id, limit],
      );
      return {
        id: row.id,
        name: safeOrganizer(row.legal_name, row.trade_name),
        tradeName: row.trade_name ?? null,
        isFictitious: row.is_fictitious,
        publishedEventsCount: safeInteger(row.published_count),
        upcomingEventsCount: safeInteger(row.upcoming_count),
        events: eventRows.map((eventRow) => presentRow(eventRow, new Date())),
      };
    });
  }

  /* ---------- Favoritos (usuário autenticado, RLS owner-only) ---------- */

  async addFavorite(principal: Principal, eventId: string): Promise<Record<string, unknown>> {
    return this.database.withPrincipal(principal, async (tx) => {
      const event = await tx.event.findFirst({
        where: { id: eventId, status: 'PUBLISHED' },
        select: { id: true, title: true, slug: true },
      });
      if (!event) throw new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Event not found');
      await tx.marketplaceFavorite.upsert({
        where: { userId_eventId: { userId: principal.id, eventId } },
        update: {},
        create: { userId: principal.id, eventId },
      });
      return { favorited: true, eventId, title: event.title, slug: event.slug };
    }).then(async (result) => {
      // Trigger automations for the favorite event; best-effort, never throws.
      await this.crm.enqueueTrigger('favorite', { eventId, userId: principal.id }, randomUUID(), principal.id);
      return result;
    });
  }

  async removeFavorite(principal: Principal, eventId: string): Promise<Record<string, unknown>> {
    return this.database.withPrincipal(principal, async (tx) => {
      await tx.marketplaceFavorite.deleteMany({ where: { userId: principal.id, eventId } });
      return { favorited: false, eventId };
    });
  }

  async listFavorites(principal: Principal): Promise<Record<string, unknown>> {
    return this.database.withPrincipal(principal, async (tx) => {
      const favorites = await tx.marketplaceFavorite.findMany({
        where: { userId: principal.id },
        include: {
          event: {
            select: {
              id: true, title: true, slug: true, startsAt: true, endsAt: true,
              salesStartsAt: true, ageRating: true, isFictitious: true,
              category: { select: { code: true, name: true } },
              venue: { select: { name: true, city: true, state: true, countryCode: true, timezone: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 60,
      });
      const items = favorites
        .filter(({ event }) => event)
        .map(({ event }) => ({
          id: event!.id,
          title: event!.title,
          slug: event!.slug,
          startsAt: iso(event!.startsAt),
          endsAt: iso(event!.endsAt),
          salesStartsAt: iso(event!.salesStartsAt),
          ageRating: event!.ageRating,
          isFictitious: event!.isFictitious,
          category: event!.category ? { code: event!.category.code, name: event!.category.name } : null,
          venue: event!.venue ? {
            name: event!.venue.name, city: event!.venue.city, state: event!.venue.state,
            countryCode: event!.venue.countryCode, timezone: event!.venue.timezone,
          } : null,
        }));
      return { items, total: items.length };
    });
  }

  /* ---------- Newsletter (consentimento obrigatório, idempotente) ---------- */

  async subscribeNewsletter(
    principal: Principal | null,
    input: NewsletterSubscribeInput,
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    const email = input.email.trim().toLowerCase();
    void correlationId;
    const userId = principal?.id ?? null;
    if (principal) {
      // Logged-in subscriber: user-context INSERT keeps RLS owner checks.
      return this.database.withPrincipal(principal, async (tx) => {
        await this.upsertNewsletter(tx, email, input.consentVersion, userId);
        return { subscribed: true, unsubscribed: false };
      });
    }
    return this.database.withAnonymous(async (tx) => {
      await this.upsertNewsletter(tx, email, input.consentVersion, null);
      return { subscribed: true, unsubscribed: false };
    });
  }

  private async upsertNewsletter(
    tx: {
      newsletterPreference: {
        findFirst: (args: {
          where: { email: string };
          select: { id: true };
        }) => Promise<{ id: string } | null>;
        create: (args: {
          data: { email: string; consentVersion: string; consent: boolean; userId: string | null };
        }) => Promise<unknown>;
        update: (args: {
          where: { id: string };
          data: { consent: boolean; consentVersion: string; userId?: string | null };
        }) => Promise<unknown>;
      };
      $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
    },
    email: string,
    consentVersion: string,
    userId: string | null,
  ): Promise<void> {
    if (userId) {
      // Logged-in subscriber: the row this writes is visible to this
      // principal, so model-level create/update (which use RETURNING) work.
      const existing = await tx.newsletterPreference.findFirst({ where: { email }, select: { id: true } });
      if (existing) {
        await tx.newsletterPreference.update({
          where: { id: existing.id },
          data: { consent: true, consentVersion, userId },
        });
        return;
      }
      try {
        await tx.newsletterPreference.create({
          data: { email, consentVersion, consent: true, userId },
        });
      } catch (error) {
        // Unique-conflict races are accepted silently: callers never learn
        // whether the address was previously known.
        if (isUniqueViolation(error)) return;
        throw error;
      }
      return;
    }
    // Anonymous subscriber: the row this writes is invisible to the anon
    // context (the SELECT policy is internal/owner-only), which makes model-level
    // writes fail under RLS even when the INSERT WITH CHECK passes. Insert via raw
    // SQL and swallow the unique conflict — callers never learn existence.
    try {
      await tx.$queryRaw`INSERT INTO newsletter_preferences (email, consent_version, consent, user_id) VALUES (${email}, ${consentVersion}, true, NULL)`;
    } catch (error) {
      if (isUniqueViolation(error)) return;
      throw error;
    }
  }

  async unsubscribeNewsletter(email: string): Promise<Record<string, unknown>> {
    const normalized = email.trim().toLowerCase();
    // Server-side context: an anonymous runtime cannot see rows (the SELECT policy
    // is internal/owner-only) and cannot flip someone else's consent from anon.
    // The flip is limited to consent true → false; the response stays neutral
    // either way — callers never learn whether the address exists.
    await this.database.withSystem(async (tx) => {
      await tx.newsletterPreference.updateMany({
        where: { email: normalized },
        data: { consent: false },
      });
    });
    // Newsletter unsubscribe must also suppress CRM delivery for this address.
    // Best-effort: never fail the neutral response because of the write, and
    // keep it in a separate transaction so a suppression write failure can never
    // abort (or roll back) the consent flip above.
    await this.database.withSystem(async (tx) => {
      await this.crm.recordNewsletterSuppression(tx, normalized, null);
    });
    return { unsubscribed: true };
  }
}
