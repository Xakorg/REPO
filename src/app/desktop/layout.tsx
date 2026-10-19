import type { Metadata } from 'next';
import { DesktopThemeProvider } from '@/components/desktop/DesktopThemeProvider';

export const metadata: Metadata = {
  title: 'Xakteir Desktop',
  description: 'The Xakteir desktop experience.',
};

export default function DesktopLayout({ children }: { children: React.ReactNode }) {
  return (
    <DesktopThemeProvider>
      <div className="xak-desktop-root h-screen w-screen overflow-hidden">{children}</div>
    </DesktopThemeProvider>
  );
}
