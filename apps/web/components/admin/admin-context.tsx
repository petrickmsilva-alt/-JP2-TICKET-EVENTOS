'use client';

import { createContext, useContext, type ReactNode, type ReactElement } from 'react';
import type { SessionResponse } from '@jp2/contracts';

export interface OrganizerRef {
  id: string;
  legalName: string;
  tradeName: string | null;
  status: string;
  version: number;
  isFictitious: boolean;
}

export interface EventRef {
  id: string;
  title: string;
  slug: string;
  status: string;
  revision: number;
  version: number;
  startsAt: string;
}

/**
 * Shared state of the admin application shell — the session, the data used
 * across pages (organizers, internal events) and the session actions.
 * Anything pages need that depends on the current session flows through here.
 */
export interface AdminDataContext {
  session: SessionResponse;
  /** Organizadores in the current scope (empty list when not readable). */
  organizers: OrganizerRef[];
  /** Internal events in the current scope (empty list when not readable). */
  events: EventRef[];
  /** Data-load error (organizers/events). Null when the last load succeeded. */
  dataError: string | null;
  /** Re-run the organizers/events load. */
  retryData: () => Promise<void>;
  /** Rotate the session (same endpoint as the classic login flow). */
  refreshSession: () => Promise<void>;
  /** Log out — clears the session and the personal data in memory. */
  logout: () => Promise<void>;
  /** True while the session refresh/logout is in flight. */
  busy: boolean;
  /** True while the first organizers/events fetch is still in flight. */
  dataLoading: boolean;
  /** Whether the app runs in homologação mode (public flag). */
  homologation: boolean;
}

export const AdminDataContext = createContext<AdminDataContext | null>(null);

export function AdminDataProvider({ context, children }: { context: AdminDataContext; children: ReactNode }): ReactElement {
  return <AdminDataContext.Provider value={context}>{children}</AdminDataContext.Provider>;
}

export function useAdminData(): AdminDataContext {
  const context = useContext(AdminDataContext);
  if (!context) throw new Error('useAdminData must be used inside AdminGate');
  return context;
}
