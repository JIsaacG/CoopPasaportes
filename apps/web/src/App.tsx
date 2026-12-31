import { useEffect, type ReactNode } from 'react';
import { profileLabel, type Permission } from '@coopasaportes/contracts';
import { useAuth } from './auth';
import { href, navigate, useRoute } from './lib/router';
import { label } from './lib/format';
import { Alert, Button, LinkButton, Loading } from './ui/basic';
import { Icon, type IconName } from './ui/icons';
import { ThemeToggle } from './ui/ThemeToggle';
import { LogoHorizontal } from './ui/Logo';
import { Login, ChangePassword } from './screens/Login';
import { Home } from './screens/Home';
import { Pending } from './screens/Pending';
import { PendingProofs } from './screens/PendingProofs';
import { PaymentReports } from './screens/PaymentReports';
import { ReceiptPage } from './screens/ReceiptPage';
import { Members } from './screens/Members';
import { MemberWizard } from './screens/MemberWizard';
import { MemberProfileScreen } from './screens/MemberProfile';
import { Loans } from './screens/Loans';
import { NewLoan } from './screens/NewLoan';
import { LoanDetail } from './screens/LoanDetail';
import { Collections } from './screens/Collections';
import { Treasury } from './screens/Treasury';
import { TreasuryAccountDetail } from './screens/TreasuryAccount';
import { Funds } from './screens/Funds';
import { Reports } from './screens/Reports';
import { MoreOptions } from './screens/MoreOptions';
import { Products } from './screens/config/Products';
import { GeneralSettings, UsersScreen, AuditScreen, BackupScreen, MovementsScreen } from './screens/config/Admin';
import { RemindersScreen } from './screens/config/Reminders';
import { Annual } from './screens/Annual';
import { LoansPlacedReport } from './screens/LoansPlaced';
import { LoanInterestReport } from './screens/LoanInterest';
import { Closings } from './screens/Closings';
import { LoanDocument } from './screens/LoanDocument';
import { VerifyDocument } from './screens/VerifyDocument';
import { MyLoan, MyLoans, MySavings, PortalHome } from './screens/portal/SocioPortal';
import { MyExpediente } from './screens/portal/MyExpediente';
import { MyFiniquito, MyFiniquitos } from './screens/portal/MyFiniquitos';
import { FiniquitoDocument } from './screens/FiniquitoDocument';
import { api } from './api/endpoints';
import { MyPayments, MyReceipt, ReportPayment } from './screens/portal/MyPayments';
import { MyLoanRequests, RequestLoan } from './screens/portal/MyLoanRequests';
import { LoanRequests } from './screens/LoanRequests';

interface NavItem { path: string; label: string; icon: IconName; perm?: Permission; section: string }
/** Todo se abre desde el panel de control del inicio; «Más opciones» queda por la cuenta y la salida en el celular. */
const NAV: NavItem[] = [
  { path: '/', label: 'Inicio', icon: 'home', section: '' },
  { path: '/more', label: 'Más opciones', icon: 'gear', section: 'more' }];
/** Cuenta de socio: consulta de lo propio, peticiones de préstamo y reporte de sus pagos con el comprobante. */
const SOCIO_NAV: NavItem[] = [
  { path: '/', label: 'Inicio', icon: 'home', section: '' },
  { path: '/my/savings', label: 'Mis ahorros', icon: 'cash', section: 'savings' },
  { path: '/my/loans', label: 'Mis préstamos', icon: 'document', section: 'loans' },
  { path: '/my/requests', label: 'Pedir un préstamo', icon: 'plus', section: 'requests' },
  { path: '/my/payments', label: 'Mis pagos reportados', icon: 'check', section: 'payments' },
  { path: '/my/finiquitos', label: 'Finiquitos', icon: 'shield', section: 'finiquitos' }];

function TestBanner() {
  const { coop } = useAuth();
  return coop.banner ? <div className="test-banner" role="note">{coop.banner}</div> : null;
}

function Forbidden() {
  return (
    <Alert tone="warn" title="Esta pantalla no está disponible para su usuario">
      <p style={{ margin: '.4rem 0 1rem' }}>Si la necesita, pídale a quien administra el sistema que le dé permiso.</p>
      <LinkButton href={href('/')} icon="home">Volver al inicio</LinkButton>
    </Alert>
  );
}

/** Mantiene vivas las rutas antiguas: lleva a la pantalla nueva. */
function Redirect({ to }: { to: string }) {
  useEffect(() => { navigate(to); }, [to]);
  return <Loading lines={2} />;
}

