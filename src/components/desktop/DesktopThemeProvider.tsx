"use client";

import { useEffect, useMemo } from 'react';
import { buildThemeCss, getTheme, useDesktopStore, WALLPAPERS } from '@/lib/desktop-theme';

/**
 * Wraps the desktop shell, injects the theme stylesheet and keeps the
 * document body class in sync so global background effects are hidden.
 */
export function DesktopThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useDesktopStore((s) => s.theme);
  const reduceMotion = useDesktopStore((s) => s.reduceMotion);
  const uiScale = useDesktopStore((s) => s.uiScale);
  const wallpaper = useDesktopStore((s) => s.wallpaper);

  const css = useMemo(() => buildThemeCss(), []);

  useEffect(() => {
    document.body.classList.add('xak-desktop-active');
    return () => document.body.classList.remove('xak-desktop-active');
  }, []);

  const wp = useMemo(() => {
    const found = WALLPAPERS.find((w) => w.id === wallpaper);
    return { css: found?.css || 'none', size: found?.size || 'cover' };
  }, [wallpaper]);

  const activeTheme = getTheme(theme);

  return (
    <div
      className="xak-desktop"
      data-theme={theme}
      data-reduce-motion={reduceMotion ? 'true' : 'false'}
      data-theme-kind={activeTheme.kind}
      style={{
        // @ts-expect-error CSS custom property
        '--ds-scale': uiScale,
        // @ts-expect-error CSS custom property
        '--ds-wallpaper': wp.css,
        // @ts-expect-error CSS custom property
        '--ds-wallpaper-size': wp.size,
      }}
    >
      <style id="xak-desktop-theme-css" dangerouslySetInnerHTML={{ __html: css }} />
      {children}
    </div>
  );
}
