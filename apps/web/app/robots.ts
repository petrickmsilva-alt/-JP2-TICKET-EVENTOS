import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const origin = process.env.WEB_ORIGIN ?? process.env.APP_ORIGIN ?? 'http://localhost:3000';
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/admin', '/organizador', '/pedidos', '/ingressos', '/checkin', '/favoritos'],
      },
    ],
    sitemap: `${origin}/sitemap.xml`,
  };
}