/** Módulo del panel de inicio al que pertenece cada pantalla; le da su color de acento (styles.css, --m). */
type Mod = 'creditos' | 'ahorro' | 'socios' | 'finanzas' | 'seguridad' | 'admin';
function moduleOf([seg0, seg1]: string[]): Mod | undefined {
  switch (seg0) {
    case 'loans': case 'collections': case 'funds': return 'creditos';
    case 'contributions': case 'closings': return 'ahorro';
    case 'receipts': return seg1 === 'reported' ? 'creditos' : 'ahorro';
    case 'members': return 'socios';
    case 'treasury': case 'reports': case 'annual': case 'import': return 'finanzas';
    case 'verify': return 'seguridad';
    case 'pending': case 'more': return 'admin';
    case 'config': return seg1 === 'users' || seg1 === 'audit' || seg1 === 'backup' ? 'seguridad' : 'admin';
    case 'my': return seg1 === 'savings' ? 'ahorro' : seg1 === 'loans' || seg1 === 'payments' || seg1 === 'finiquitos' ? 'creditos' : undefined;
    default: return undefined;
  }
}

function Shell({ nav, section, subtitle, wide, mod, children }: { nav: NavItem[]; section: string; subtitle: string; wide?: boolean; mod?: Mod; children: ReactNode }) {
  const { user, logout } = useAuth();
  return (
    <>
      <TestBanner />
      <a href="#contenido" className="sr-only" onClick={(e) => { e.preventDefault(); document.getElementById('contenido')?.focus(); }}>Saltar al contenido</a>
      <div className="app">
        <aside className="sidebar">
          <a className="brand" href={href('/')} aria-label="COOPASAPORTES — ir al inicio">
            <span className="brand-plate"><LogoHorizontal decorative /></span>
            <small>{subtitle}</small>
          </a>
          <nav className="nav" aria-label="Principal">
            {nav.map((n) => (
              <a key={n.path} href={href(n.path)} aria-current={n.section === section ? 'page' : undefined}>
                <Icon name={n.icon} /><span>{n.label}</span>
              </a>
            ))}
          </nav>
          <div className="user">
            <div><strong>{user?.display_name}</strong></div>
            <div className="role" style={{ marginBottom: '.7rem' }}>{!user ? '' : user.role === 'SOCIO' ? 'Socio' : user.role === 'OPERADOR' && user.product_scope?.length ? profileLabel(user.role, user.product_scope) : label(user.role)}</div>
            <div className="stack tight">
              <ThemeToggle />
              <Button size="sm" icon="logout" onClick={() => void logout()}>Salir</Button>
            </div>
          </div>
        </aside>
        <header className="mobile-brand">
          <a href={href('/')} aria-label="COOPASAPORTES — ir al inicio"><LogoHorizontal decorative /></a>
          <ThemeToggle compact />
        </header>
        <main className={`content ${wide ? 'wide' : ''}`} id="contenido" tabIndex={-1} style={{ outline: 'none' }} data-mod={mod}>{children}</main>
      </div>
    </>
  );
}

/** Portal del socio: sus ahorros, sus préstamos y sus pagos reportados. Cualquier otra ruta vuelve al inicio. */
function SocioApp({ segments, query }: { segments: string[]; query: URLSearchParams }) {
  const [seg0, seg1, seg2, seg3] = segments;
  let screen: ReactNode;
  let section = '';
  if (seg0 === undefined) screen = <PortalHome />;
  else if (seg0 === 'my' && seg1 === 'expediente') { screen = <MyExpediente onComplete={() => { window.location.hash = '/'; }} />; section = ''; }
  else if (seg0 === 'my' && seg1 === 'savings') { screen = <MySavings />; section = 'savings'; }
  else if (seg0 === 'my' && seg1 === 'loans') { screen = seg2 ? <MyLoan id={seg2} /> : <MyLoans />; section = 'loans'; }
  else if (seg0 === 'my' && seg1 === 'finiquitos') { screen = seg2 ? <MyFiniquito key={seg2} id={seg2} /> : <MyFiniquitos />; section = 'finiquitos'; }
  else if (seg0 === 'my' && seg1 === 'requests') { screen = seg2 === 'new' ? <RequestLoan /> : <MyLoanRequests />; section = 'requests'; }
  else if (seg0 === 'my' && seg1 === 'payments') {
    screen = seg2 === 'new' ? <ReportPayment initialKind={query.get('kind') ?? undefined} initialLoan={query.get('loan') ?? undefined} />
      : seg2 === 'receipt' && seg3 ? <MyReceipt key={seg3} id={seg3} /> : <MyPayments />;
    section = 'payments';
  }
  else screen = <Redirect to="/" />;
  return <Shell nav={SOCIO_NAV} section={section} subtitle="Consulta de su cuenta" mod={moduleOf(segments)}>{screen}</Shell>;
}

