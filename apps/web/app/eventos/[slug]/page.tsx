import { EventCheckout } from '../../../components/event-checkout';

export default async function EventPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <EventCheckout slug={slug} />;
}
