import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  favoriteCreateSchema,
  newsletterSubscribeSchema,
  newsletterUnsubscribeSchema,
  publicEventListQuerySchema,
  publicOrganizerQuerySchema,
  type FavoriteCreateInput,
  type NewsletterSubscribeInput,
  type NewsletterUnsubscribeInput,
  type PublicEventListQuery,
  type PublicOrganizerQuery,
} from '@jp2/contracts';
import { AuthService } from '../identity/auth.service';
import type { Principal } from '../identity/principal';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { Public } from '../identity/public.decorator';
import { PublicMarketplaceService } from './public.service';

const uuidPipe = new ZodPipe(z.string().uuid());

@Controller('public/marketplace')
export class PublicMarketplaceController {
  constructor(private readonly marketplace: PublicMarketplaceService) {}

  @Get('events')
  @Public()
  listEvents(@Query(new ZodPipe(publicEventListQuerySchema)) query: PublicEventListQuery) {
    return this.marketplace.list(query);
  }

  @Get('events/featured')
  @Public()
  featured() {
    return this.marketplace.featured();
  }

  @Get('categories')
  @Public()
  categories() {
    return this.marketplace.categoriesList();
  }

  @Get('cities')
  @Public()
  cities(@Query(new ZodPipe(publicOrganizerQuerySchema)) query: PublicOrganizerQuery) {
    return this.marketplace.cities(query.limit);
  }

  @Get('organizers/:id')
  @Public()
  organizer(@Param('id', uuidPipe) id: string, @Query(new ZodPipe(publicOrganizerQuerySchema)) query: PublicOrganizerQuery) {
    return this.marketplace.organizer(id, query.limit);
  }
}

@Controller('marketplace')
export class MarketplaceController {
  constructor(
    private readonly marketplace: PublicMarketplaceService,
    private readonly auth: AuthService,
  ) {}

  private async resolveOptionalPrincipal(request: ContextRequest): Promise<Principal | null> {
    const token = (request.cookies as Record<string, unknown> | undefined)?.jp2_session;
    if (typeof token !== 'string' || !token) return null;
    try {
      return await this.auth.resolvePrincipal(token);
    } catch {
      return null;
    }
  }

  @Post('favorites')
  @HttpCode(201)
  addFavorite(@Req() request: ContextRequest, @Body(new ZodPipe(favoriteCreateSchema)) input: FavoriteCreateInput) {
    return this.marketplace.addFavorite(requireContext(request).principal, input.eventId);
  }

  @Delete('favorites/:eventId')
  @HttpCode(200)
  removeFavorite(@Req() request: ContextRequest, @Param('eventId', uuidPipe) eventId: string) {
    return this.marketplace.removeFavorite(requireContext(request).principal, eventId);
  }

  @Get('favorites')
  listFavorites(@Req() request: ContextRequest) {
    return this.marketplace.listFavorites(requireContext(request).principal);
  }

  @Post('newsletter/subscribe')
  @Public()
  @HttpCode(200)
  async subscribeNewsletter(@Req() request: ContextRequest, @Body(new ZodPipe(newsletterSubscribeSchema)) input: NewsletterSubscribeInput) {
    const principal = await this.resolveOptionalPrincipal(request);
    return this.marketplace.subscribeNewsletter(principal, input, request.correlationId ?? '');
  }

  @Post('newsletter/unsubscribe')
  @Public()
  @HttpCode(200)
  unsubscribeNewsletter(@Body(new ZodPipe(newsletterUnsubscribeSchema)) input: NewsletterUnsubscribeInput) {
    return this.marketplace.unsubscribeNewsletter(input.email);
  }
}