export function App() {
  const { user, booting, can, mustChange } = useAuth();
  const route = useRoute();
  const [seg0, seg1, seg2] = route.segments;

  if (booting) return <><TestBanner /><div className="content"><Loading /></div></>;
  if (!user) return <><TestBanner /><Login /></>;
  if (mustChange) return <><TestBanner /><ChangePassword forced /></>;
  if (user.role === 'SOCIO') return <SocioApp segments={route.segments} query={route.query} />;

  let screen: ReactNode;
  const need = (p: Permission, el: ReactNode) => (can(p) ? el : <Forbidden />);
  switch (seg0) {
    case undefined: screen = <Home />; break;
    case 'pending': screen = <Pending />; break;
    case 'members':
      if (seg1 === 'new') screen = need('members.write', <MemberWizard />);
      else if (seg1 && seg2 === 'edit') screen = need('members.write', <MemberWizard memberId={seg1} />);
      else screen = need('members.read', seg1 ? <MemberProfileScreen id={seg1} tab={route.query.get('tab') ?? 'resumen'} /> : <Members key={route.query.get('kind') ?? ''} initialKind={route.query.get('kind') ?? undefined} />);
      break;
    case 'contributions':
      screen = seg1 === 'new' ? need('receipts.write', <Collections mode="APORTACION" initialMember={route.query.get('member') ?? undefined} />) : <Pending scope="aportaciones" />;
      break;
    case 'loans':
      if (seg1 === 'simulator') screen = <Redirect to="/loans/new" />;
      else if (seg1 && seg2 === 'print') screen = need('loans.read', <LoanDocument id={seg1} event={route.query.get('event') ?? undefined} />);
      else if (seg1 && seg2 === 'finiquito') screen = need('loans.read', <FiniquitoDocument key={seg1} staff load={() => api.loanFiniquito(seg1)} back={{ href: `/loans/${seg1}`, label: 'Volver al préstamo' }} />);
      else if (seg1 === 'new') screen = need('loans.request', <NewLoan key={route.query.get('request') ?? ''} initialMember={route.query.get('member') ?? undefined} refinance={route.query.get('refinance') ?? undefined} productCode={route.query.get('product') ?? undefined} requestId={route.query.get('request') ?? undefined} />);
      else if (seg1 === 'requests') screen = can('loans.request') || can('loans.approve') ? <LoanRequests /> : <Forbidden />;
      else screen = need('loans.read', seg1 ? <LoanDetail id={seg1} /> : <Loans filter={route.query.get('filter') ?? undefined} />);
      break;
    case 'receipts': screen = seg1 === 'pending' ? need('members.read', <PendingProofs />) : seg1 === 'reported' ? need('receipts.write', <PaymentReports key={route.query.get('tipo') ?? ''} group={route.query.get('tipo') === 'ahorro' ? 'AHORRO' : 'CREDITO'} />)
      : seg1 && (can('receipts.write') || can('members.read') || can('reports.read')) ? <ReceiptPage key={seg1} id={seg1} /> : <Forbidden />; break;
    case 'collections': screen = need('receipts.write', <Collections initialMember={route.query.get('member') ?? undefined} />); break;
    case 'treasury': screen = need('treasury.read', seg1 ? <TreasuryAccountDetail id={seg1} /> : <Treasury />); break;
    case 'funds': screen = need('loans.read', <Funds />); break;
    case 'reports':
      screen = need('reports.read', seg1 === 'general' && seg2 === 'intereses'
        ? <LoanInterestReport key={seg1} area={seg1} initialYear={Number(route.query.get('anio')) || undefined} />
        : seg1 === 'general' && seg2 === 'prestamos'
          ? <LoansPlacedReport key={`${seg1}:${route.query.get('vista') ?? ''}`} area={seg1} initialView={route.query.get('vista') === 'mensual' ? 'mensual' : 'detalle'} initialYear={Number(route.query.get('anio')) || undefined} />
          : <Reports product={seg1} />);
      break;
    case 'annual': screen = need('reports.read', <Annual initial={route.query.get('closing') ? `c:${route.query.get('closing')}` : undefined} />); break;
    case 'closings': screen = need('reports.read', <Closings id={seg1} />); break;
    case 'verify': screen = need('loans.read', <VerifyDocument initial={route.query.get('code') ?? undefined} />); break;
    case 'more': screen = <MoreOptions />; break;
    case 'config':
      switch (seg1) {
        case 'products': screen = need('products.read', <Products selectedId={seg2} />); break;
        case 'settings': screen = need('settings.write', <GeneralSettings />); break;
        case 'reminders': screen = need('loans.read', <RemindersScreen />); break;
        case 'users': screen = need('users.manage', <UsersScreen />); break;
        case 'audit': screen = need('audit.read', <AuditScreen />); break;
        case 'movements': screen = need('movements.review', <MovementsScreen />); break;
        case 'backup': screen = need('backup.read', <BackupScreen />); break;
        default: screen = <Redirect to="/more" />; break;
      }
      break;
    default: screen = <Alert tone="warn" title="No encontramos esa página"><p style={{ margin: '.4rem 0 1rem' }}>Puede que el enlace sea viejo.</p><LinkButton href={href('/')} icon="home">Volver al inicio</LinkButton></Alert>;
  }

  const section = seg0 === 'more' ? 'more' : '';

  return <Shell nav={NAV} section={section} subtitle="COOPASAPORTES — gestión" wide={seg0 === undefined} mod={moduleOf(route.segments)}>{screen}</Shell>;
}
