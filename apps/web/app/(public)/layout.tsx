import type { ReactNode } from 'react';
import { MpHeader } from '../../components/premium/mp-header';
import { MpFooter } from '../../components/premium/mp-footer';

/** Marketplace chrome: public marketing header/footer. Admin is deliberately outside this group. */
export default function PublicLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <>
      <MpHeader />
      <div className="mp-root">{children}</div>
      <MpFooter />
    </>
  );
}
