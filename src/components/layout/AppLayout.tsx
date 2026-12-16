import { useEffect, useState } from 'react';
import { MadeInKsa, PoweredByNazad } from '@/components/shell/PoweredByNazad';
import { LegalLinks } from '@/features/legal/TermsDialog';
import { TermsGate } from '@/features/legal/TermsGate';
import { OfflineBar } from '@/components/shell/OfflineBar';
import { useLocation } from 'react-router-dom';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { PrintOnCompletion } from '@/features/printing/PrintOnCompletion';
import { Navigate, Outlet } from 'react-router-dom';
import { useIsDesktop } from '@/hooks/useMediaQuery';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useTranslation } from '@/i18n';
import { Header } from './Header';
import { MobileNav } from './MobileNav';
import { Sidebar } from './Sidebar';
import { DemoBar } from '@/components/shell/DemoBar';
import { HelpProvider } from '@/features/help/HelpContext';
import { useSession } from '@/contexts/SessionContext';
import { menuConfigService } from '@/services/menuConfigService';
import { HelpPanel } from '@/features/help/HelpPanel';
import { WelcomeTour } from '@/features/help/WelcomeTour';
import { SubscriptionBanner } from '@/features/subscription/SubscriptionBanner';
import { LockedFeature } from '@/features/subscription/LockedFeature';
import { OrderSignalOverlay } from '@/components/shell/OrderSignalOverlay';
import { appAllows, IN_APP } from '@/config/appMode';
import { featureForPath } from '@/config/planFeatures';
import { hasFeature, useSubscription } from '@/services/billingService';

/**
 * The application shell: sidebar, header, scrolling content region, and the
 * mobile bottom bar. Every routed page renders into the <Outlet/>.
 */
export function AppLayout() {
  const { t } = useTranslation();
  const { user } = useSession();
  /* The menu follows the business type (Settings → Menu): load it for whoever is signed in. */
  useEffect(() => {
    if (user) void menuConfigService.load(true);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const isDesktop = useIsDesktop();
  const mobileNav = useDisclosure(false);
  const [collapsed, setCollapsed] = useLocalStorage('app.sidebar.collapsed', false);
  /* The till needs every pixel on a laptop or landscape tablet: the menu
     folds to icons there (it can still be opened), and stays as set elsewhere. */
  const location = useLocation();
  /* A page whose plan feature is missing shows an upgrade card instead (the server refuses its writes too). */
  const subscription = useSubscription();
  const lockedFeature = featureForPath(location.pathname);
  const locked = !hasFeature(subscription, lockedFeature);
  const fullHeight = ['/pos', '/kitchen'].some((p) => location.pathname === p || location.pathname.startsWith(`${p}/`));
  const roomy = useMediaQuery('(min-width: 1440px)');
  const tightTill = location.pathname.startsWith('/pos') && !roomy;
  /* On a tight till the menu starts folded; the burger at the top unfolds it for this visit. */
  const [tillMenuOpen, setTillMenuOpen] = useState(false);
  const folded = tightTill ? !tillMenuOpen : collapsed;
  const toggleSidebar = () => (tightTill ? setTillMenuOpen((open) => !open) : setCollapsed((value) => !value));

  return (
    /* `pt-safe`: in a standalone (installed) app the status bar overlays the
       page, so the shell starts below it. The bottom inset is the bar's job. */
    <HelpProvider>
    <div className="flex h-svh flex-col overflow-hidden bg-canvas pt-safe">
      {!IN_APP && <DemoBar />}
      <div className="flex min-h-0 flex-1">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-toast focus:rounded focus:bg-surface focus:px-4 focus:py-2 focus:text-base focus:font-medium focus:shadow-md"
      >
        {t('nav.skipToContent')}
      </a>

      <Sidebar
        collapsed={isDesktop ? folded : false}
        onToggleCollapsed={toggleSidebar}
        mobileOpen={mobileNav.isOpen}
        onCloseMobile={mobileNav.close}
      />

      {/* The working surface: a lighter panel set into the canvas, with the
          sidebar beside it — the reference's two-tone frame. */}
      {/* Phones and handhelds: the bottom bar sits outside the scroller, so
          it never scrolls away and a page's own `h-full` (the till) ends above it. */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-ink-50 lg:my-2 lg:me-2 lg:rounded-xl lg:border lg:border-ink-200 lg:shadow-xs">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain px-safe">
          <Header onOpenMobileNav={mobileNav.open} onToggleSidebar={toggleSidebar} />
          <OfflineBar />
          <SubscriptionBanner />

          {/* The till and the kitchen board fill the height exactly (min-h-0). Every other page grows with its content, so
              the footer sits after it; with min-h-0 a long page spilled past the footer and the footer floated over it. */}
          <main id="main-content" className={`${fullHeight ? 'min-h-0' : 'shrink-0'} flex-1 px-3 py-3 sm:px-5 sm:py-5`}>
            <div className="mx-auto h-full w-full max-w-[1600px]">
              {IN_APP && !appAllows(location.pathname) ? <Navigate to="/pos" replace /> : locked && lockedFeature ? <LockedFeature feature={lockedFeature} /> : <Outlet />}
            </div>
          </main>

          {/* Platform credit: Nazad (a link) on the start side, made in KSA on the end side. Not on the till or the
              kitchen board, which use the whole height. */}
          {!fullHeight && (
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-200/70 px-3 py-2 sm:px-5">
              <PoweredByNazad variant="inline" />
              <LegalLinks />
              <MadeInKsa />
            </footer>
          )}
        </div>

        {IN_APP && <OrderSignalOverlay />}
        <TermsGate />
      <MobileNav />
        <PrintOnCompletion />
      </div>
      </div>
    </div>
    <HelpPanel />
    <WelcomeTour />
    </HelpProvider>
  );
}
