import { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        // Existing restrictions preserved; transactional and preview pages added.
        disallow: ['/admin/', '/student/', '/api/', '/checkout', '/cart', '/payment-success', '/payment-failure', '/blog/preview', '/preview/'],
      },
    ],
    sitemap: 'https://10qchallenge.tech/sitemap.xml',
  };
}
