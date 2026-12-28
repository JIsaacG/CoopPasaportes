import { profileLabel, type Permission } from '@coopasaportes/contracts';
import { useAuth } from '../auth';
import { href } from '../lib/router';
import { greetingName, label } from '../lib/format';
import { Button, PageHead } from '../ui/basic';
import { BigActionCard } from '../ui/BigActionCard';
import type { IconName } from '../ui/icons';
import { ThemeToggle } from '../ui/ThemeToggle';

interface Card { path: string; icon: IconName; title: string; text: string; perm: Permission }
const CARDS: Card[] = [
  { path: '/annual', icon: 'chart', title: 'Informe anual (año a año)', text: 'Resultados, balance, cartera, capital y dividendos por período, con las cifras oficiales al lado', perm: 'reports.read' },
  { path: '/closings', icon: 'percent', title: 'Cierres y dividendos', text: 'Reparto de utilidades por socio (1.25 % mensual por día) y cierre del período', perm: 'reports.read' },
  { path: '/import', icon: 'list', title: 'Importación y conciliación', text: 'Qué se trajo del respaldo y cómo cuadra con los informes de la directiva', perm: 'reports.read' },
  { path: '/reports', icon: 'chart', title: 'Reportes', text: 'Un reporte por producto: General, aportaciones y General', perm: 'reports.read' },
  { path: '/verify', icon: 'shield', title: 'Verificar un documento', text: 'Comprobar con el código de seguridad que un documento de préstamo es auténtico', perm: 'loans.read' },
  { path: '/funds', icon: 'cash', title: 'Dinero para prestar', text: 'Cuánto hay en caja y bancos para prestar', perm: 'loans.read' },
  { path: '/treasury', icon: 'bank', title: 'Caja y bancos', text: 'Cuentas, saldos y movimientos contables', perm: 'treasury.read' },
  { path: '/config/products', icon: 'percent', title: 'Tasas y gastos de préstamos', text: 'Cuánto interés y qué gastos tiene cada préstamo', perm: 'products.read' },
  { path: '/config/reminders', icon: 'mail', title: 'Recordatorios por correo', text: 'Avisos de pago 10, 5 y 1 día antes de que venza cada cuota', perm: 'loans.read' },
  { path: '/config/settings', icon: 'gear', title: 'Aportación mensual y ajustes', text: 'Monto de la aportación y datos de la cooperativa', perm: 'settings.write' },
  { path: '/config/users', icon: 'people', title: 'Usuarios', text: 'Quién puede entrar al sistema y qué puede hacer', perm: 'users.manage' },
  { path: '/config/movements', icon: 'list', title: 'Bitácora de movimientos', text: 'Revisar lo que registró cada cuenta: solicitudes, cobros y desembolsos', perm: 'movements.review' },
  { path: '/config/audit', icon: 'clock', title: 'Historial de cambios', text: 'Bitácora: quién hizo qué y cuándo', perm: 'audit.read' },
  { path: '/config/backup', icon: 'shield', title: 'Copia de seguridad', text: 'Descargar una copia de toda la información', perm: 'backup.read' }];

/** Página con tarjetas grandes hacia todo lo que no es del día a día. */
export function MoreOptions() {
  const { can, user, logout } = useAuth();
  // Administrador de producto: solo su cuenta; lo demás es de toda la cooperativa (gerencia y consulta).
  const productAdmin = user?.role === 'OPERADOR' && Boolean(user.product_scope?.length);
  const cards = productAdmin ? [] : CARDS.filter((c) => can(c.perm));
  return (
    <>
      <PageHead title="Más opciones" subtitle="Aquí está todo lo demás. Toque lo que necesite." />
      <div className="stack" style={{ gap: '2rem' }}>
        {cards.length > 0 && (
          <div className="big-actions">
            {cards.map((c) => <BigActionCard key={c.path} icon={c.icon} title={c.title} text={c.text} href={href(c.path)} />)}
          </div>
        )}
        <section aria-labelledby="cuenta" className="card stack tight">
          <h2 id="cuenta" style={{ margin: 0 }}>Su cuenta</h2>
          <p style={{ margin: 0 }}>Entró como <strong>{greetingName(user?.display_name)}</strong> ({user ? profileLabel(user.role, user.product_scope) : label(undefined)}).</p>
          <div className="row">
            <ThemeToggle />
            <Button icon="logout" onClick={() => void logout()}>Cerrar sesión</Button>
          </div>
        </section>
      </div>
    </>
  );
}
