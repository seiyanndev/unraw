import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Unraw: convert CR2, NEF, ARW & DNG to JPG, PNG or WebP',
  description:
    'Convert CR2, CR3, NEF, ARW, DNG and other camera RAW files to JPG, PNG or WebP in your browser. Free, fast and private: your photos never leave your device.'
};

export const viewport: Viewport = {
  themeColor: '#111113'
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
