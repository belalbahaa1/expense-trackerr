import type { Metadata } from 'next';
import { Cairo } from 'next/font/google';
import './globals.css';

const cairo = Cairo({
  subsets: ['arabic'],
  weight: ['400', '600', '700'],
});

export const metadata: Metadata = {
  title: 'مصاريفك AI | المحاسب الشخصي الذكي',
  description: 'تتبع مصاريفك وميزانيتك الشهرية والأسبوعية بالصوت أو النص أو تصوير الفواتير',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl">
      <body className={`${cairo.className} bg-slate-950 text-slate-100 antialiased`}>
        {children}
      </body>
    </html>
  );
}
